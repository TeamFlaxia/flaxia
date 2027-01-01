// Flaxia Theia subagent runner: executes an isolated child TheiaAgent with
// least-privilege tool intersection, depth/fan-out/step caps, abort
// propagation and a separate non-persisted SessionLog.
import type { TheiaAgent, TheiaAgentOptions, TheiaAgentTurnRequest } from './agent.ts';
import {
  parseSubagentMeta,
  sanitizeSubagentSteps,
  THEIA_MAX_SUBAGENT_DEPTH,
  THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS,
} from './chat-transcript.ts';
import { SessionLog, type TheiaSessionEvent } from './events.ts';
import { THEIA_SPAWN_SUBAGENT_TOOL_NAME } from './subagent.ts';
import { TheiaToolError, TheiaToolRuntime } from './tools.ts';
import type { TheiaAgentPreset, TheiaSubagentRequest, TheiaSubagentResult, TheiaSubagentStep } from './types.ts';

export interface TheiaSubagentOptions {
  /** Maximum nesting depth; root is 0, so the default 1 allows one child level. */
  maxDepth?: number;
  /** Child step cap (also clamped by the child preset's maxSteps). */
  maxSteps?: number;
  /** Maximum spawn_subagent calls per parent turn. */
  maxPerTurn?: number;
  /** Resolve the child preset; returns null for unknown preset ids. */
  resolvePreset?: (presetId?: string) => TheiaAgentPreset | null;
}

export interface TheiaSubagentRunDeps {
  depth: number;
  subagent?: TheiaSubagentOptions;
  tools: TheiaToolRuntime;
  sessionId: string;
  now: () => number;
  stream: TheiaAgentOptions['stream'];
  defaultSystemPrompt: string;
  createChild: (options: TheiaAgentOptions) => TheiaAgent;
}

/**
 * Collect the child agent's tool steps into a bounded recursive tree. A nested
 * `spawn_subagent` result whose `meta.subagent` carries child steps becomes a
 * step with recursive `children`; the shared sanitizer enforces the transcript
 * depth (4) and total-tree (32) caps while dropping malformed entries.
 */
export function buildSubagentSteps(events: readonly TheiaSessionEvent[]): TheiaSubagentStep[] {
  const calls = new Map<string, string>();
  const raw: unknown[] = [];
  for (const event of events) {
    if (event.type === 'tool/call') {
      calls.set(event.callId, event.tool);
    } else if (event.type === 'tool/result') {
      const tool = event.tool || calls.get(event.callId) || 'unknown';
      const step: Record<string, unknown> = { tool, status: event.isError ? 'error' : 'ok' };
      if (tool === THEIA_SPAWN_SUBAGENT_TOOL_NAME) {
        const nested = parseSubagentMeta(event.meta);
        if (nested && nested.steps.length > 0) step.children = nested.steps;
      }
      raw.push(step);
    }
  }
  // Keep the newest top-level steps, matching the previous flat-step behaviour.
  const candidates =
    raw.length > THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS ? raw.slice(-THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS) : raw;
  return sanitizeSubagentSteps(candidates, THEIA_TRANSCRIPT_MAX_SUBAGENT_STEPS);
}

export async function runSubagentTurn(
  deps: TheiaSubagentRunDeps,
  subRequest: TheiaSubagentRequest,
  request: TheiaAgentTurnRequest,
  spawnCount: { value: number },
): Promise<TheiaSubagentResult> {
  const subagent = deps.subagent;
  if (!subagent) throw new TheiaToolError('denied', 'Subagents are not enabled');
  if (subRequest.signal.aborted) throw new TheiaToolError('aborted', 'Subagent was aborted');
  const depth = deps.depth + 1;
  const rawMaxDepth = subagent.maxDepth ?? 1;
  const configuredMaxDepth = Number.isFinite(rawMaxDepth) ? Math.max(0, Math.floor(rawMaxDepth)) : 1;
  const maxDepth = Math.min(configuredMaxDepth, THEIA_MAX_SUBAGENT_DEPTH);
  if (depth > maxDepth) throw new TheiaToolError('denied', 'Subagent depth limit reached');
  const preset = subagent.resolvePreset?.(subRequest.presetId) ?? null;
  if (!preset) throw new TheiaToolError('denied', 'Unknown subagent preset');
  const rawMaxPerTurn = subagent.maxPerTurn ?? 2;
  const maxPerTurn = Number.isFinite(rawMaxPerTurn) ? Math.max(1, Math.floor(rawMaxPerTurn)) : 2;
  if (spawnCount.value >= maxPerTurn) {
    throw new TheiaToolError('denied', 'Subagent per-turn limit reached');
  }
  spawnCount.value += 1;

  // Least privilege: the child sees only tools that exist in the parent
  // runtime, are enabled by the preset and are allowed for the parent turn.
  const presetNames = new Set(preset.tools);
  const parentAllowed = request.allowedTools ? new Set(request.allowedTools) : null;
  const childDefs = deps.tools.listTools().filter((tool) => {
    if (!presetNames.has(tool.name)) return false;
    if (parentAllowed && !parentAllowed.has(tool.name)) return false;
    if (depth >= maxDepth && tool.name === THEIA_SPAWN_SUBAGENT_TOOL_NAME) return false;
    return true;
  });
  const childAllowed = childDefs.map((tool) => tool.name);
  const rawMaxStepsLimit = subagent.maxSteps ?? 4;
  const maxStepsLimit = Number.isFinite(rawMaxStepsLimit) ? Math.max(1, Math.floor(rawMaxStepsLimit)) : 4;
  const rawPresetSteps = preset.maxSteps ?? 4;
  const presetSteps = Number.isFinite(rawPresetSteps) ? Math.max(1, Math.floor(rawPresetSteps)) : 4;
  const childMaxSteps = Math.max(1, Math.floor(Math.min(presetSteps, maxStepsLimit)));
  const childSessionId = `${request.sessionId ?? deps.sessionId}:subagent:${subRequest.operationId}`;
  const childLog = new SessionLog({ now: deps.now });
  const childRuntime = new TheiaToolRuntime({
    autoApprove: deps.tools.autoApprove,
    events: childLog,
    sessionId: childSessionId,
    tools: childDefs,
    now: deps.now,
  });
  const child = deps.createChild({
    tools: childRuntime,
    stream: deps.stream,
    sessionLog: childLog,
    sessionId: childSessionId,
    systemPrompt: preset.systemPrompt ?? deps.defaultSystemPrompt,
    maxSteps: childMaxSteps,
    depth,
    subagent,
    loadMemories: async () => [],
    now: deps.now,
  });
  const childResult = await child.runTurn({
    userText: subRequest.task,
    credential: request.credential,
    model: request.model,
    systemPrompt: preset.systemPrompt,
    allowedTools: childAllowed,
    maxSteps: childMaxSteps,
    sessionId: childSessionId,
    signal: subRequest.signal,
  });
  if (childResult.status === 'aborted' || subRequest.signal.aborted) {
    throw new TheiaToolError('aborted', 'Subagent was aborted');
  }
  return {
    status: childResult.status,
    text: childResult.text,
    ...(childResult.usage ? { usage: { ...childResult.usage } } : {}),
    depth,
    steps: buildSubagentSteps(childLog.events),
  };
}
