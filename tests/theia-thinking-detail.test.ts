// Theia thinking details: classify tools, extract inputs, map tool output to
// structured shell/code/search/image/text views, and summarize a turn's
// thought and tool counts for the live card header.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SessionLog } from '../src/lib/theia/events.ts';
import { buildTheiaThinkDetail, type TheiaThinkDetail } from '../src/lib/theia/thinking-detail.ts';
import {
  buildTheiaThinkingItems,
  classifyTheiaTool,
  extractTheiaThinkInput,
  summarizeTheiaTurn,
  type TheiaThinkItem,
} from '../src/lib/theia/thinking-timeline.ts';

function item(overrides: Partial<TheiaThinkItem>): TheiaThinkItem {
  return { key: 'k', kind: 'tool', labelKey: 'theia.tool', ...overrides };
}

describe('classifyTheiaTool', () => {
  it('classifies bash, read, search, image, subagent and generic tools', () => {
    assert.equal(classifyTheiaTool('run_command'), 'bash');
    assert.equal(classifyTheiaTool(' BASH '), 'bash');
    assert.equal(classifyTheiaTool('exec'), 'bash');
    assert.equal(classifyTheiaTool('read_file'), 'read');
    assert.equal(classifyTheiaTool('view_file'), 'read');
    assert.equal(classifyTheiaTool('web_search'), 'search');
    assert.equal(classifyTheiaTool('Search_About'), 'search');
    assert.equal(classifyTheiaTool('generate_image'), 'image');
    assert.equal(classifyTheiaTool('read_image'), 'image');
    assert.equal(classifyTheiaTool('spawn_subagent'), 'subagent');
    assert.equal(classifyTheiaTool('write_file'), 'tool');
    assert.equal(classifyTheiaTool(''), 'tool');
  });
});

describe('extractTheiaThinkInput', () => {
  it('reads category-specific keys from argument JSON', () => {
    assert.equal(extractTheiaThinkInput('bash', '{"command":"ls -la /","timeoutMs":1000}'), 'ls -la /');
    assert.equal(extractTheiaThinkInput('bash', '{"cmd":"pwd"}'), 'pwd');
    assert.equal(extractTheiaThinkInput('read', '{"path":"/etc/hosts"}'), '/etc/hosts');
    assert.equal(extractTheiaThinkInput('read', '{"file":"src/app.ts"}'), 'src/app.ts');
    assert.equal(extractTheiaThinkInput('search', '{"query":"flaxia design"}'), 'flaxia design');
    assert.equal(extractTheiaThinkInput('search', '{"q":"theia"}'), 'theia');
    assert.equal(extractTheiaThinkInput('image', '{"prompt":"a calm lake"}'), 'a calm lake');
  });

  it('collapses whitespace, truncates long input and falls back to raw text', () => {
    assert.equal(extractTheiaThinkInput('bash', '{"command":"echo  a\\n  b"}'), 'echo a b');
    const long = extractTheiaThinkInput('bash', JSON.stringify({ command: 'x'.repeat(200) }));
    assert.equal(long.length, 121);
    assert.ok(long.endsWith('…'));
    assert.equal(extractTheiaThinkInput('bash', 'pwd'), 'pwd');
    assert.equal(extractTheiaThinkInput('bash', undefined), '');
    assert.equal(extractTheiaThinkInput('bash', '{"command":"   "}'), '');
    assert.equal(extractTheiaThinkInput('read', '{"unrelated":"x"}'), '');
  });
});

describe('buildTheiaThinkDetail', () => {
  it('renders live thinking text as markdown only when non-empty', () => {
    const live = item({ kind: 'thought', live: true, status: 'pending', labelKey: 'theia.thinking_now' });
    assert.deepEqual(buildTheiaThinkDetail(live, { liveThinking: 'Let me think…' }), {
      kind: 'text',
      text: 'Let me think…',
      markdown: true,
    });
    assert.equal(buildTheiaThinkDetail(live, { liveThinking: '   ' }), null);
    assert.equal(buildTheiaThinkDetail(live), null);
  });

  it('renders bash output as a shell transcript with fallbacks', () => {
    const bash = item({
      category: 'bash',
      argsDetail: '{"command":"ls -la /"}',
      detail: JSON.stringify({ exitCode: 2, stdout: 'out', stderr: 'err', timedOut: false }),
    });
    assert.deepEqual(buildTheiaThinkDetail(bash), {
      kind: 'shell',
      command: 'ls -la /',
      stdout: 'out',
      stderr: 'err',
      exitCode: 2,
    });
    const timedOut = item({
      category: 'bash',
      argsDetail: '{"command":"sleep 10"}',
      detail: JSON.stringify({ exitCode: -1, stdout: '', stderr: '', timedOut: true }),
    });
    assert.deepEqual(buildTheiaThinkDetail(timedOut), {
      kind: 'shell',
      command: 'sleep 10',
      stdout: '',
      stderr: '',
      exitCode: -1,
      timedOut: true,
    });
    const raw = item({ category: 'bash', argsDetail: '{"command":"pwd"}', detail: '/workspace' });
    assert.deepEqual(buildTheiaThinkDetail(raw), {
      kind: 'shell',
      command: 'pwd',
      stdout: '/workspace',
      stderr: '',
      exitCode: null,
    });
    const pending = item({ category: 'bash', argsDetail: '{"command":"id"}' });
    assert.deepEqual(buildTheiaThinkDetail(pending), {
      kind: 'shell',
      command: 'id',
      stdout: '',
      stderr: '',
      exitCode: null,
    });
    assert.equal(buildTheiaThinkDetail(item({ category: 'bash' })), null);
    const structural = item({ category: 'tool', detail: JSON.stringify({ stdout: 'ok', exitCode: 0 }) });
    assert.deepEqual(buildTheiaThinkDetail(structural), {
      kind: 'shell',
      command: null,
      stdout: 'ok',
      stderr: '',
      exitCode: 0,
    });
  });

  it('renders read output as code with a language guess', () => {
    const read = item({
      category: 'read',
      argsDetail: '{"path":"src/app.ts"}',
      detail: JSON.stringify({ content: 'const x = 1;' }),
    });
    assert.deepEqual(buildTheiaThinkDetail(read), { kind: 'code', text: 'const x = 1;', language: 'ts' });
    const blocks = item({
      category: 'read',
      argsDetail: '{"path":"notes.md"}',
      detail: JSON.stringify([
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ]),
    });
    assert.deepEqual(buildTheiaThinkDetail(blocks), { kind: 'code', text: 'first\nsecond', language: 'md' });
    const raw = item({
      category: 'read',
      argsDetail: '{"path":"data.txt"}',
      detail: 'plain file text',
    });
    assert.deepEqual(buildTheiaThinkDetail(raw), { kind: 'code', text: 'plain file text', language: 'txt' });
    const unknownPath = item({ category: 'read', argsDetail: '{"path":"file.bin"}', detail: 'x' });
    assert.deepEqual(buildTheiaThinkDetail(unknownPath), { kind: 'code', text: 'x' });
    const pending = item({ category: 'read', argsDetail: '{"path":"src/app.ts"}' });
    assert.equal(buildTheiaThinkDetail(pending), null);
    const structural = item({ detail: JSON.stringify({ content: 'generic content' }) });
    assert.deepEqual(buildTheiaThinkDetail(structural), { kind: 'code', text: 'generic content' });
  });

  it('renders search results, limits to five and filters URLs', () => {
    const many = Array.from({ length: 7 }, (_, index) => ({
      title: `Result ${index}`,
      url: index === 0 ? 'javascript:alert(1)' : `https://example.com/${index}`,
      snippet: `  snippet\n${index}  `,
    }));
    many[1] = { name: 'Named', link: 'http://example.org/a', description: 'desc' };
    const search = item({
      category: 'search',
      argsDetail: '{"query":"flaxia"}',
      detail: JSON.stringify({ results: many }),
    });
    const detail = buildTheiaThinkDetail(search);
    assert.ok(detail && detail.kind === 'search');
    assert.equal(detail.results.length, 5);
    assert.deepEqual(detail.results[0], { title: 'Result 0', url: null, snippet: 'snippet 0' });
    assert.deepEqual(detail.results[1], { title: 'Named', url: 'http://example.org/a', snippet: 'desc' });
    assert.deepEqual(detail.results[2], {
      title: 'Result 2',
      url: 'https://example.com/2',
      snippet: 'snippet 2',
    });

    const wrapped = item({
      category: 'search',
      detail: JSON.stringify({ web: { results: [{ title: 'Wrapped', url: 'https://a.example/' }] } }),
    });
    const wrappedDetail = buildTheiaThinkDetail(wrapped);
    assert.ok(wrappedDetail && wrappedDetail.kind === 'search');
    assert.deepEqual(wrappedDetail.results, [{ title: 'Wrapped', url: 'https://a.example/', snippet: '' }]);

    const structural = item({
      detail: JSON.stringify({ results: [{ title: 'Generic', url: 'https://a.example/' }] }),
    });
    const structuralDetail = buildTheiaThinkDetail(structural);
    assert.ok(structuralDetail && structuralDetail.kind === 'search');
    assert.equal(structuralDetail.results[0]?.title, 'Generic');

    const noValid = item({ category: 'search', detail: JSON.stringify({ results: [1, 2, 3] }) });
    const noValidDetail = buildTheiaThinkDetail(noValid);
    assert.ok(noValidDetail && noValidDetail.kind === 'text');
    assert.equal(noValidDetail.text, JSON.stringify({ results: [1, 2, 3] }));

    const raw = item({ category: 'search', detail: 'search failed' });
    assert.deepEqual(buildTheiaThinkDetail(raw), { kind: 'text', text: 'search failed' });
    assert.equal(buildTheiaThinkDetail(item({ category: 'search' })), null);
  });

  it('collects safe images from data URLs, base64 objects, content blocks and root-relative paths', () => {
    const base64Object = item({
      category: 'image',
      argsDetail: '{"prompt":"draw a fox"}',
      detail: JSON.stringify({
        images: [{ mimeType: 'image/png', base64: 'aGVsbG8=', alt: 'Fox' }],
        text: 'done',
      }),
    });
    assert.deepEqual(buildTheiaThinkDetail(base64Object), {
      kind: 'image',
      images: [{ src: 'data:image/png;base64,aGVsbG8=', alt: 'Fox' }],
      text: 'done',
    });

    const block = item({
      category: 'image',
      detail: JSON.stringify([
        {
          type: 'image',
          source: { type: 'base64', media_type: 'image/jpeg', data: 'YWI=' },
          caption: 'Block caption',
        },
      ]),
    });
    assert.deepEqual(buildTheiaThinkDetail(block), {
      kind: 'image',
      images: [{ src: 'data:image/jpeg;base64,YWI=', alt: 'Block caption' }],
    });

    const dataUrl = item({
      category: 'image',
      detail: JSON.stringify({ image: 'data:image/svg+xml;base64,PHN2Zz4=' }),
    });
    assert.deepEqual(buildTheiaThinkDetail(dataUrl), {
      kind: 'image',
      images: [{ src: 'data:image/svg+xml;base64,PHN2Zz4=', alt: 'image' }],
    });

    const sameOrigin = item({
      category: 'image',
      detail: JSON.stringify({ imageUrl: '/media/pic.png', alt: 'Pic' }),
    });
    assert.deepEqual(buildTheiaThinkDetail(sameOrigin), {
      kind: 'image',
      images: [{ src: '/media/pic.png', alt: 'Pic' }],
    });

    const unsafe = item({
      category: 'image',
      detail: JSON.stringify({
        image: 'javascript:alert(1)',
        other: 'http://example.com/pic.png',
        third: 'blob:https://example.com/x',
        remote: 'https://cdn.example.com/pic.png',
        protocolRelative: '//cdn.example.com/pic.png',
        backslash: '/\\cdn.example.com/pic.png',
      }),
    });
    assert.deepEqual(buildTheiaThinkDetail(unsafe), {
      kind: 'text',
      text: JSON.stringify(
        {
          image: 'javascript:alert(1)',
          other: 'http://example.com/pic.png',
          third: 'blob:https://example.com/x',
          remote: 'https://cdn.example.com/pic.png',
          protocolRelative: '//cdn.example.com/pic.png',
          backslash: '/\\cdn.example.com/pic.png',
        },
        null,
        2,
      ),
    });

    const argsImage = item({
      category: 'image',
      argsDetail: JSON.stringify({ image: '/uploads/arg.webp' }),
      detail: JSON.stringify({ ok: true }),
    });
    assert.deepEqual(buildTheiaThinkDetail(argsImage), {
      kind: 'image',
      images: [{ src: '/uploads/arg.webp', alt: 'image' }],
    });

    const argsRemote = item({
      category: 'image',
      argsDetail: JSON.stringify({ image: 'https://cdn.example.com/arg.webp' }),
      detail: JSON.stringify({ ok: true }),
    });
    assert.deepEqual(buildTheiaThinkDetail(argsRemote), {
      kind: 'text',
      text: JSON.stringify({ ok: true }, null, 2),
    });
  });

  it('renders approval details and generic JSON or text', () => {
    const approval = item({ kind: 'approval', detail: '{"command":"rm -rf /tmp/x"}' });
    assert.deepEqual(buildTheiaThinkDetail(approval), {
      kind: 'text',
      text: '{"command":"rm -rf /tmp/x"}',
      markdown: false,
    });
    assert.deepEqual(buildTheiaThinkDetail(item({ kind: 'approval', argsDetail: 'args' })), {
      kind: 'text',
      text: 'args',
      markdown: false,
    });
    assert.equal(buildTheiaThinkDetail(item({ kind: 'approval' })), null);

    const json = item({ category: 'tool', detail: JSON.stringify({ ok: true, count: 2 }) });
    assert.deepEqual(buildTheiaThinkDetail(json), {
      kind: 'text',
      text: JSON.stringify({ ok: true, count: 2 }, null, 2),
    });
    const text = item({ category: 'tool', detail: 'plain output' });
    assert.deepEqual(buildTheiaThinkDetail(text), { kind: 'text', text: 'plain output' });
    const argsOnly = item({ category: 'tool', argsDetail: '{"path":"a.txt","n":1}' });
    assert.deepEqual(buildTheiaThinkDetail(argsOnly), {
      kind: 'text',
      text: JSON.stringify({ path: 'a.txt', n: 1 }, null, 2),
    });
    assert.equal(buildTheiaThinkDetail(item({ category: 'tool' })), null);

    const long = item({ category: 'tool', detail: 'x'.repeat(20_000) });
    const longDetail: TheiaThinkDetail | null = buildTheiaThinkDetail(long);
    assert.ok(longDetail && longDetail.kind === 'text');
    assert.equal(longDetail.text.length, 16_001);
    assert.ok(longDetail.text.endsWith('…'));
  });
});

describe('summarizeTheiaTurn', () => {
  it('counts thoughts and tools from the last turn only', () => {
    const log = new SessionLog({ now: () => 100 });
    log.append({
      type: 'tool/result',
      callId: 'old',
      tool: 'run_command',
      output: {},
      meta: { subagent: { depth: 1, status: 'completed', steps: [{ tool: 'read_file', status: 'ok' }] } },
    });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({ type: 'assistant/message', text: 'Earlier thought' });
    log.append({ type: 'tool/call', callId: 'c0', tool: 'run_command', args: {} });
    log.append({ type: 'tool/result', callId: 'c0', tool: 'run_command', output: {} });
    log.append({ type: 'turn/end', turnId: 't1' });
    log.append({ type: 'turn/start', turnId: 't2' });
    log.append({ type: 'assistant/message', text: 'Thinking one' });
    log.append({ type: 'tool/call', callId: 'c1', tool: 'run_command', args: {} });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'run_command',
      output: {},
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            { tool: 'read_file', status: 'ok' },
            { tool: 'write_file', status: 'error' },
          ],
        },
      },
    });
    log.append({ type: 'assistant/message', text: 'Thinking two' });
    assert.deepEqual(summarizeTheiaTurn(log.events, false), { thoughts: 2, tools: 3 });
    assert.deepEqual(summarizeTheiaTurn(log.events, true), { thoughts: 3, tools: 3 });
  });

  it('ignores malformed subagent meta, caps steps and handles missing turn/start', () => {
    const log = new SessionLog({ now: () => 100 });
    log.append({
      type: 'tool/result',
      callId: 'bad',
      tool: 'spawn_subagent',
      output: {},
      meta: { subagent: { depth: 1, status: 'completed', steps: 'nope' } },
    });
    log.append({
      type: 'tool/result',
      callId: 'many',
      tool: 'spawn_subagent',
      output: {},
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: Array.from({ length: 40 }, () => ({ tool: 'read_file', status: 'ok' })),
        },
      },
    });
    assert.deepEqual(summarizeTheiaTurn(log.events, true), { thoughts: 1, tools: 32 });
    assert.deepEqual(summarizeTheiaTurn(log.events, false), { thoughts: 0, tools: 0 });
  });

  it('counts nested subagent child steps recursively', () => {
    const log = new SessionLog({ now: () => 100 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({
      type: 'tool/result',
      callId: 'c1',
      tool: 'spawn_subagent',
      output: {},
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            {
              tool: 'spawn_subagent',
              status: 'ok',
              children: [
                { tool: 'read_file', status: 'ok', children: [{ tool: 'run_command', status: 'ok' }] },
                { tool: 'write_file', status: 'error' },
              ],
            },
            { tool: 'read_file', status: 'ok' },
          ],
        },
      },
    });
    assert.deepEqual(summarizeTheiaTurn(log.events, false), { thoughts: 0, tools: 5 });
    assert.deepEqual(summarizeTheiaTurn(log.events, true), { thoughts: 1, tools: 5 });
  });

  it('ignores malformed nested steps, caps depth and total tree steps', () => {
    const malformed = new SessionLog({ now: () => 100 });
    malformed.append({ type: 'turn/start', turnId: 't1' });
    malformed.append({
      type: 'tool/result',
      callId: 'm1',
      tool: 'spawn_subagent',
      output: {},
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: [
            {
              tool: 'spawn_subagent',
              status: 'ok',
              children: [
                null,
                { tool: '', status: 'ok' },
                { tool: 'run_command', status: 'bad' },
                { tool: 'read_file', status: 'ok' },
              ],
            },
            { tool: 'write_file', status: 'ok', children: 'nope' },
          ],
        },
      },
    });
    assert.deepEqual(summarizeTheiaTurn(malformed.events, false), { thoughts: 0, tools: 3 });

    const capped = new SessionLog({ now: () => 100 });
    capped.append({ type: 'turn/start', turnId: 't2' });
    const children = Array.from({ length: 20 }, (_, index) => ({ tool: `child_${index}`, status: 'ok' }));
    capped.append({
      type: 'tool/result',
      callId: 'cap',
      tool: 'spawn_subagent',
      output: {},
      meta: {
        subagent: {
          depth: 1,
          status: 'completed',
          steps: Array.from({ length: 3 }, (_, index) => ({ tool: `root_${index}`, status: 'ok', children })),
        },
      },
    });
    assert.deepEqual(summarizeTheiaTurn(capped.events, false), { thoughts: 0, tools: 32 });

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
    const deep = new SessionLog({ now: () => 100 });
    deep.append({ type: 'turn/start', turnId: 't3' });
    deep.append({
      type: 'tool/result',
      callId: 'deep',
      tool: 'spawn_subagent',
      output: {},
      meta: { subagent: { depth: 1, status: 'completed', steps: [nodeAt(0)] } },
    });
    assert.deepEqual(summarizeTheiaTurn(deep.events, false), { thoughts: 0, tools: 5 });
  });
});

describe('Theia thinking UI source guardrails', () => {
  const ROOT = fileURLToPath(new URL('..', import.meta.url));

  it('marks every detail image lazy and no-referrer', () => {
    const source = readFileSync(`${ROOT}src/lib/svelte/theia/TheiaThinkingDetail.svelte`, 'utf8');
    const images = source.match(/<img\b[^>]*>/g) ?? [];
    assert.ok(images.length > 0, 'expected at least one <img> in TheiaThinkingDetail');
    for (const image of images) {
      assert.ok(image.includes('loading="lazy"'), `img missing loading="lazy": ${image}`);
      assert.ok(image.includes('referrerpolicy="no-referrer"'), `img missing referrerpolicy: ${image}`);
    }
  });

  it('makes the collapsed thinking body inert while keeping aria state', () => {
    const source = readFileSync(`${ROOT}src/lib/svelte/theia/TheiaThinkingPanel.svelte`, 'utf8');
    const body = source.match(/<div[^>]*class="theia-think__body"[^>]*>/)?.[0] ?? '';
    assert.ok(body.includes('inert={!open}'), 'collapsed thinking body must be inert');
    assert.ok(body.includes('aria-hidden={!open}'), 'thinking body must keep aria-hidden');
    assert.ok(source.includes('aria-expanded={open}'), 'thinking header must keep aria-expanded');
  });

  it('surfaces resumed live reasoning after tool logs and raises the subagent depth cap', () => {
    const transcript = readFileSync(`${ROOT}src/lib/svelte/theia/TheiaChatTranscript.svelte`, 'utf8');
    assert.match(
      transcript,
      /buildTheiaThinkingItems\(\s*liveLogs,\s*\{\s*running:\s*true,\s*thinking:[\s\S]*?liveThinking/,
      'live thinking row must include resumed liveThinking after tool logs',
    );
    const chat = readFileSync(`${ROOT}src/lib/svelte/theia/TheiaAgentChat.svelte`, 'utf8');
    const depthMatch = chat.match(/maxDepth:\s*(\d+)/);
    assert.ok(depthMatch, 'expected TheiaAgentChat to configure subagent maxDepth');
    const maxDepth = Number(depthMatch[1]);
    assert.ok(maxDepth >= 2 && maxDepth <= 4, `unexpected subagent maxDepth: ${maxDepth}`);
    const resets = chat.split('\n').filter((line) => line.includes('liveThinking = '));
    assert.ok(resets.length >= 2, 'liveThinking must reset between steps and turns');
  });
});

describe('buildTheiaThinkingItems tool categories', () => {
  it('builds category-aware labels and keeps details on tool items', () => {
    const items = buildTheiaThinkingItems(
      [
        {
          key: 'b1',
          role: 'tool',
          labelKey: 'theia.tool',
          text: 'run_command',
          status: 'ok',
          argsDetail: '{"command":"ls -la"}',
          detail: '{"stdout":"total 0","exitCode":0}',
        },
        {
          key: 'r1',
          role: 'tool',
          labelKey: 'theia.tool',
          text: 'read_file',
          status: 'error',
          argsDetail: '{"path":"missing.txt"}',
          detail: 'not found',
          isError: true,
        },
        {
          key: 's1',
          role: 'tool',
          labelKey: 'theia.tool',
          text: 'web_search',
          status: 'pending',
          argsDetail: '{"query":"theia"}',
        },
      ],
      { running: true },
    );
    assert.deepEqual(items, [
      {
        key: 'b1',
        kind: 'tool',
        labelKey: 'theia.think_bash',
        params: { input: 'ls -la' },
        status: 'ok',
        category: 'bash',
        tool: 'run_command',
        argsDetail: '{"command":"ls -la"}',
        detail: '{"stdout":"total 0","exitCode":0}',
      },
      {
        key: 'r1',
        kind: 'tool',
        labelKey: 'theia.think_read',
        params: { path: 'missing.txt' },
        status: 'error',
        category: 'read',
        tool: 'read_file',
        argsDetail: '{"path":"missing.txt"}',
        detail: 'not found',
        isError: true,
      },
      {
        key: 's1',
        kind: 'tool',
        labelKey: 'theia.think_search',
        params: { query: 'theia' },
        status: 'pending',
        category: 'search',
        tool: 'web_search',
        argsDetail: '{"query":"theia"}',
      },
    ]);
  });
});
