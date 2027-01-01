// Theia chat transcript grouping and thinking timeline: user/assistant bubbles
// stay in order while tool and approval log entries fold into their assistant
// group or a standalone logs-only group, then render as concise timeline items.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTheiaTranscript,
  groupTheiaTranscriptEntries,
  parseSubagentMeta,
  type TheiaTranscriptEntry,
} from '../src/lib/theia/chat-transcript.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import { buildTheiaThinkingItems, type TheiaThinkItem } from '../src/lib/theia/thinking-timeline.ts';
import type { TheiaSubagentStep } from '../src/lib/theia/types.ts';

function entry(key: string, role: TheiaTranscriptEntry['role']): TheiaTranscriptEntry {
  return { key, role, labelKey: `theia.${role}`, text: key };
}

describe('groupTheiaTranscriptEntries', () => {
  it('keeps user and assistant entries as ordered groups', () => {
    const groups = groupTheiaTranscriptEntries([
      entry('u1', 'user'),
      entry('a1', 'assistant'),
      entry('u2', 'user'),
      entry('a2', 'assistant'),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.key, group.entry?.role]),
      [
        ['u1', 'user'],
        ['a1', 'assistant'],
        ['u2', 'user'],
        ['a2', 'assistant'],
      ],
    );
    assert.ok(groups.every((group) => group.logs.length === 0));
  });

  it('attaches tool and approval logs to the next assistant entry', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), tool, approval, entry('a1', 'assistant')]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.entry?.key, 'u1');
    assert.deepEqual(groups[0]?.logs, []);
    assert.equal(groups[1]?.entry?.key, 'a1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('folds trailing logs into the last assistant group', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), entry('a1', 'assistant'), tool, approval]);
    assert.equal(groups.length, 2);
    assert.equal(groups[1]?.entry?.key, 'a1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('creates a logs-only group for trailing logs after a user entry', () => {
    const tool = entry('t1', 'tool');
    const approval = entry('p1', 'approval');
    const groups = groupTheiaTranscriptEntries([entry('u1', 'user'), tool, approval]);
    assert.equal(groups.length, 2);
    assert.equal(groups[0]?.entry?.key, 'u1');
    assert.equal(groups[1]?.entry, null);
    assert.equal(groups[1]?.key, 'logs:t1+p1');
    assert.deepEqual(groups[1]?.logs, [tool, approval]);
  });

  it('flushes pending logs into a logs-only group before a consecutive user entry', () => {
    const tool = entry('t1', 'tool');
    const groups = groupTheiaTranscriptEntries([
      entry('u1', 'user'),
      entry('a1', 'assistant'),
      tool,
      entry('u2', 'user'),
    ]);
    assert.deepEqual(
      groups.map((group) => [group.key, group.entry?.role ?? null, group.logs.map((log) => log.key)]),
      [
        ['u1', 'user', []],
        ['a1', 'assistant', []],
        ['logs:t1', null, ['t1']],
        ['u2', 'user', []],
      ],
    );
  });

  it('returns no groups for empty input and stays deterministic', () => {
    assert.deepEqual(groupTheiaTranscriptEntries([]), []);
    const entries = [entry('u1', 'user'), entry('t1', 'tool'), entry('a1', 'assistant')];
    assert.deepEqual(groupTheiaTranscriptEntries(entries), groupTheiaTranscriptEntries(entries));
  });
});

describe('buildTheiaThinkingItems', () => {
  it('maps category tools to friendly labels and generic tools to pending/ok/error rows', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: '1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'run_command',
        status: 'pending',
        argsDetail: '{"command":"ls -la /"}',
      },
      {
        key: '2',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'read_file',
        status: 'ok',
        argsDetail: '{"path":"src/app.ts"}',
        detail: 'console.log(1);',
      },
      { key: '3', role: 'tool', labelKey: 'theia.tool', text: 'write_file', status: 'error', isError: true },
      { key: '4', role: 'tool', labelKey: 'theia.tool', text: 'custom_tool', status: 'ok' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      {
        key: '1',
        kind: 'tool',
        labelKey: 'theia.think_bash',
        params: { input: 'ls -la /' },
        status: 'pending',
        category: 'bash',
        tool: 'run_command',
        argsDetail: '{"command":"ls -la /"}',
      },
      {
        key: '2',
        kind: 'tool',
        labelKey: 'theia.think_read',
        params: { path: 'src/app.ts' },
        status: 'ok',
        category: 'read',
        tool: 'read_file',
        argsDetail: '{"path":"src/app.ts"}',
        detail: 'console.log(1);',
      },
      {
        key: '3',
        kind: 'tool',
        labelKey: 'theia.tool_failed',
        params: { tool: 'write_file' },
        status: 'error',
        category: 'tool',
        tool: 'write_file',
        isError: true,
      },
      {
        key: '4',
        kind: 'tool',
        labelKey: 'theia.tool_ran',
        params: { tool: 'custom_tool' },
        status: 'ok',
        category: 'tool',
        tool: 'custom_tool',
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });

  it('falls back to bare category labels when arguments are missing', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 'b', role: 'tool', labelKey: 'theia.tool', text: 'run_command', status: 'ok' },
      { key: 'r', role: 'tool', labelKey: 'theia.tool', text: 'read_file', status: 'ok' },
      { key: 's', role: 'tool', labelKey: 'theia.tool', text: 'web_search', status: 'ok' },
      { key: 'i', role: 'tool', labelKey: 'theia.tool', text: 'generate_image', status: 'ok' },
    ];
    assert.deepEqual(
      buildTheiaThinkingItems(logs).map((item) => [item.key, item.labelKey, item.params, item.category]),
      [
        ['b', 'theia.think_bash_only', undefined, 'bash'],
        ['r', 'theia.think_read_only', undefined, 'read'],
        ['s', 'theia.think_search_only', undefined, 'search'],
        ['i', 'theia.think_image_only', undefined, 'image'],
        ['done', 'theia.thinking_done', undefined, undefined],
      ],
    );
  });

  it('maps approvals to approval items with status derived from the decision', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 'p1',
        role: 'approval',
        labelKey: 'theia.approval',
        text: 'write_file: overwrite',
        decision: 'allow-once',
      },
      { key: 'p2', role: 'approval', labelKey: 'theia.approval', text: 'run: rm', decision: 'deny' },
      { key: 'p3', role: 'approval', labelKey: 'theia.approval', text: 'pending' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs, { running: true }), [
      { key: 'p1', kind: 'approval', labelKey: 'theia.approval', status: 'ok' },
      { key: 'p2', kind: 'approval', labelKey: 'theia.approval', status: 'error' },
      { key: 'p3', kind: 'approval', labelKey: 'theia.approval', status: 'pending' },
    ]);
  });

  it('keeps approval detail and argsDetail when present', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 'p1',
        role: 'approval',
        labelKey: 'theia.approval',
        text: 'run_command: ls',
        detail: 'ls -la',
        argsDetail: '{"command":"ls"}',
        decision: 'allow-once',
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs, { running: true }), [
      {
        key: 'p1',
        kind: 'approval',
        labelKey: 'theia.approval',
        status: 'ok',
        argsDetail: '{"command":"ls"}',
        detail: 'ls -la',
      },
    ]);
  });

  it('adds a live thought row while running with no logs or active thinking', () => {
    const thought = {
      key: 'step:thinking',
      kind: 'thought',
      labelKey: 'theia.thinking_now',
      status: 'pending',
      live: true,
    };
    assert.deepEqual(buildTheiaThinkingItems([], { running: true }), [thought]);
    assert.deepEqual(buildTheiaThinkingItems([], { running: true, thinking: true }), [thought]);

    const pendingTool: TheiaTranscriptEntry = {
      key: 't1',
      role: 'tool',
      labelKey: 'theia.tool',
      text: 'run_command',
      status: 'pending',
      argsDetail: '{"command":"id"}',
    };
    const toolItem = {
      key: 't1',
      kind: 'tool',
      labelKey: 'theia.think_bash',
      params: { input: 'id' },
      status: 'pending',
      category: 'bash',
      tool: 'run_command',
      argsDetail: '{"command":"id"}',
    };
    assert.deepEqual(buildTheiaThinkingItems([pendingTool], { running: true }), [toolItem]);
    assert.deepEqual(buildTheiaThinkingItems([pendingTool], { running: true, thinking: true }), [toolItem, thought]);
  });

  it('keeps the live thinking row after finished tool logs while reasoning resumes', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'run_command',
        status: 'ok',
        argsDetail: '{"command":"ls"}',
      },
      {
        key: 't2',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'read_file',
        status: 'ok',
        argsDetail: '{"path":"a.txt"}',
      },
    ];
    const items = buildTheiaThinkingItems(logs, { running: true, thinking: true });
    assert.deepEqual(
      items.map((item) => [item.key, item.kind, item.labelKey]),
      [
        ['t1', 'tool', 'theia.think_bash'],
        ['t2', 'tool', 'theia.think_read'],
        ['step:thinking', 'thought', 'theia.thinking_now'],
      ],
    );
    assert.equal(items[2]?.live, true);
  });

  it('ends completed timelines with a done item', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'run_command',
        status: 'ok',
        argsDetail: '{"command":"pwd"}',
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      {
        key: 't1',
        kind: 'tool',
        labelKey: 'theia.think_bash',
        params: { input: 'pwd' },
        status: 'ok',
        category: 'bash',
        tool: 'run_command',
        argsDetail: '{"command":"pwd"}',
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });

  it('uses subagent labels and categories for spawn_subagent tool statuses', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 's1', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'pending' },
      { key: 's2', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'ok' },
      {
        key: 's3',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'error',
        isError: true,
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs, { running: true }), [
      {
        key: 's1',
        kind: 'tool',
        labelKey: 'theia.subagent_running',
        status: 'pending',
        category: 'subagent',
        tool: 'spawn_subagent',
      },
      {
        key: 's2',
        kind: 'tool',
        labelKey: 'theia.subagent_ran',
        status: 'ok',
        category: 'subagent',
        tool: 'spawn_subagent',
      },
      {
        key: 's3',
        kind: 'tool',
        labelKey: 'theia.subagent_failed',
        status: 'error',
        category: 'subagent',
        tool: 'spawn_subagent',
        isError: true,
      },
    ]);
  });

  it('attaches subagent child steps as nested children and keeps done last', () => {
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'ok',
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            { tool: 'run_command', status: 'ok' },
            { tool: 'read_file', status: 'error' },
            { tool: 'write_file', status: 'ok' },
          ],
        },
      },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      {
        key: 't1',
        kind: 'tool',
        labelKey: 'theia.subagent_ran',
        status: 'ok',
        category: 'subagent',
        tool: 'spawn_subagent',
        children: [
          {
            key: 't1:sub0',
            kind: 'step',
            labelKey: 'theia.think_bash_only',
            status: 'ok',
            category: 'bash',
            tool: 'run_command',
          },
          {
            key: 't1:sub1',
            kind: 'step',
            labelKey: 'theia.think_read_only',
            status: 'error',
            category: 'read',
            tool: 'read_file',
          },
          {
            key: 't1:sub2',
            kind: 'step',
            labelKey: 'theia.tool_ran',
            params: { tool: 'write_file' },
            status: 'ok',
            category: 'tool',
            tool: 'write_file',
          },
        ],
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
    const live = buildTheiaThinkingItems(logs, { running: true });
    assert.deepEqual(
      live.map((item) => item.key),
      ['t1'],
    );
    assert.deepEqual(
      live[0]?.children?.map((child) => child.key),
      ['t1:sub0', 't1:sub1', 't1:sub2'],
    );
  });

  it('supports nested subagent step children and caps them defensively', () => {
    const nestedSteps = [
      {
        tool: 'spawn_subagent',
        status: 'ok',
        children: [
          { tool: 'run_command', status: 'ok' },
          { tool: 'spawn_subagent', status: 'error', children: [{ tool: 'read_file', status: 'ok' }] },
        ],
      },
    ] as unknown as NonNullable<TheiaTranscriptEntry['subagent']>['steps'];
    const logs: TheiaTranscriptEntry[] = [
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'ok',
        subagent: { depth: 1, status: 'completed', steps: nestedSteps },
      },
    ];
    const items = buildTheiaThinkingItems(logs);
    const parent = items[0];
    assert.equal(parent?.children?.[0]?.labelKey, 'theia.subagent_ran');
    assert.equal(parent?.children?.[0]?.category, 'subagent');
    assert.equal(parent?.children?.[0]?.key, 't1:sub0');
    const nested = parent?.children?.[0]?.children;
    assert.deepEqual(nested, [
      {
        key: 't1:sub0:sub0',
        kind: 'step',
        labelKey: 'theia.think_bash_only',
        status: 'ok',
        category: 'bash',
        tool: 'run_command',
      },
      {
        key: 't1:sub0:sub1',
        kind: 'step',
        labelKey: 'theia.subagent_failed',
        status: 'error',
        category: 'subagent',
        tool: 'spawn_subagent',
        children: [
          {
            key: 't1:sub0:sub1:sub0',
            kind: 'step',
            labelKey: 'theia.think_read_only',
            status: 'ok',
            category: 'read',
            tool: 'read_file',
          },
        ],
      },
    ]);
  });

  it('caps nested timeline children at 32 across the whole subagent tree', () => {
    const children = Array.from({ length: 15 }, (_, index) => ({
      tool: `child_${index}`,
      status: 'ok' as const,
    }));
    const steps: TheiaSubagentStep[] = Array.from({ length: 3 }, (_, index) => ({
      tool: `root_${index}`,
      status: 'ok',
      children,
    }));
    const items = buildTheiaThinkingItems([
      {
        key: 't1',
        role: 'tool',
        labelKey: 'theia.tool',
        text: 'spawn_subagent',
        status: 'ok',
        subagent: { depth: 1, status: 'completed', steps },
      },
    ]);
    const count = (nodes: readonly TheiaThinkItem[] | undefined): number => {
      let total = 0;
      for (const node of nodes ?? []) {
        total += 1 + count(node.children);
      }
      return total;
    };
    assert.equal(count(items[0]?.children), 32);
    assert.equal(items[0]?.children?.length, 2);
  });

  it('adds no child steps when subagent metadata is absent', () => {
    const logs: TheiaTranscriptEntry[] = [
      { key: 't1', role: 'tool', labelKey: 'theia.tool', text: 'spawn_subagent', status: 'ok' },
    ];
    assert.deepEqual(buildTheiaThinkingItems(logs), [
      {
        key: 't1',
        kind: 'tool',
        labelKey: 'theia.subagent_ran',
        status: 'ok',
        category: 'subagent',
        tool: 'spawn_subagent',
      },
      { key: 'done', kind: 'done', labelKey: 'theia.thinking_done', status: 'ok' },
    ]);
  });
});

describe('buildTheiaTranscript subagent meta', () => {
  it('attaches parsed subagent metadata to the paired tool entry', () => {
    const log = new SessionLog();
    log.append({ type: 'tool/call', callId: 'c1', tool: 'spawn_subagent', args: { task: 'do it' }, at: 100 });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'spawn_subagent',
      output: 'ok',
      at: 200,
      meta: {
        subagent: {
          depth: 1.9,
          status: 'completed',
          steps: [{ tool: 'run_command', status: 'ok' }],
        },
      },
    });
    const entries = buildTheiaTranscript(log.events);
    const toolEntries = entries.filter((item) => item.role === 'tool');
    assert.equal(toolEntries.length, 1);
    assert.equal(toolEntries[0]?.status, 'ok');
    assert.deepEqual(toolEntries[0]?.subagent, {
      depth: 1,
      status: 'completed',
      steps: [{ tool: 'run_command', status: 'ok' }],
    });
  });

  it('carries subagent metadata on standalone tool/result entries', () => {
    const log = new SessionLog();
    log.append({
      type: 'tool/result',
      callId: 'c2',
      tool: 'spawn_subagent',
      output: 'done',
      at: 300,
      meta: { subagent: { depth: 1, status: 'max-steps', steps: [] } },
    });
    const entry = buildTheiaTranscript(log.events).find((item) => item.role === 'tool');
    assert.deepEqual(entry?.subagent, { depth: 1, status: 'max-steps', steps: [] });
  });

  it('ignores malformed subagent meta and caps retained steps at 32', () => {
    const log = new SessionLog();
    log.append({
      type: 'tool/result',
      callId: 'bad1',
      tool: 'spawn_subagent',
      output: 'x',
      at: 1,
      meta: { subagent: { depth: Number.NaN, status: 'completed', steps: [] } },
    });
    log.append({
      type: 'tool/result',
      callId: 'bad2',
      tool: 'spawn_subagent',
      output: 'x',
      at: 2,
      meta: { subagent: { depth: 1, status: 'completed', steps: 'nope' } },
    });
    const steps = Array.from({ length: 40 }, (_, index) => ({
      tool: `tool_${index}`,
      status: index === 0 ? 'weird' : 'ok',
    }));
    log.append({
      type: 'tool/result',
      callId: 'c3',
      tool: 'spawn_subagent',
      output: 'x',
      at: 3,
      meta: { subagent: { depth: 1, status: 'completed', steps } },
    });
    const toolEntries = buildTheiaTranscript(log.events).filter((item) => item.role === 'tool');
    assert.equal(toolEntries.length, 3);
    assert.equal(toolEntries[0]?.subagent, undefined);
    assert.equal(toolEntries[1]?.subagent, undefined);
    assert.equal(toolEntries[2]?.subagent?.steps.length, 32);
    assert.equal(toolEntries[2]?.subagent?.steps[0]?.tool, 'tool_1');
    assert.ok(toolEntries[2]?.subagent?.steps.every((step) => step.status === 'ok'));
  });

  it('parses nested subagent children recursively', () => {
    const parsed = parseSubagentMeta({
      subagent: {
        depth: 1,
        status: 'completed',
        steps: [
          {
            tool: 'run_command',
            status: 'ok',
            children: [
              {
                tool: 'read_file',
                status: 'ok',
                children: [{ tool: 'run_command', status: 'error' }],
              },
            ],
          },
        ],
      },
    });
    assert.deepEqual(parsed, {
      depth: 1,
      status: 'completed',
      steps: [
        {
          tool: 'run_command',
          status: 'ok',
          children: [
            {
              tool: 'read_file',
              status: 'ok',
              children: [{ tool: 'run_command', status: 'error' }],
            },
          ],
        },
      ],
    });
  });

  it('accepts nested children from a step steps array and drops malformed children', () => {
    const parsed = parseSubagentMeta({
      subagent: {
        depth: 1,
        status: 'completed',
        steps: [
          {
            tool: 'spawn_subagent',
            status: 'ok',
            steps: [
              null,
              { tool: '', status: 'ok' },
              { tool: 'read_file', status: 'bad' },
              { tool: 'read_file', status: 'ok', children: 'nope' },
              42,
            ],
          },
          {
            tool: 'run_command',
            status: 'ok',
            children: [{ tool: 'write_file', status: 'error' }],
          },
        ],
      },
    });
    assert.deepEqual(parsed, {
      depth: 1,
      status: 'completed',
      steps: [
        {
          tool: 'spawn_subagent',
          status: 'ok',
          children: [{ tool: 'read_file', status: 'ok' }],
        },
        {
          tool: 'run_command',
          status: 'ok',
          children: [{ tool: 'write_file', status: 'error' }],
        },
      ],
    });
  });

  it('caps nested subagent depth at four child levels', () => {
    interface RawStep {
      tool: string;
      status: string;
      children?: RawStep[];
    }
    const nodeAt = (depth: number): RawStep => ({
      tool: `tool_${depth}`,
      status: 'ok',
      ...(depth < 6 ? { children: [nodeAt(depth + 1)] } : {}),
    });
    const parsed = parseSubagentMeta({
      subagent: { depth: 1, status: 'completed', steps: [nodeAt(0)] },
    });
    const tools: string[] = [];
    let cursor: TheiaSubagentStep | undefined = parsed?.steps[0];
    while (cursor) {
      tools.push(cursor.tool);
      cursor = cursor.children?.[0];
    }
    assert.deepEqual(tools, ['tool_0', 'tool_1', 'tool_2', 'tool_3', 'tool_4']);
  });

  it('caps total nested subagent steps at 32 across the tree', () => {
    const children = Array.from({ length: 15 }, (_, index) => ({
      tool: `child_${index}`,
      status: 'ok',
    }));
    const steps = Array.from({ length: 3 }, (_, index) => ({
      tool: `root_${index}`,
      status: 'ok',
      children,
    }));
    const parsed = parseSubagentMeta({
      subagent: { depth: 1, status: 'completed', steps },
    });
    let total = 0;
    const count = (nodes: readonly TheiaSubagentStep[] | undefined): void => {
      for (const node of nodes ?? []) {
        total += 1;
        count(node.children);
      }
    };
    count(parsed?.steps);
    assert.equal(total, 32);
    assert.equal(parsed?.steps.length, 2);
    assert.equal(parsed?.steps[0]?.children?.length, 15);
    assert.equal(parsed?.steps[1]?.children?.length, 15);
  });

  it('renders parsed nested subagent children recursively on the timeline item', () => {
    const log = new SessionLog();
    log.append({ type: 'tool/call', callId: 'c1', tool: 'spawn_subagent', args: { task: 'dig' }, at: 100 });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'spawn_subagent',
      output: 'ok',
      at: 200,
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            {
              tool: 'run_command',
              status: 'ok',
              children: [
                {
                  tool: 'read_file',
                  status: 'ok',
                  children: [{ tool: 'run_command', status: 'error' }],
                },
              ],
            },
          ],
        },
      },
    });
    const entries = buildTheiaTranscript(log.events);
    const toolEntry = entries.find((item) => item.role === 'tool');
    assert.ok(toolEntry);
    assert.deepEqual(toolEntry.subagent?.steps, [
      {
        tool: 'run_command',
        status: 'ok',
        children: [
          {
            tool: 'read_file',
            status: 'ok',
            children: [{ tool: 'run_command', status: 'error' }],
          },
        ],
      },
    ]);
    const items = buildTheiaThinkingItems(entries);
    const parent = items.find((item) => item.category === 'subagent');
    assert.ok(parent?.children);
    assert.deepEqual(parent.children, [
      {
        key: `${toolEntry.key}:sub0`,
        kind: 'step',
        labelKey: 'theia.think_bash_only',
        status: 'ok',
        category: 'bash',
        tool: 'run_command',
        children: [
          {
            key: `${toolEntry.key}:sub0:sub0`,
            kind: 'step',
            labelKey: 'theia.think_read_only',
            status: 'ok',
            category: 'read',
            tool: 'read_file',
            children: [
              {
                key: `${toolEntry.key}:sub0:sub0:sub0`,
                kind: 'step',
                labelKey: 'theia.think_bash_only',
                status: 'error',
                category: 'bash',
                tool: 'run_command',
              },
            ],
          },
        ],
      },
    ]);
  });
});

describe('buildTheiaTranscript turn durations', () => {
  it('annotates assistant entries with elapsedMs between turn/start and turn/end', () => {
    const log = new SessionLog();
    log.append({ type: 'turn/start', turnId: 't1', at: 1000 });
    log.append({ type: 'user/message', text: 'first', at: 1100 });
    log.append({ type: 'tool/call', callId: 'c1', tool: 'run_command', args: {}, at: 1200 });
    log.append({ type: 'tool/result', callId: 'c1', tool: 'run_command', output: 'ok', at: 1300 });
    log.append({ type: 'assistant/message', text: 'done', at: 2000 });
    log.append({ type: 'turn/end', turnId: 't1', at: 8500 });
    log.append({ type: 'turn/start', turnId: 't2', at: 9000 });
    log.append({ type: 'assistant/message', text: 'again', at: 9500 });
    log.append({ type: 'turn/end', turnId: 't2', at: 11000 });

    const entries = buildTheiaTranscript(log.events);
    const assistants = entries.filter((item) => item.role === 'assistant');
    assert.deepEqual(
      assistants.map((item) => [item.text, item.elapsedMs]),
      [
        ['done', 7500],
        ['again', 2000],
      ],
    );
    assert.equal(entries.find((item) => item.role === 'user')?.elapsedMs, undefined);
    assert.equal(entries.find((item) => item.role === 'tool')?.elapsedMs, undefined);
  });

  it('clamps negative durations and leaves turns without an end unannotated', () => {
    const log = new SessionLog();
    log.append({ type: 'turn/start', turnId: 't1', at: 5000 });
    log.append({ type: 'assistant/message', text: 'clamped', at: 5100 });
    log.append({ type: 'turn/end', turnId: 't1', at: 4000 });
    log.append({ type: 'turn/start', turnId: 't2', at: 6000 });
    log.append({ type: 'assistant/message', text: 'open', at: 6100 });

    const entries = buildTheiaTranscript(log.events);
    assert.equal(entries.find((item) => item.text === 'clamped')?.elapsedMs, 0);
    assert.equal(entries.find((item) => item.text === 'open')?.elapsedMs, undefined);
  });
});
