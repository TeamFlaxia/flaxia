// Theia OpenUI generative UI: exact upstream Intelligent UI parity (52
// components / 59 functions / root Col / CopyToClipboard action), upstream
// prompt generation + examples, fenced/bare detection, plugin/preset wiring,
// agent uiPrompt delivery, safe action helpers and lazy React island guards.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  additionalRules as upstreamAdditionalRules,
  componentGroups as upstreamComponentGroups,
  examples as upstreamExamples,
  library as upstreamLibrary,
  promptOptions as upstreamPromptOptions,
} from '@openuidev/intelligent-ui-library';
import { createParser, createStreamingParser } from '@openuidev/lang-core';
import { TheiaAgent } from '../src/lib/theia/agent.ts';
import { SessionLog } from '../src/lib/theia/events.ts';
import { canPreviewTheiaHtml, getTheiaSandboxOrigin } from '../src/lib/theia/html-preview.ts';
import type { TheiaModelRequest, TheiaModelStreamEvent } from '../src/lib/theia/model-client.ts';
import { buildContinueConversationMessage, safeClipboardText, safeHttpUrl } from '../src/lib/theia/openui/actions.ts';
import {
  hasOpenUiProgram,
  openUiRenderDecision,
  shouldRenderOpenUiSegment,
  splitOpenUiSegments,
} from '../src/lib/theia/openui/detect.ts';
import { coepNeedsFallback } from '../src/lib/theia/openui/html-view-safe.ts';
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

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        error.code === 'ERR_MODULE_NOT_FOUND' &&
        specifier.startsWith('.')
      ) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const YOUTUBE_PROGRAM =
  'root = Col([YouTube("https://www.youtube.com/watch?v=dQw4w9WgXcQ", "Video"), HtmlView("<p>Hello</p>", 160, "Greeting")])';
const COPY_PROGRAM = 'root = Col([Button("Copy", @CopyToClipboard("hello"))])';

function exampleProgram(example: string): string {
  return example.replace(/^Example[^\n]*\n\n/, '');
}

function exampleRootLine(example: string): string {
  return exampleProgram(example)
    .split('\n')
    .find((line) => line.startsWith('root = ')) as string;
}

describe('Theia OpenUI upstream library parity', () => {
  it('matches the upstream 52 components, 59 functions and Col root', () => {
    const library = getTheiaOpenUiLibrary();
    assert.equal(library, getTheiaOpenUiLibrary());
    assert.equal(upstreamLibrary.root, 'Col');
    assert.equal(library.root, THEIA_OPENUI_ROOT);
    assert.equal(library.root, 'Col');
    assert.equal(Object.keys(library.components).length, 52);
    assert.equal(Object.keys(library.functions ?? {}).length, 59);
    assert.equal(Object.keys(library.actions ?? {}).length, 1);
    assert.equal(THEIA_OPENUI_COMPONENTS.length, 52);
    assert.equal(THEIA_OPENUI_FUNCTIONS.length, 59);
    assert.deepEqual([...THEIA_OPENUI_COMPONENTS], Object.keys(upstreamLibrary.components));
    assert.deepEqual([...THEIA_OPENUI_FUNCTIONS], Object.keys(upstreamLibrary.functions ?? {}));
    assert.deepEqual([...THEIA_OPENUI_ACTIONS], ['CopyToClipboard']);
    assert.deepEqual(Object.keys(library.components), Object.keys(upstreamLibrary.components));
    assert.deepEqual(Object.keys(library.functions ?? {}), Object.keys(upstreamLibrary.functions ?? {}));
    assert.deepEqual(library.componentGroups, upstreamLibrary.componentGroups);
    assert.deepEqual(library.componentGroups, upstreamComponentGroups);
    assert.equal(library.componentGroups?.length, 6);
    assert.equal(THEIA_OPENUI_LIBRARY_ID, 'openui-intelligent-ui-0.0.8');
  });

  it('extends immutably with CopyToClipboard while keeping upstream defaults', () => {
    const library = getTheiaOpenUiLibrary();
    assert.notEqual(library, upstreamLibrary);
    assert.deepEqual(Object.keys(upstreamLibrary.actions ?? {}), []);
    assert.deepEqual(Object.keys(library.actions ?? {}), ['CopyToClipboard']);
    assert.ok(library.actions?.CopyToClipboard);
    assert.equal(typeof library.extend, 'function');
    assert.deepEqual(library.componentGroups, upstreamLibrary.componentGroups);
    const schema = getTheiaOpenUiLibrarySchema();
    assert.equal(getTheiaOpenUiLibrarySpec().root, 'Col');
    for (const name of THEIA_OPENUI_COMPONENTS) {
      assert.ok(schema.$defs?.[name], `missing schema $defs entry for ${name}`);
    }
    for (const name of THEIA_OPENUI_FUNCTIONS) {
      assert.ok(schema.functions?.[name], `missing schema function entry for ${name}`);
    }
    assert.ok(schema.actions?.CopyToClipboard, 'CopyToClipboard action schema missing');
    assert.deepEqual(Object.keys(schema.actions ?? {}), ['CopyToClipboard']);
  });

  it('preserves upstream YouTube schema/description but replaces the renderer safely', () => {
    const library = getTheiaOpenUiLibrary();
    const schema = getTheiaOpenUiLibrarySchema();
    const upstreamSchema = upstreamLibrary.toJSONSchema();
    assert.deepEqual(schema.$defs?.YouTube, upstreamSchema.$defs?.YouTube);
    assert.equal(library.components.YouTube?.description, upstreamLibrary.components.YouTube?.description);
    assert.notEqual(library.components.YouTube, upstreamLibrary.components.YouTube);
    const source = readFileSync(`${ROOT}/src/lib/theia/openui/library.ts`, 'utf8');
    assert.match(source, /sandbox:\s*'allow-scripts allow-popups'/);
    assert.doesNotMatch(source, /allow-same-origin/);
    const parser = createParser(schema, 'Col');
    const result = parser.parse(YOUTUBE_PROGRAM);
    assert.ok(result.root);
    assert.deepEqual(result.meta.errors, []);
    const children = result.root.props.children as Array<{ typeName: string; props: Record<string, unknown> }>;
    assert.deepEqual(
      children.map((child) => child.typeName),
      ['YouTube', 'HtmlView'],
    );
    assert.equal(children[0]?.props.video, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(children[1]?.props.html, '<p>Hello</p>');
  });

  it('parses the custom CopyToClipboard action without errors', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Col');
    const result = parser.parse(COPY_PROGRAM);
    assert.ok(result.root);
    assert.deepEqual(result.meta.errors, []);
    const children = result.root.props.children as Array<{ props: Record<string, unknown> }>;
    assert.match(JSON.stringify(children[0]?.props.action), /CopyToClipboard/);
  });

  it('parses every upstream promptOptions example with one-shot and streaming parsers', () => {
    const schema = getTheiaOpenUiLibrarySchema();
    assert.equal(upstreamPromptOptions.examples?.length, 3);
    for (const [index, example] of (upstreamPromptOptions.examples ?? []).entries()) {
      const program = exampleProgram(example);
      const oneShot = createParser(schema, 'Col').parse(program);
      assert.ok(oneShot.root, `example ${index + 1} should have a root`);
      assert.equal(oneShot.root.typeName, 'Col');
      assert.deepEqual(oneShot.meta.errors, [], `example ${index + 1} parse errors`);
      assert.deepEqual(oneShot.meta.unresolved, [], `example ${index + 1} unresolved`);
      assert.deepEqual(oneShot.meta.orphaned, [], `example ${index + 1} orphaned`);
      assert.equal(oneShot.meta.incomplete, false);

      const streaming = createStreamingParser(schema, 'Col');
      let result = streaming.getResult();
      for (let offset = 0; offset < program.length; offset += 17) {
        result = streaming.push(program.slice(offset, offset + 17), false);
        assert.doesNotThrow(() => result.meta);
      }
      result = streaming.push('', true);
      assert.deepEqual(result.root, oneShot.root, `example ${index + 1} streaming parity`);
    }
  });

  it('matches one-shot parse with streaming parser and tolerates partial chunks', () => {
    const schema = getTheiaOpenUiLibrarySchema();
    const oneShot = createParser(schema, 'Col').parse(COPY_PROGRAM);
    const streaming = createStreamingParser(schema, 'Col');
    for (let index = 0; index < COPY_PROGRAM.length; index += 5) {
      streaming.push(COPY_PROGRAM.slice(index, index + 5), false);
    }
    const final = streaming.push('', true);
    assert.deepEqual(final.root, oneShot.root);

    const partial = createStreamingParser(schema, 'Col');
    const incomplete = partial.push('root = Col([', false);
    assert.equal(incomplete.meta.incomplete, true);
    assert.ok(incomplete.root);
  });

  it('reports malformed programs, unknown components and missing required props without throwing', () => {
    const parser = createParser(getTheiaOpenUiLibrarySchema(), 'Col');
    const unknown = parser.parse('root = Col([MissingComponent("x")])');
    assert.ok(unknown.meta.errors.some((error) => error.code === 'unknown-component'));
    const unknownAction = parser.parse('root = Col([Button("x", @Nope("x"))])');
    assert.ok(unknownAction.meta.errors.some((error) => error.code === 'unknown-function'));
    assert.doesNotThrow(() => parser.parse('root = Magic("x")'));
    assert.doesNotThrow(() => parser.parse('root = Col([???'));
  });
});

describe('Theia OpenUI prompt', () => {
  it('generates the full upstream prompt with all components, functions, actions and examples', () => {
    const prompt = getTheiaOpenUiPrompt();
    assert.equal(prompt, getTheiaOpenUiPrompt());
    assert.equal(THEIA_OPENUI_PROMPT_VERSION, 'openui-intelligent-ui-0.0.8');
    assert.equal(THEIA_OPENUI_PROMPT_MAX_CHARS, 80000);
    assert.ok(prompt.includes('openui-lang'), 'prompt must mention the openui-lang fence');
    for (const name of THEIA_OPENUI_COMPONENTS) {
      assert.ok(prompt.includes(name), `prompt must list component ${name}`);
    }
    for (const name of THEIA_OPENUI_FUNCTIONS) {
      assert.ok(prompt.includes(`@${name}`), `prompt must list function @${name}`);
    }
    assert.ok(prompt.includes('CopyToClipboard'));
    assert.ok(prompt.includes('@CopyToClipboard'));
    assert.ok(prompt.includes('http://') || prompt.includes('https://'));
    for (const rule of upstreamPromptOptions.additionalRules ?? []) {
      assert.ok(prompt.includes(rule), `prompt must preserve upstream rule: ${rule.slice(0, 60)}`);
    }
    assert.deepEqual(upstreamAdditionalRules, upstreamPromptOptions.additionalRules);
    assert.deepEqual(upstreamExamples, upstreamPromptOptions.examples);
    for (const example of upstreamPromptOptions.examples ?? []) {
      assert.ok(prompt.includes(exampleRootLine(example)), 'prompt must include upstream example programs');
    }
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
    const input = 'Before\n```openui-lang\nroot = Col([])\n```\nAfter';
    assert.deepEqual(splitOpenUiSegments(input), [
      { kind: 'text', text: 'Before\n' },
      { kind: 'openui', source: 'root = Col([])', closed: true, fenced: true },
      { kind: 'text', text: 'After' },
    ]);
    assert.equal(hasOpenUiProgram(input), true);
  });

  it('supports case-insensitive tags, tilde fences and multiple fences', () => {
    const input = 'A\n~~~OPENUI-LANG\nroot = Col([])\n~~~\nB\n````openui-lang\nroot = Col([])\n````\nC';
    assert.deepEqual(splitOpenUiSegments(input), [
      { kind: 'text', text: 'A\n' },
      { kind: 'openui', source: 'root = Col([])', closed: true, fenced: true },
      { kind: 'text', text: 'B\n' },
      { kind: 'openui', source: 'root = Col([])', closed: true, fenced: true },
      { kind: 'text', text: 'C' },
    ]);
  });

  it('returns an unclosed openui segment while streaming', () => {
    assert.deepEqual(splitOpenUiSegments('Here:\n```openui-lang\nroot = Col([', { streaming: true }), [
      { kind: 'text', text: 'Here:\n' },
      { kind: 'openui', source: 'root = Col([', closed: false, fenced: true },
    ]);
    assert.deepEqual(splitOpenUiSegments('```openui-lang'), [
      { kind: 'openui', source: '', closed: false, fenced: true },
    ]);
  });

  it('detects a bare whole-response program but not prose or other fenced code', () => {
    const bare = 'root = Col([title])\ntitle = Title("Hi")';
    assert.deepEqual(splitOpenUiSegments(bare), [{ kind: 'openui', source: bare, closed: true, fenced: false }]);
    assert.equal(hasOpenUiProgram(bare), true);
    assert.deepEqual(splitOpenUiSegments('root = 2 is a math fact'), [
      { kind: 'text', text: 'root = 2 is a math fact' },
    ]);
    const markdown = 'Here is code:\n```js\nroot = foo()\n```';
    assert.deepEqual(splitOpenUiSegments(markdown), [{ kind: 'text', text: markdown }]);
    assert.equal(hasOpenUiProgram(markdown), false);
    assert.deepEqual(splitOpenUiSegments('Prose first\nroot = Col([])'), [
      { kind: 'text', text: 'Prose first\nroot = Col([])' },
    ]);
  });

  it('gates rendering: fenced hidden until closed, bare only on completion, unclosed fallback', () => {
    const unclosed = { kind: 'openui' as const, source: 'root = Col([', closed: false, fenced: true };
    assert.equal(openUiRenderDecision(unclosed, true), 'hidden');
    assert.equal(openUiRenderDecision(unclosed, false), 'fallback');
    assert.equal(shouldRenderOpenUiSegment(unclosed, true), false);
    assert.equal(shouldRenderOpenUiSegment(unclosed, false), false);

    const closed = { kind: 'openui' as const, source: 'root = Col([])', closed: true, fenced: true };
    assert.equal(openUiRenderDecision(closed, true), 'widget');
    assert.equal(openUiRenderDecision(closed, false), 'widget');
    assert.equal(shouldRenderOpenUiSegment(closed, true), true);

    const bare = { kind: 'openui' as const, source: 'root = Col([])', closed: true, fenced: false };
    assert.equal(openUiRenderDecision(bare, true), 'hidden');
    assert.equal(openUiRenderDecision(bare, false), 'widget');
    assert.equal(shouldRenderOpenUiSegment(bare, true), false);
    assert.equal(shouldRenderOpenUiSegment(bare, false), true);
  });
});

describe('Theia OpenUI safe action helpers', () => {
  it('allows only http/https URLs', () => {
    assert.equal(safeHttpUrl('https://flaxia.app/path?q=1'), 'https://flaxia.app/path?q=1');
    assert.equal(safeHttpUrl(' http://example.com '), 'http://example.com');
    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('data:text/html,<script>'), null);
    assert.equal(safeHttpUrl('/relative/path'), null);
    assert.equal(safeHttpUrl(42), null);
  });

  it('bounds clipboard text', () => {
    assert.equal(safeClipboardText('hello'), 'hello');
    assert.equal(safeClipboardText(''), null);
    assert.equal(safeClipboardText('x'.repeat(10001)), null);
    assert.equal(safeClipboardText({ text: 'hello' }), null);
  });

  it('formats continue_conversation with bounded, key-filtered form state', () => {
    const message = buildContinueConversationMessage({
      humanFriendlyMessage: 'Tailor my Lisbon trip',
      formState: {
        trip: {
          pace: { value: 'Packed', componentType: 'radio' },
          note: { value: 'Early starts', componentType: 'input' },
          token: { value: 'should-not-travel', componentType: 'input' },
        },
        $guests: 4,
        $tags: ['food', 'walk'],
      },
    });
    assert.match(message, /^Tailor my Lisbon trip\n\nContext and form values:\n/);
    assert.ok(message.includes('trip.pace: Packed'));
    assert.ok(message.includes('trip.note: Early starts'));
    assert.ok(message.includes('$guests: 4'));
    assert.ok(message.includes('$tags: food, walk'));
    assert.doesNotMatch(message, /should-not-travel|token/i);
    assert.equal(buildContinueConversationMessage({ humanFriendlyMessage: '' }), '');
    assert.match(
      buildContinueConversationMessage({ humanFriendlyMessage: '', formState: { count: 2 } }),
      /^Continue with the values above\./,
    );
    const bounded = buildContinueConversationMessage({ humanFriendlyMessage: 'x'.repeat(5000) });
    assert.equal(bounded.length, 4000);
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
    assert.equal(THEIA_UI_PLUGIN.uiComponents?.length, 52);
    assert.equal(THEIA_UI_PLUGIN.uiFunctions?.length, 59);
    assert.deepEqual(THEIA_UI_PLUGIN.uiActions, ['CopyToClipboard']);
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

describe('Theia OpenUI CSP and COEP hardening', () => {
  it('allows youtube-nocookie in the SvelteKit frame-src CSP', () => {
    const config = readFileSync(`${ROOT}/vite.config.ts`, 'utf8');
    const cspStart = config.indexOf('csp: {');
    assert.ok(cspStart !== -1, 'csp block must exist');
    const csp = config.slice(cspStart, config.indexOf('docsManifestPlugin()', cspStart));
    const frameSrc = csp.match(/['"]frame-src['"]\s*:\s*\[([\s\S]*?)\]/);
    assert.ok(frameSrc, "csp.directives must declare 'frame-src'");
    assert.match(frameSrc[1], /'https:\/\/www\.youtube\.com'/);
    assert.match(frameSrc[1], /'https:\/\/www\.youtube-nocookie\.com'/);
  });

  it('marks YouTube and HtmlView iframes credentialless with COEP fallbacks', () => {
    const librarySource = readFileSync(`${ROOT}/src/lib/theia/openui/library.ts`, 'utf8');
    assert.match(librarySource, /withCredentiallessIframe\(/);
    assert.match(librarySource, /shouldUseCoepFallback\(\)/);
    assert.match(librarySource, /target:\s*'_blank'/);
    assert.match(librarySource, /rel:\s*'noopener noreferrer'/);
    assert.match(librarySource, /https:\/\/www\.youtube\.com\/watch\?v=/);
    assert.match(librarySource, /safeHtmlView/);
    assert.match(librarySource, /withAction\.components\.HtmlView/);
    assert.match(librarySource, /components:\s*\{\s*override:\s*\[safeYouTube,\s*safeHtmlView\]\s*\}/);
    assert.doesNotMatch(librarySource, /allow-same-origin/);

    const htmlViewSource = readFileSync(`${ROOT}/src/lib/theia/openui/html-view-safe.ts`, 'utf8');
    assert.match(htmlViewSource, /getTheiaSandboxOrigin\(/);
    assert.match(htmlViewSource, /THEIA_HTML_PREVIEW_SHELL_PATH/);
    assert.match(htmlViewSource, /THEIA_HTML_PREVIEW_MESSAGE/);
    assert.match(htmlViewSource, /THEIA_HTML_PREVIEW_MEASURE_MESSAGE/);
    assert.match(htmlViewSource, /THEIA_HTML_PREVIEW_HEIGHT_MESSAGE/);
    assert.match(htmlViewSource, /src:\s*shellUrl/);
    assert.match(htmlViewSource, /allow:\s*'fullscreen'/);
    assert.match(htmlViewSource, /withCredentiallessIframe\(/);
    assert.match(htmlViewSource, /referrerPolicy:\s*'no-referrer'/);
    assert.match(htmlViewSource, /Preparing the interactive view…/);
    assert.match(htmlViewSource, /MAX_HEIGHT = 2400/);
    assert.doesNotMatch(
      htmlViewSource,
      /allow-same-origin|dangerouslySetInnerHTML|\binnerHTML\b|sandbox:\s*'allow-scripts|srcDoc|const\s+REPORTER|const\s+STAY|http-equiv="Content-Security-Policy"/,
    );
  });

  it('switches to the COEP fallback only for isolated browsers without credentialless', () => {
    assert.equal(coepNeedsFallback({ crossOriginIsolated: true, credentiallessSupported: false }), true);
    assert.equal(coepNeedsFallback({ crossOriginIsolated: true, credentiallessSupported: true }), false);
    assert.equal(coepNeedsFallback({ crossOriginIsolated: false, credentiallessSupported: false }), false);

    const htmlPreviewSource = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaHtmlPreview.svelte`, 'utf8');
    assert.match(htmlPreviewSource, /\{\.\.\.THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE\}/);
    assert.match(htmlPreviewSource, /THEIA_HTML_PREVIEW_SHELL_PATH/);
    assert.match(htmlPreviewSource, /THEIA_HTML_PREVIEW_MESSAGE/);
    assert.match(htmlPreviewSource, /THEIA_HTML_PREVIEW_HEIGHT_MESSAGE/);
    assert.match(htmlPreviewSource, /referrerpolicy="no-referrer"/);
    assert.match(htmlPreviewSource, /allow="fullscreen"/);
    assert.doesNotMatch(htmlPreviewSource, /allow-same-origin|createObjectURL|sandbox=/);

    const htmlPreviewHelper = readFileSync(`${ROOT}/src/lib/theia/html-preview.ts`, 'utf8');
    assert.match(htmlPreviewHelper, /credentialless:\s*'true'/);
    assert.match(htmlPreviewHelper, /THEIA_HTML_PREVIEW_MESSAGE = 'THEIA_HTML_PREVIEW'/);
    assert.match(htmlPreviewHelper, /THEIA_HTML_PREVIEW_SHELL_PATH = '\/html-preview'/);
    assert.match(htmlPreviewHelper, /THEIA_HTML_PREVIEW_SANDBOX = 'allow-scripts'/);
    assert.match(htmlPreviewHelper, /getTheiaSandboxOrigin/);
    assert.match(htmlPreviewHelper, /VITE_SANDBOX_ORIGIN/);
    assert.doesNotMatch(htmlPreviewHelper, /allow-same-origin/);
    assert.equal(getTheiaSandboxOrigin(), 'https://sandbox.flaxia.app');
    assert.equal(canPreviewTheiaHtml(' <p>x</p> '), true);
  });

  it('serves the trusted sandbox HTML preview shell with COEP/CORP headers', async () => {
    const { default: worker } = await import('../src/sandbox-worker.ts');
    const requested: string[] = [];
    const env = {
      ASSETS: {
        async fetch(request: Request) {
          const path = new URL(request.url).pathname;
          requested.push(path);
          const contentType = path.endsWith('.js') ? 'text/javascript' : 'text/html';
          return new Response(`asset:${path}`, { status: 200, headers: { 'Content-Type': contentType } });
        },
      },
    } as unknown as Parameters<typeof worker.fetch>[1];
    const execution = { waitUntil() {}, passThroughOnException() {} } as ExecutionContext;
    for (const [route, assetPath] of [
      ['/html-preview', '/html-preview.html'],
      ['/html-preview.html', '/html-preview.html'],
      ['/html-preview.js', '/html-preview.js'],
    ] as const) {
      requested.length = 0;
      const response = await worker.fetch(new Request(`https://sandbox.flaxia.app${route}`), env, execution);
      assert.equal(response.status, 200);
      assert.deepEqual(requested, [assetPath]);
      const csp = response.headers.get('Content-Security-Policy') ?? '';
      assert.match(csp, /default-src 'none'/);
      assert.match(csp, /script-src 'self' 'unsafe-inline' 'unsafe-eval'/);
      for (const cdn of [
        'https://cdn.jsdelivr.net',
        'https://unpkg.com',
        'https://cdnjs.cloudflare.com',
        'https://esm.sh',
      ]) {
        assert.ok(csp.includes(cdn), `shell CSP must allow ${cdn}`);
      }
      assert.match(csp, /style-src 'self' 'unsafe-inline'/);
      assert.match(csp, /font-src .*https:\/\/fonts\.gstatic\.com data:/);
      assert.match(csp, /frame-src 'self' blob: data:/);
      assert.match(
        csp,
        /frame-ancestors https:\/\/flaxia\.app https:\/\/\*\.pages\.dev http:\/\/localhost:5173 http:\/\/localhost:8787 http:\/\/localhost:8788/,
      );
      assert.doesNotMatch(csp, /allow-same-origin/);
      assert.equal(response.headers.get('Cross-Origin-Embedder-Policy'), 'credentialless');
      assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin');
      assert.match(response.headers.get('Cache-Control') ?? '', /no-store/);
      assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff');
      assert.equal(response.headers.get('Referrer-Policy'), 'no-referrer');
    }
  });

  it('keeps the sandbox HTML preview shell assets sandboxed with upstream CSP', () => {
    const shellHtml = readFileSync(`${ROOT}/sandbox/html-preview.html`, 'utf8');
    const shellJs = readFileSync(`${ROOT}/sandbox/html-preview.js`, 'utf8');
    assert.match(shellHtml, /<script type="module" src="\/html-preview\.js"><\/script>/);
    assert.match(shellHtml, /id="content"/);
    assert.match(shellJs, /THEIA_HTML_PREVIEW/);
    assert.match(shellJs, /event\.source !== window\.parent/);
    assert.match(shellJs, /setAttribute\('sandbox', 'allow-scripts'\)/);
    assert.doesNotMatch(shellHtml + shellJs, /allow-same-origin/);
    assert.match(shellJs, /http-equiv="Content-Security-Policy"/);
    assert.match(shellJs, /default-src 'none'/);
    assert.match(shellJs, /script-src 'unsafe-inline'/);
    assert.match(shellJs, /https:\/\/cdn\.jsdelivr\.net/);
    assert.match(shellJs, /openui-intelligent-html-view-height/);
    assert.match(shellJs, /REPORTER/);
    assert.match(shellJs, /STAY/);
    assert.match(shellJs, /REFRESH/);
    assert.match(shellJs, /documentFor/);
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

    const fullPrompt = getTheiaOpenUiPrompt();
    await agent.runTurn({
      userText: 'Full',
      credential,
      systemPrompt: 'Base persona',
      uiPrompt: fullPrompt,
    });
    assert.equal(requests[1]?.messages[0].content, `Base persona\n\n${fullPrompt}`);

    await agent.runTurn({
      userText: 'Again',
      credential,
      systemPrompt: 'Base persona',
      uiPrompt: 'x'.repeat(90000),
    });
    assert.equal(requests[2]?.messages[0].content, `Base persona\n\n${'x'.repeat(80000)}`);
  });

  it('keeps upstream OpenUI/React out of main agent, plugins, manifest and SSR paths', () => {
    const agentSource = readFileSync(`${ROOT}/src/lib/theia/agent.ts`, 'utf8');
    assert.doesNotMatch(agentSource, /from\s+['"][^'"]*(?:openui|@openuidev\/lang-core)/);
    const pluginsSource = readFileSync(`${ROOT}/src/lib/theia/plugins.ts`, 'utf8');
    assert.doesNotMatch(pluginsSource, /@openuidev\/lang-core/);
    const manifestSource = readFileSync(`${ROOT}/src/lib/theia/openui/manifest.ts`, 'utf8');
    assert.doesNotMatch(manifestSource, /@openuidev|from\s+['"]zod/);
    const chatSource = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaAgentChat.svelte`, 'utf8');
    assert.doesNotMatch(chatSource, /from\s+['"][^'"]*openui\/prompt/);
    assert.match(chatSource, /import\(['"][^'"]*openui\/prompt\.ts['"]\)/);

    const librarySource = readFileSync(`${ROOT}/src/lib/theia/openui/library.ts`, 'utf8');
    assert.match(librarySource, /from '@openuidev\/intelligent-ui-library'/);
    assert.match(librarySource, /from '@openuidev\/react-lang'/);
    assert.match(librarySource, /upstreamLibrary\.extend\(/);
    assert.match(librarySource, /defineAction/);
    assert.match(librarySource, /sandbox:\s*'allow-scripts allow-popups'/);
    assert.doesNotMatch(librarySource, /allow-same-origin/);

    const promptSource = readFileSync(`${ROOT}/src/lib/theia/openui/prompt.ts`, 'utf8');
    assert.match(promptSource, /generateSystemPrompt/);
    assert.match(promptSource, /from '@openuidev\/intelligent-ui-library'/);
    assert.match(promptSource, /upstreamPromptOptions/);

    const rendererSource = readFileSync(`${ROOT}/src/lib/theia/openui/react-renderer.ts`, 'utf8');
    assert.match(rendererSource, /from 'react'/);
    assert.match(rendererSource, /react-dom\/client/);
    assert.match(rendererSource, /from '@openuidev\/react-lang'/);
    assert.match(rendererSource, /ThemeProvider/);
    assert.match(rendererSource, /publishObservability:\s*false/);
    assert.match(rendererSource, /createRoot/);
    assert.match(rendererSource, /safeHttpUrl/);
    assert.match(rendererSource, /CopyToClipboard/);
    assert.doesNotMatch(rendererSource, /allow-same-origin|\beval\b|\binnerHTML\b|dangerouslySetInnerHTML/);

    const svelteSource = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaOpenUiMessage.svelte`, 'utf8');
    assert.match(svelteSource, /import\(['"]\.\.\/\.\.\/theia\/openui\/react-renderer\.ts['"]\)/);
    assert.doesNotMatch(svelteSource, /from\s+['"]react|from\s+['"][^'"]*react-renderer/);
    assert.doesNotMatch(svelteSource, /allow-same-origin|\{@html\}|innerHTML/);
  });
});
