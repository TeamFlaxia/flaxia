// Theia OpenUI generative UI Phase 1: library definitions, parser/streaming
// equivalence, prompt generation, fenced/bare detection, plugin manifest parity,
// Interactive preset capability and agent uiPrompt delivery.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createParser, createStreamingParser } from '@openuidev/lang-core';
import { TheiaAgent } from '../src/lib/theia/agent.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import type { TheiaModelRequest, TheiaModelStreamEvent } from '../src/lib/theia/model-client.ts';
import {
  hasOpenUiProgram,
  openUiRenderDecision,
  shouldRenderOpenUiSegment,
  splitOpenUiSegments,
} from '../src/lib/theia/openui/detect.ts';
import {
  getTheiaOpenUiLibrary,
  getTheiaOpenUiLibrarySchema,
  getTheiaOpenUiLibrarySpec,
  THEIA_OPENUI_ACTIONS,
  THEIA_OPENUI_COMPONENTS,
  THEIA_OPENUI_FUNCTIONS,
  THEIA_OPENUI_LIBRARY_ID,
  THEIA_OPENUI_ROOT,
} from '../src/lib/theia/openui/library.ts';
import {
  getTheiaOpenUiPrompt,
  THEIA_OPENUI_PROMPT_MAX_CHARS,
  THEIA_OPENUI_PROMPT_VERSION,
} from '../src/lib/theia/openui/prompt.ts';
import { createBuiltinPluginRegistry, THEIA_UI_PLUGIN, validatePluginManifest } from '../src/lib/theia/plugins.ts';
import {
  normalizeTheiaAgentPreset,
  THEIA_BUILTIN_AGENT_PRESETS,
  validateTheiaAgentPreset,
} from '../src/lib/theia/presets.ts';
import { TheiaToolRuntime } from '../src/lib/theia/tools.ts';
import type { TheiaProviderCredential } from '../src/lib/theia/types.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const GOLDEN_PROGRAM = `root = Card([header, body, table, footer, actions], "Build summary")
header = Row([Title("Build 42", 2), Badge("Ready", "success")], 8, "center")
body = Col([Text("All checks passed.", true), Caption("Updated today"), List(["Tests", "Docs"], true), Divider()], 10, "start")
table = Table(["Name", "Status"], [["Tests", "Green"], ["Docs", "Updated"]])
footer = Row([Input($name, "Name", "Your name"), TextArea($notes, "Notes", "Write...", 3), Checkbox($agree, "I agree"), Select($choice, ["One", "Two"], "Pick")], 8, "start", true)
actions = Row([Button("Copy", @CopyToClipboard("done"), "solid"), Button("Ask", @ToAssistant("Hi"), "ghost"), Button("Reset", @Reset($name), "outline"), Link("Help", "https://flaxia.app/")], 8)`;

describe('Theia OpenUI library', () => {
  it('memoizes the library and matches the plugin manifest names', () => {
    const library = getTheiaOpenUiLibrary();
    assert.equal(library, getTheiaOpenUiLibrary());
    assert.equal(library.id, THEIA_OPENUI_LIBRARY_ID);
    assert.equal(library.root, THEIA_OPENUI_ROOT);
    assert.deepEqual(Object.keys(library.components), [...THEIA_OPENUI_COMPONENTS]);
    assert.deepEqual(Object.keys(library.functions ?? {}), [...THEIA_OPENUI_FUNCTIONS]);
    assert.deepEqual(Object.keys(library.actions ?? {}), [...THEIA_OPENUI_ACTIONS]);
    const schema = getTheiaOpenUiLibrarySchema();
    for (const name of THEIA_OPENUI_COMPONENTS) {
      assert.ok(schema.$defs?.[name], `missing schema $defs entry for ${name}`);
    }
    assert.ok(schema.actions?.CopyToClipboard, 'CopyToClipboard action schema missing');
    assert.ok(schema.functions?.Clamp && schema.functions?.Percent && schema.functions?.Default);
    const spec = getTheiaOpenUiLibrarySpec();
    assert.equal(spec.root, 'Card');
  });

  it('parses golden programs with multiple components and actions', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Card');
    const result = parser.parse(GOLDEN_PROGRAM);
    assert.ok(result.root);
    assert.equal(result.root.typeName, 'Card');
    assert.equal(result.root.props.title, 'Build summary');
    assert.deepEqual(result.meta.errors, []);
    assert.deepEqual(result.meta.unresolved, []);
    assert.deepEqual(result.meta.orphaned, []);
    assert.equal(result.meta.incomplete, false);
    const children = result.root.props.children as Array<{ typeName: string }>;
    assert.deepEqual(
      children.map((child) => child.typeName),
      ['Row', 'Col', 'Table', 'Row', 'Row'],
    );
    const col = children[1] as { props: { children: Array<{ typeName: string }> } };
    assert.deepEqual(
      col.props.children.map((child) => child.typeName),
      ['Text', 'Caption', 'List', 'Divider'],
    );
    assert.equal(result.stateDeclarations.$name, null);
    assert.equal(result.stateDeclarations.$agree, null);
  });

  it('accepts reactive declarations, Col roots and functions', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Card');
    const program = `$greeting = "Hello"
root = Col([Title("Greeting"), Input($greeting, "Greeting"), Button("Ask", @ToAssistant("Use " + $greeting)), Text(@Percent(1, 2) + "%")], 8)`;
    const result = parser.parse(program);
    assert.ok(result.root);
    assert.equal(result.root.typeName, 'Col');
    assert.deepEqual(result.meta.errors, []);
    assert.equal(result.stateDeclarations.$greeting, 'Hello');
  });

  it('matches one-shot parse with streaming parser and tolerates partial chunks', () => {
    const schema = getTheiaOpenUiLibrarySchema();
    const oneShot = createParser(schema, 'Card').parse(GOLDEN_PROGRAM);
    const streaming = createStreamingParser(schema, 'Card');
    let result = streaming.getResult();
    for (let index = 0; index < GOLDEN_PROGRAM.length; index += 11) {
      result = streaming.push(GOLDEN_PROGRAM.slice(index, index + 11), false);
      assert.doesNotThrow(() => result.meta);
    }
    result = streaming.push('', true);
    assert.deepEqual(result.root, oneShot.root);

    const partial = createStreamingParser(schema, 'Card');
    const incomplete = partial.push('root = Card([', false);
    assert.equal(incomplete.meta.incomplete, true);
    assert.ok(incomplete.root);
  });

  it('parses HtmlView with raw HTML and an optional preview title', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Card');
    const result = parser.parse('root = Card([HtmlView("<p>Hello</p>", "Greeting")])');
    assert.deepEqual(result.meta.errors, []);
    const children = result.root?.props.children as Array<{ typeName: string; props: Record<string, unknown> }>;
    assert.equal(children[0]?.typeName, 'HtmlView');
    assert.equal(children[0]?.props.html, '<p>Hello</p>');
    assert.equal(children[0]?.props.title, 'Greeting');
  });

  it('reports malformed programs, unknown components and missing required props without throwing', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Card');
    const unknown = parser.parse('root = Card([MissingComponent("x")])');
    assert.ok(unknown.meta.errors.some((error) => error.code === 'unknown-component'));
    const missing = parser.parse('root = Card([Title()])');
    assert.ok(missing.meta.errors.some((error) => error.code === 'missing-required'));
    assert.doesNotThrow(() => parser.parse('root = Magic("x")'));
    assert.doesNotThrow(() => parser.parse('root = Card([???'));
  });
});

describe('Theia OpenUI prompt', () => {
  it('generates a bounded memoized prompt with components and openui-lang', () => {
    const prompt = getTheiaOpenUiPrompt();
    assert.equal(prompt, getTheiaOpenUiPrompt());
    assert.equal(THEIA_OPENUI_PROMPT_VERSION, 'flaxia-openui-1');
    assert.ok(prompt.includes('openui-lang'), 'prompt must mention the openui-lang fence');
    for (const name of THEIA_OPENUI_COMPONENTS) {
      assert.ok(prompt.includes(name), `prompt must list component ${name}`);
    }
    for (const name of THEIA_OPENUI_FUNCTIONS) {
      assert.ok(prompt.includes(name), `prompt must list function ${name}`);
    }
    assert.ok(prompt.includes('CopyToClipboard'));
    assert.ok(prompt.includes('http://') || prompt.includes('https://'));
    assert.ok(
      prompt.length <= THEIA_OPENUI_PROMPT_MAX_CHARS,
      `prompt length ${prompt.length} exceeds ${THEIA_OPENUI_PROMPT_MAX_CHARS}`,
    );
  });
});

describe('OpenUI segment detection', () => {
  it('returns no segments for empty text and preserves plain text', () => {
    assert.deepEqual(splitOpenUiSegments(''), []);
    assert.deepEqual(splitOpenUiSegments('Just a normal answer.'), [{ kind: 'text', text: 'Just a normal answer.' }]);
    assert.equal(hasOpenUiProgram('Just text'), false);
  });

  it('splits fenced openui-lang blocks with surrounding text', () => {
    const input = 'Before\n```openui-lang\nroot = Card([])\n```\nAfter';
    assert.deepEqual(splitOpenUiSegments(input), [
      { kind: 'text', text: 'Before\n' },
      { kind: 'openui', source: 'root = Card([])', closed: true, fenced: true },
      { kind: 'text', text: 'After' },
    ]);
    assert.equal(hasOpenUiProgram(input), true);
  });

  it('supports case-insensitive tags, tilde fences and multiple fences', () => {
    const input = 'A\n~~~OPENUI-LANG\nroot = Card([])\n~~~\nB\n````openui-lang\nroot = Col([])\n````\nC';
    assert.deepEqual(splitOpenUiSegments(input), [
      { kind: 'text', text: 'A\n' },
      { kind: 'openui', source: 'root = Card([])', closed: true, fenced: true },
      { kind: 'text', text: 'B\n' },
      { kind: 'openui', source: 'root = Col([])', closed: true, fenced: true },
      { kind: 'text', text: 'C' },
    ]);
  });

  it('returns an unclosed openui segment while streaming', () => {
    assert.deepEqual(splitOpenUiSegments('Here:\n```openui-lang\nroot = Card([', { streaming: true }), [
      { kind: 'text', text: 'Here:\n' },
      { kind: 'openui', source: 'root = Card([', closed: false, fenced: true },
    ]);
    assert.deepEqual(splitOpenUiSegments('```openui-lang'), [
      { kind: 'openui', source: '', closed: false, fenced: true },
    ]);
  });

  it('detects a bare whole-response program but not prose or other fenced code', () => {
    const bare = 'root = Card([title])\ntitle = Title("Hi")';
    assert.deepEqual(splitOpenUiSegments(bare), [{ kind: 'openui', source: bare, closed: true, fenced: false }]);
    assert.equal(hasOpenUiProgram(bare), true);
    assert.deepEqual(splitOpenUiSegments('root = 2 is a math fact'), [
      { kind: 'text', text: 'root = 2 is a math fact' },
    ]);
    const markdown = 'Here is code:\n```js\nroot = foo()\n```';
    assert.deepEqual(splitOpenUiSegments(markdown), [{ kind: 'text', text: markdown }]);
    assert.equal(hasOpenUiProgram(markdown), false);
    assert.deepEqual(splitOpenUiSegments('Prose first\nroot = Card([])'), [
      { kind: 'text', text: 'Prose first\nroot = Card([])' },
    ]);
  });

  it('gates rendering: fenced hidden until closed, bare only on completion, unclosed fallback', () => {
    const unclosed = { kind: 'openui' as const, source: 'root = Card([', closed: false, fenced: true };
    assert.equal(openUiRenderDecision(unclosed, true), 'hidden');
    assert.equal(openUiRenderDecision(unclosed, false), 'fallback');
    assert.equal(shouldRenderOpenUiSegment(unclosed, true), false);
    assert.equal(shouldRenderOpenUiSegment(unclosed, false), false);

    const closed = { kind: 'openui' as const, source: 'root = Card([])', closed: true, fenced: true };
    assert.equal(openUiRenderDecision(closed, true), 'widget');
    assert.equal(openUiRenderDecision(closed, false), 'widget');
    assert.equal(shouldRenderOpenUiSegment(closed, true), true);

    const bare = { kind: 'openui' as const, source: 'root = Card([])', closed: true, fenced: false };
    assert.equal(openUiRenderDecision(bare, true), 'hidden');
    assert.equal(openUiRenderDecision(bare, false), 'widget');
    assert.equal(shouldRenderOpenUiSegment(bare, true), false);
    assert.equal(shouldRenderOpenUiSegment(bare, false), true);
  });
});

describe('Theia UI plugin and Interactive preset', () => {
  it('validates the UI plugin manifest against library names', () => {
    assert.deepEqual(validatePluginManifest(THEIA_UI_PLUGIN), []);
    assert.equal(THEIA_UI_PLUGIN.status, 'active');
    assert.deepEqual(THEIA_UI_PLUGIN.tools, []);
    assert.deepEqual(THEIA_UI_PLUGIN.uiComponents, [...THEIA_OPENUI_COMPONENTS]);
    assert.deepEqual(THEIA_UI_PLUGIN.uiFunctions, [...THEIA_OPENUI_FUNCTIONS]);
    assert.deepEqual(THEIA_UI_PLUGIN.uiActions, [...THEIA_OPENUI_ACTIONS]);
    assert.equal(createBuiltinPluginRegistry().get('ui'), THEIA_UI_PLUGIN);
  });

  it('keeps the interactive preset ui flag and defaults custom presets to ui: true', () => {
    const interactive = THEIA_BUILTIN_AGENT_PRESETS.find((preset) => preset.id === 'interactive');
    assert.ok(interactive);
    assert.equal(interactive.ui, true);
    assert.equal(THEIA_BUILTIN_AGENT_PRESETS.find((preset) => preset.id === 'standard')?.ui, true);
    assert.deepEqual(interactive.tools, ['run_command', 'spawn_subagent']);
    assert.equal(validateTheiaAgentPreset(interactive).length, 0);
    const normalized = normalizeTheiaAgentPreset({
      id: 'custom-ui',
      name: 'Custom UI',
      description: 'Has UI',
      tools: [],
      maxSteps: 2,
      ui: true,
    });
    assert.equal(normalized?.ui, true);
    const plain = normalizeTheiaAgentPreset({ id: 'custom-plain', name: 'Plain' });
    assert.equal(plain?.ui, true);
    const disabled = normalizeTheiaAgentPreset({ id: 'custom-no-ui', name: 'No UI', ui: false });
    assert.equal(disabled?.ui, false);
    assert.match(validateTheiaAgentPreset({ id: 'custom-bad', name: 'Bad', ui: 'yes' }).join(';'), /ui flag/);
  });
});

describe('Theia agent uiPrompt delivery', () => {
  const credential: TheiaProviderCredential = { provider: 'openrouter', apiKey: 'sk-test', defaultModel: 'model-a' };

  it('appends a bounded uiPrompt to the system message', async () => {
    const sessionLog = new SessionLog({ now: () => 1 });
    const tools = new TheiaToolRuntime({ events: sessionLog, sessionId: 'theia-agent', tools: [] });
    const requests: TheiaModelRequest[] = [];
    async function* stream(request: TheiaModelRequest): AsyncGenerator<TheiaModelStreamEvent> {
      requests.push(request);
      yield { type: 'done', content: 'ok', toolCalls: [] };
    }
    const agent = new TheiaAgent({
      tools,
      stream,
      sessionLog,
      sessionId: 'theia-agent',
      maxSteps: 1,
      now: () => 1,
      loadMemories: async () => [],
    });
    await agent.runTurn({
      userText: 'Hello',
      credential,
      systemPrompt: 'Base persona',
      uiPrompt: '  UI RULES  ',
    });
    assert.equal(requests[0]?.messages[0].content, 'Base persona\n\nUI RULES');

    await agent.runTurn({
      userText: 'Again',
      credential,
      systemPrompt: 'Base persona',
      uiPrompt: 'x'.repeat(25000),
    });
    assert.equal(requests[1]?.messages[0].content, `Base persona\n\n${'x'.repeat(20000)}`);
  });

  it('keeps lang-core out of the main agent and plugins bundles', () => {
    const agentSource = readFileSync(`${ROOT}/src/lib/theia/agent.ts`, 'utf8');
    assert.doesNotMatch(agentSource, /from\s+['"][^'"]*(?:openui|@openuidev\/lang-core)/);
    const pluginsSource = readFileSync(`${ROOT}/src/lib/theia/plugins.ts`, 'utf8');
    assert.doesNotMatch(pluginsSource, /@openuidev\/lang-core/);
    const manifestSource = readFileSync(`${ROOT}/src/lib/theia/openui/manifest.ts`, 'utf8');
    assert.doesNotMatch(manifestSource, /@openuidev|from\s+['"]zod/);
    const chatSource = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaAgentChat.svelte`, 'utf8');
    assert.doesNotMatch(chatSource, /from\s+['"][^'"]*openui\/prompt/);
    assert.match(chatSource, /import\(['"][^'"]*openui\/prompt\.ts['"]\)/);
  });
});
