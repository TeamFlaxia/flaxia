// Flaxia Theia harness core: shared types for tools, approvals, sessions,
// skills, plugins and model providers. Pure TypeScript (no browser/DOM/Node
// APIs) so the harness runs in the page and in Node unit tests.

export type TheiaActionKind =
  | 'read'
  | 'write'
  | 'execute'
  | 'delete'
  | 'send'
  | 'share'
  | 'post'
  | 'pay'
  | 'credential'
  | 'security';

export type TheiaApprovalDecision = 'allow-once' | 'allow-conversation' | 'allow-always' | 'deny';

/** Token usage attached to assistant messages. */
export interface TheiaUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
}

/** A minimal JSON-schema subset used by tool manifests. */
export interface TheiaJsonSchema {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean' | 'null';
  description?: string;
  properties?: Record<string, TheiaJsonSchema>;
  required?: readonly string[];
  items?: TheiaJsonSchema;
  enum?: readonly unknown[];
}

export interface TheiaToolCall {
  callId: string;
  tool: string;
  args: unknown;
  operationId?: string;
  /** Set when streamed tool arguments were not valid JSON; the agent must not execute the call. */
  argsError?: string;
}

export interface TheiaToolPresentation {
  kind?: 'text' | 'command' | 'json';
  title?: string;
  text?: string;
  exitCode?: number | null;
}

export interface TheiaToolContext {
  /** Aborted when the caller cancels or the tool's timeout expires. */
  signal: AbortSignal;
  /** Stable id of this operation (idempotent receipts key on it). */
  operationId: string;
  tool: string;
  sessionId?: string;
  /** Child-agent runner injected by TheiaAgent when subagents are configured. */
  runSubagent?: TheiaSubagentRunner;
}

export interface TheiaToolOutput {
  output: unknown;
  presentation?: TheiaToolPresentation;
  /** Optional JSON-safe metadata merged into the `tool/result` session event. */
  meta?: Record<string, unknown>;
}

export interface TheiaSubagentStep {
  tool: string;
  status: 'ok' | 'error';
  /** Bounded nested child steps when a subagent delegated further work. */
  children?: TheiaSubagentStep[];
}

export interface TheiaSubagentResult {
  status: 'completed' | 'aborted' | 'max-steps';
  text: string;
  usage?: TheiaUsage;
  depth: number;
  steps: TheiaSubagentStep[];
}

export interface TheiaSubagentRequest {
  task: string;
  presetId?: string;
  operationId: string;
  signal: AbortSignal;
}

export type TheiaSubagentRunner = (request: TheiaSubagentRequest) => Promise<TheiaSubagentResult>;

export interface TheiaToolDefinition {
  name: string;
  description: string;
  parameters: TheiaJsonSchema;
  actionKind: TheiaActionKind;
  /** Per-tool timeout; the runtime defaults to 30 seconds. */
  timeoutMs?: number;
  execute(ctx: TheiaToolContext, args: Record<string, unknown>): Promise<TheiaToolOutput>;
}

export interface TheiaApprovalRequest {
  id: string;
  tool: string;
  actionKind: TheiaActionKind;
  summary: string;
  argsPreview: string;
  contentHash: string;
}

export type TheiaProviderId = 'opencode-go' | 'commandcode' | 'openrouter' | 'byom';

/** Encrypted Vault payload for one provider credential (docs/theia.md §7). */
export interface TheiaProviderCredential {
  provider: TheiaProviderId;
  apiKey: string;
  baseUrl?: string;
  defaultModel?: string;
}

/**
 * Per-session agent preset: persona, tools, optional default model and step
 * limit (docs/theia.md §4). Built-in presets are always available; custom
 * presets are stored per account in localStorage.
 */
export interface TheiaAgentPreset {
  id: string;
  name: string;
  description: string;
  systemPrompt?: string;
  tools: readonly string[];
  maxSteps: number;
  model?: string;
  builtin?: boolean;
  /** Enables the OpenUI generative-UI prompt/rendering path for this preset (defaults to true). */
  ui?: boolean;
}

export interface TheiaSkill {
  name: string;
  description: string;
  whenToUse?: string;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  tools: string[];
  body: string;
  source?: string;
}

export interface TheiaPanelSpec {
  id: string;
  title: string;
}

export type TheiaPluginStatus = 'active' | 'planned';

export interface TheiaPluginManifest {
  id: string;
  title: string;
  description?: string;
  status?: TheiaPluginStatus;
  tools?: readonly string[];
  skills?: readonly string[];
  panels?: readonly TheiaPanelSpec[];
  uiComponents?: readonly string[];
  uiFunctions?: readonly string[];
  uiActions?: readonly string[];
}
