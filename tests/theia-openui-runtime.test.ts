// Theia OpenUI generative UI Phase 2: pure runtime session (parse/evaluate,
// streaming partial trees, state store and reactive fields, safe actions,
// subscriptions/dispose) plus renderer wiring guardrails.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createOpenUiSession, type OpenUiSession, readOpenUiField } from '../src/lib/theia/openui/runtime.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

interface ElementSummary {
  typeName: string;
  props: Record<string, unknown>;
}

function collectNodes(value: unknown, out: ElementSummary[] = [], depth = 0): ElementSummary[] {
  if (depth > 24 || value == null) return out;
  if (Array.isArray(value)) {
    for (const item of value) collectNodes(item, out, depth + 1);
    return out;
  }
  if (typeof value !== 'object') return out;
  const record = value as Record<string, unknown>;
  if (
    record.type === 'element' &&
    typeof record.typeName === 'string' &&
    record.props &&
    typeof record.props === 'object' &&
    !Array.isArray(record.props)
  ) {
    const props = record.props as Record<string, unknown>;
    out.push({ typeName: record.typeName, props });
    for (const prop of Object.values(props)) collectNodes(prop, out, depth + 1);
  }
  return out;
}

function nodesOf(session: OpenUiSession): ElementSummary[] {
  return collectNodes(session.getView().tree);
}

function buttonByLabel(session: OpenUiSession, label: string): ElementSummary {
  const buttons = nodesOf(session).filter((node) => node.typeName === 'Button' && node.props.label === label);
  assert.equal(buttons.length, 1, `expected one Button labelled ${label}`);
  return buttons[0] as ElementSummary;
}

function textContentOf(session: OpenUiSession): unknown {
  const text = nodesOf(session).find((node) => node.typeName === 'Text');
  assert.ok(text, 'expected a Text node');
  return text.props.content;
}

const GOLDEN_PROGRAM = `$name = "Flaxia"
$agree = true
root = Card([header, body, table, footer, actions], "Build summary")
header = Row([Title("Build 42", 2), Badge("Ready", "success")], 8, "center")
body = Col([Text("Hello " + $name), Caption("Updated today"), List(["Tests", "Docs"], true), Divider(), HtmlView("<p>Hello</p>", "Preview")], 10, "start")
table = Table(["Name", "Status"], [["Tests", "Green"], ["Docs", "Updated"]])
footer = Row([Input($name, "Name", "Your name"), TextArea($notes, "Notes", "Write...", 3), Checkbox($agree, "I agree"), Select($choice, ["One", "Two"], "Pick")], 8, "start", true)
actions = Row([Button("Copy", @CopyToClipboard("done"), "solid"), Button("Ask", @ToAssistant("Hi " + $name), "ghost"), Button("Reset", @Reset($name), "outline"), Button("Set", @Set($name, "Ada"), "solid"), Button("Open", @OpenUrl("https://flaxia.app/"), "solid"), Link("Help", "https://flaxia.app/")], 8)`;

const ACTION_PROGRAM = `$name = "Flaxia"
root = Card([Text("Hi " + $name), Button("Set", @Set($name, "Ada")), Button("Reset", @Reset($name)), Button("Ask", @ToAssistant("Use " + $name)), Button("Open", @OpenUrl("https://flaxia.app/")), Button("Bad", @OpenUrl("javascript:alert(1)")), Button("Copy", @CopyToClipboard("Build 42")), Button("Hide", @Set($name, "Ada"), "solid", true)])`;

describe('OpenUI session runtime', () => {
  it('parses and evaluates the 17-component subset with declarations and reactive fields', () => {
    const session = createOpenUiSession();
    try {
      const view = session.update(GOLDEN_PROGRAM, false);
      assert.equal(view.streaming, false);
      assert.equal(view.incomplete, false);
      assert.deepEqual(view.errors, []);
      assert.ok(view.tree);
      assert.equal(view.tree.typeName, 'Card');
      assert.equal(view.tree.props.title, 'Build summary');

      const nodes = collectNodes(view.tree);
      const names = new Set(nodes.map((node) => node.typeName));
      for (const name of [
        'Card',
        'Col',
        'Row',
        'Title',
        'Text',
        'Caption',
        'Badge',
        'List',
        'Table',
        'Button',
        'Input',
        'TextArea',
        'Checkbox',
        'Select',
        'Divider',
        'Link',
        'HtmlView',
      ]) {
        assert.ok(names.has(name), `missing ${name}`);
      }
      assert.equal(nodes.find((node) => node.typeName === 'Text')?.props.content, 'Hello Flaxia');
      assert.equal(nodes.find((node) => node.typeName === 'Badge')?.props.text, 'Ready');
      assert.equal(nodes.find((node) => node.typeName === 'Badge')?.props.tone, 'success');
      assert.deepEqual(nodes.find((node) => node.typeName === 'List')?.props.items, ['Tests', 'Docs']);
      const table = nodes.find((node) => node.typeName === 'Table');
      assert.deepEqual(table?.props.columns, ['Name', 'Status']);
      assert.deepEqual(table?.props.rows, [
        ['Tests', 'Green'],
        ['Docs', 'Updated'],
      ]);
      assert.equal(nodes.find((node) => node.typeName === 'Link')?.props.href, 'https://flaxia.app/');
      const htmlView = nodes.find((node) => node.typeName === 'HtmlView');
      assert.equal(htmlView?.props.html, '<p>Hello</p>');
      assert.equal(htmlView?.props.title, 'Preview');

      const input = nodes.find((node) => node.typeName === 'Input');
      assert.ok(input);
      const field = session.readField(input.props.value);
      assert.ok(field);
      assert.equal(field.name, '$name');
      assert.equal(field.value, 'Flaxia');
      assert.equal(readOpenUiField(session, input.props.value)?.name, '$name');

      field.set('Ada');
      assert.equal(textContentOf(session), 'Hello Ada');
      const updatedInput = nodesOf(session).find((node) => node.typeName === 'Input');
      assert.ok(updatedInput);
      assert.equal(session.readField(updatedInput.props.value)?.value, 'Ada');
      const askAction = buttonByLabel(session, 'Ask').props.action as {
        steps?: Array<Record<string, unknown>>;
      };
      assert.equal(askAction.steps?.[0]?.message, 'Hi Ada');

      const checkbox = nodesOf(session).find((node) => node.typeName === 'Checkbox');
      assert.ok(checkbox);
      const checkboxField = session.readField(checkbox.props.value);
      assert.ok(checkboxField);
      assert.equal(checkboxField.value, true);
      checkboxField.set(false);
      const updatedCheckbox = nodesOf(session).find((node) => node.typeName === 'Checkbox');
      assert.ok(updatedCheckbox);
      assert.equal(session.readField(updatedCheckbox.props.value)?.value, false);

      const primitive = session.readField('plain');
      assert.ok(primitive);
      assert.equal(primitive.name, null);
      assert.equal(primitive.value, 'plain');
      assert.doesNotThrow(() => primitive.set('next'));

      let captured: unknown = null;
      const stateLike = session.readField({
        name: '$like',
        value: 2,
        setValue: (value: unknown) => {
          captured = value;
        },
      });
      assert.ok(stateLike);
      assert.equal(stateLike.name, '$like');
      assert.equal(stateLike.value, 2);
      stateLike.set(9);
      assert.equal(captured, 9);
    } finally {
      session.dispose();
    }
  });

  it('supports partial streaming roots and bounds malformed errors without throwing', () => {
    const session = createOpenUiSession();
    try {
      const partial = session.update('root = Card([Title("Hel', true);
      assert.equal(partial.streaming, true);
      assert.equal(partial.incomplete, true);
      assert.ok(partial.tree);
      assert.equal(partial.tree.typeName, 'Card');

      const complete = session.update('root = Card([Title("Hello"), Text("World")])', false);
      assert.equal(complete.streaming, false);
      assert.equal(complete.incomplete, false);
      assert.deepEqual(complete.errors, []);
      assert.equal(collectNodes(complete.tree).find((node) => node.typeName === 'Title')?.props.text, 'Hello');
      assert.equal(collectNodes(complete.tree).find((node) => node.typeName === 'Text')?.props.content, 'World');

      const malformed = session.update('root = Card([???', false);
      assert.ok(Array.isArray(malformed.errors));
      assert.doesNotThrow(() => session.update('root = Magic("x")', false));
      const many = Array.from({ length: 30 }, (_, index) => `Unknown${index}()`).join(',');
      const badView = session.update(`root = Card([${many}])`, false);
      assert.ok(badView.errors.length > 0);
      assert.ok(badView.errors.length <= 12);
      assert.ok(badView.errors.every((error) => typeof error.message === 'string' && error.message.length <= 401));

      session.update('', true);
      const empty = session.getView();
      assert.equal(empty.tree, null);
      assert.equal(empty.incomplete, true);
      assert.equal(empty.errors.length, 0);
    } finally {
      session.dispose();
    }
  });

  it('runs @Set/@Reset/@ToAssistant/@OpenUrl/@CopyToClipboard with safe URL handling', () => {
    const session = createOpenUiSession();
    try {
      const view = session.update(ACTION_PROGRAM, false);
      assert.deepEqual(view.errors, []);
      assert.equal(textContentOf(session), 'Hi Flaxia');

      const setAction = buttonByLabel(session, 'Set').props.action as {
        steps?: Array<Record<string, unknown>>;
      };
      assert.ok(Array.isArray(setAction.steps));
      assert.equal(setAction.steps?.[0]?.type, 'set');
      assert.equal(setAction.steps?.[0]?.target, '$name');
      assert.deepEqual(session.runAction(setAction), []);
      assert.equal(textContentOf(session), 'Hi Ada');

      const askAction = buttonByLabel(session, 'Ask').props.action;
      assert.deepEqual(session.runAction(askAction), [{ type: 'continue_conversation', message: 'Use Ada' }]);

      assert.deepEqual(session.runAction(buttonByLabel(session, 'Open').props.action), [
        { type: 'open_url', url: 'https://flaxia.app/' },
      ]);
      assert.deepEqual(session.runAction(buttonByLabel(session, 'Bad').props.action), []);
      assert.deepEqual(session.runAction(buttonByLabel(session, 'Copy').props.action), [
        { type: 'copy_to_clipboard', text: 'Build 42' },
      ]);
      assert.equal(buttonByLabel(session, 'Hide').props.disabled, true);

      assert.deepEqual(session.runAction(buttonByLabel(session, 'Reset').props.action), []);
      assert.equal(textContentOf(session), 'Hi Flaxia');

      assert.deepEqual(session.runAction({ type: 'set', target: '$name', value: 'Zed' }), []);
      assert.equal(textContentOf(session), 'Hi Zed');
      assert.deepEqual(session.runAction({ type: 'reset', targets: ['$name'] }), []);
      assert.equal(textContentOf(session), 'Hi Flaxia');

      session.setState('$name', 'Bob');
      assert.equal(textContentOf(session), 'Hi Bob');
      session.setState('name', 'Sue');
      assert.equal(textContentOf(session), 'Hi Sue');

      assert.deepEqual(session.runAction({ type: 'open_url', url: 'http://example.com/x' }), [
        { type: 'open_url', url: 'http://example.com/x' },
      ]);
      assert.deepEqual(session.runAction({ type: 'open_url', url: 'javascript:alert(1)' }), []);
      assert.deepEqual(session.runAction({ type: 'open_url', url: 'data:text/html,<b>x</b>' }), []);
      assert.deepEqual(session.runAction({ type: 'continue_conversation', message: 'Hello' }), [
        { type: 'continue_conversation', message: 'Hello' },
      ]);
      assert.deepEqual(session.runAction({ type: 'continue_conversation', context: 'Legacy ask' }), [
        { type: 'continue_conversation', message: 'Legacy ask' },
      ]);
      assert.deepEqual(session.runAction({ type: 'custom_action', name: 'Unknown', params: {} }), []);
      const longCopy = session.runAction({
        type: 'custom_action',
        name: 'CopyToClipboard',
        params: { text: 'x'.repeat(12000) },
      });
      assert.deepEqual(longCopy, [{ type: 'copy_to_clipboard', text: 'x'.repeat(10000) }]);
      assert.deepEqual(session.runAction({ type: 'CopyToClipboard', params: { text: 123 } }), [
        { type: 'copy_to_clipboard', text: '123' },
      ]);
      assert.deepEqual(session.runAction(null), []);
      assert.deepEqual(session.runAction({ type: 'unknown' }), []);
      assert.deepEqual(session.runAction([]), []);
    } finally {
      session.dispose();
    }
  });

  it('notifies subscribers on state changes and disposes safely', () => {
    const session = createOpenUiSession();
    let calls = 0;
    const unsubscribe = session.subscribe(() => {
      calls += 1;
    });
    session.update(
      '$count = 1\nroot = Card([Text("Count: " + $count), Button("Inc", @Set($count, $count + 1))])',
      false,
    );
    assert.ok(calls >= 1);
    const afterUpdate = calls;
    session.setState('$count', 5);
    assert.ok(calls > afterUpdate);
    const beforeAction = calls;
    session.runAction(buttonByLabel(session, 'Inc').props.action);
    assert.ok(calls > beforeAction);
    assert.equal(textContentOf(session), 'Count: 6');

    const beforeUnsubscribe = calls;
    unsubscribe();
    session.setState('$count', 10);
    assert.equal(calls, beforeUnsubscribe);

    assert.doesNotThrow(() => session.dispose());
    assert.doesNotThrow(() => session.dispose());
    assert.deepEqual(session.runAction({ type: 'open_url', url: 'https://flaxia.app/' }), []);
    assert.doesNotThrow(() => session.setState('$count', 1));
    assert.doesNotThrow(() => session.update('root = Card([])', false));
    const unsubAfterDispose = session.subscribe(() => {});
    assert.doesNotThrow(() => unsubAfterDispose());
  });
});

describe('OpenUI renderer wiring', () => {
  it('lazy-loads the lang-core runtime and avoids unsafe HTML/URL primitives', () => {
    const message = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaOpenUiMessage.svelte`, 'utf8');
    assert.match(message, /import\(['"][^'"]*theia\/openui\/runtime\.ts['"]\)/);
    assert.match(message, /TheiaHtmlPreview/);
    assert.doesNotMatch(message, /@openuidev\/lang-core/);
    assert.doesNotMatch(message, /\{@html\b/);
    assert.doesNotMatch(message, /innerHTML/);
    assert.doesNotMatch(message, /allow-same-origin/);
    assert.match(message, /rel="noopener noreferrer"/);

    const content = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaMessageContent.svelte`, 'utf8');
    assert.match(content, /splitOpenUiSegments/);
    assert.match(content, /TheiaOpenUiMessage/);

    const transcript = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaChatTranscript.svelte`, 'utf8');
    assert.match(transcript, /TheiaMessageContent/);
    assert.match(transcript, /onUiAssistant/);

    const chat = readFileSync(`${ROOT}/src/lib/svelte/theia/TheiaAgentChat.svelte`, 'utf8');
    assert.match(chat, /onUiAssistant=\{handleUiAssistant\}/);

    const vite = readFileSync(`${ROOT}/vite.config.ts`, 'utf8');
    assert.match(vite, /@openuidev\/lang-core/);
    assert.match(vite, /return 'openui'/);
  });
});
