// Theia agent presets: built-ins, validation/normalization, custom preset
// localStorage persistence and resolution fallback.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_THEIA_SYSTEM_PROMPT } from '../src/lib/theia/agent.ts';
import { THEIA_RUN_COMMAND_TOOL_NAME } from '../src/lib/theia/dev-tools.ts';
import {
  addTheiaCustomPreset,
  listTheiaPresets,
  loadTheiaCustomPresets,
  normalizeTheiaAgentPreset,
  removeTheiaCustomPreset,
  resolveTheiaAgentPreset,
  saveTheiaCustomPresets,
  THEIA_BUILTIN_AGENT_PRESETS,
  THEIA_PRESET_MAX_STEPS_LIMIT,
  THEIA_PRESETS_EVENT,
  THEIA_PRESETS_KEY_PREFIX,
  theiaPresetsKey,
  updateTheiaCustomPreset,
  validateTheiaAgentPreset,
} from '../src/lib/theia/presets.ts';
import { THEIA_SPAWN_SUBAGENT_TOOL_NAME } from '../src/lib/theia/subagent.ts';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

function installStorage(storage: Storage = new MemoryStorage() as unknown as Storage): Storage {
  (globalThis as { localStorage?: Storage }).localStorage = storage;
  return storage;
}

function installWindow(events: Event[]): void {
  (globalThis as { window?: { dispatchEvent: (event: Event) => boolean } }).window = {
    dispatchEvent: (event) => {
      events.push(event);
      return true;
    },
  };
}

function clearGlobals(): void {
  delete (globalThis as { localStorage?: Storage }).localStorage;
  delete (globalThis as { window?: unknown }).window;
}

function validInput() {
  return {
    name: 'Reviewer',
    description: 'Checks work carefully',
    systemPrompt: 'Be careful.',
    tools: [THEIA_RUN_COMMAND_TOOL_NAME],
    maxSteps: 4,
    model: 'model-a',
  };
}

describe('built-in agent presets', () => {
  it('offers standard, interactive, plan and chat presets with expected capabilities', () => {
    assert.deepEqual(
      THEIA_BUILTIN_AGENT_PRESETS.map((preset) => preset.id),
      ['standard', 'interactive', 'plan', 'chat'],
    );
    for (const preset of THEIA_BUILTIN_AGENT_PRESETS) {
      assert.equal(preset.builtin, true);
      assert.equal(preset.ui, true);
      assert.ok(preset.name.length > 0);
      assert.ok(preset.description.length > 0);
      assert.ok(preset.maxSteps >= 1);
      assert.equal(validateTheiaAgentPreset(preset).length, 0);
    }
    const standard = THEIA_BUILTIN_AGENT_PRESETS[0];
    assert.equal(standard.systemPrompt, DEFAULT_THEIA_SYSTEM_PROMPT);
    assert.deepEqual(standard.tools, [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME]);
    assert.equal(standard.maxSteps, 8);
    assert.equal(standard.ui, true);
    assert.match(DEFAULT_THEIA_SYSTEM_PROMPT, /openui-lang/);
    const interactive = THEIA_BUILTIN_AGENT_PRESETS.find((entry) => entry.id === 'interactive');
    assert.ok(interactive);
    assert.equal(interactive.ui, true);
    assert.equal(interactive.systemPrompt, DEFAULT_THEIA_SYSTEM_PROMPT);
    assert.deepEqual(interactive.tools, [THEIA_RUN_COMMAND_TOOL_NAME, THEIA_SPAWN_SUBAGENT_TOOL_NAME]);
    assert.equal(interactive.maxSteps, 8);
    for (const id of ['plan', 'chat']) {
      const preset = THEIA_BUILTIN_AGENT_PRESETS.find((entry) => entry.id === id);
      assert.ok(preset);
      assert.deepEqual(preset.tools, []);
      assert.equal(preset.maxSteps, 1);
    }
  });

  it('resolves unknown preset ids to standard', () => {
    assert.equal(resolveTheiaAgentPreset('chat').id, 'chat');
    assert.equal(resolveTheiaAgentPreset(null).id, 'standard');
    assert.equal(resolveTheiaAgentPreset('missing').id, 'standard');
  });
});

describe('preset validation and normalization', () => {
  it('rejects invalid shapes, ids, names, tools, steps and model', () => {
    assert.ok(validateTheiaAgentPreset(null).length > 0);
    assert.match(
      validateTheiaAgentPreset({ id: 'Bad Id', name: '', description: '', tools: [], maxSteps: 0 }).join(),
      /Invalid preset id/,
    );
    const errors = validateTheiaAgentPreset({
      id: 'custom-1',
      name: 'x'.repeat(80),
      description: 'd'.repeat(400),
      systemPrompt: 42,
      tools: ['run_command', 'run_command', 'Bad Tool'],
      maxSteps: THEIA_PRESET_MAX_STEPS_LIMIT + 1,
      model: '  ',
    });
    assert.ok(errors.some((error) => /name/.test(error)));
    assert.ok(errors.some((error) => /description/.test(error)));
    assert.ok(errors.some((error) => /system prompt/.test(error)));
    assert.ok(errors.some((error) => /Invalid tool name/.test(error)));
    assert.ok(errors.some((error) => /Duplicate tool/.test(error)));
    assert.ok(errors.some((error) => /maxSteps/.test(error)));
    assert.ok(errors.some((error) => /model/.test(error)));
  });

  it('normalizes stored presets and drops unusable entries', () => {
    assert.equal(normalizeTheiaAgentPreset(null), null);
    assert.equal(normalizeTheiaAgentPreset({ id: '', name: 'No id' }), null);
    assert.equal(normalizeTheiaAgentPreset({ id: 'custom-1', name: '   ' }), null);
    const normalized = normalizeTheiaAgentPreset({
      id: 'custom-1',
      name: '  Reviewer  ',
      description: '  Checks  ',
      systemPrompt: '  Be careful.  ',
      tools: ['run_command', 'run_command', 'Bad Tool', 5],
      maxSteps: 999,
      model: '  model-a  ',
      builtin: true,
    });
    assert.deepEqual(normalized, {
      id: 'custom-1',
      name: 'Reviewer',
      description: 'Checks',
      systemPrompt: 'Be careful.',
      tools: ['run_command'],
      maxSteps: THEIA_PRESET_MAX_STEPS_LIMIT,
      model: 'model-a',
      ui: true,
      builtin: true,
    });
    const defaults = normalizeTheiaAgentPreset({ id: 'custom-2', name: 'Defaults' });
    assert.deepEqual(defaults, {
      id: 'custom-2',
      name: 'Defaults',
      description: '',
      tools: [],
      maxSteps: 8,
      ui: true,
    });
    const uiDisabled = normalizeTheiaAgentPreset({ id: 'custom-3', name: 'No UI', ui: false });
    assert.equal(uiDisabled?.ui, false);
  });
});

describe('custom preset storage', () => {
  afterEach(clearGlobals);

  it('uses a stable per-user localStorage key', () => {
    assert.equal(theiaPresetsKey('user-1'), `${THEIA_PRESETS_KEY_PREFIX}user-1`);
    assert.notEqual(theiaPresetsKey('user-1'), theiaPresetsKey('user-2'));
  });

  it('adds, lists, updates and removes custom presets per user and announces changes', () => {
    installStorage();
    const events: Event[] = [];
    installWindow(events);
    const added = addTheiaCustomPreset('user-1', validInput());
    assert.match(added.id, /^custom-/);
    assert.equal(added.name, 'Reviewer');
    assert.equal(added.tools[0], THEIA_RUN_COMMAND_TOOL_NAME);
    assert.equal(listTheiaPresets('user-1').length, THEIA_BUILTIN_AGENT_PRESETS.length + 1);
    assert.equal(loadTheiaCustomPresets('user-2').length, 0);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, THEIA_PRESETS_EVENT);

    const updated = updateTheiaCustomPreset('user-1', added.id, {
      ...validInput(),
      name: 'Strict reviewer',
      tools: [],
      maxSteps: 2,
      systemPrompt: '',
      model: '',
    });
    assert.equal(updated.id, added.id);
    assert.equal(updated.name, 'Strict reviewer');
    assert.deepEqual(updated.tools, []);
    assert.equal(updated.maxSteps, 2);
    assert.equal(updated.systemPrompt, undefined);
    assert.equal(updated.model, undefined);

    removeTheiaCustomPreset('user-1', added.id);
    assert.deepEqual(loadTheiaCustomPresets('user-1'), []);
  });

  it('rejects invalid input and missing updates without corrupting stored presets', () => {
    installStorage();
    const added = addTheiaCustomPreset('user-1', validInput());
    assert.throws(() => addTheiaCustomPreset('user-1', { ...validInput(), name: '  ' }), /name/);
    assert.throws(() => addTheiaCustomPreset('user-1', { ...validInput(), maxSteps: 0 }), /maxSteps/);
    assert.throws(() => updateTheiaCustomPreset('user-1', 'missing', validInput()), /Unknown Theia preset/);
    assert.throws(() => updateTheiaCustomPreset('user-1', 'standard', validInput()), /Built-in/);
    assert.throws(
      () => updateTheiaCustomPreset('user-1', added.id, { ...validInput(), description: 'x'.repeat(300) }),
      /description/,
    );
    const stored = loadTheiaCustomPresets('user-1');
    assert.equal(stored.length, 1);
    assert.equal(stored[0].name, 'Reviewer');

    removeTheiaCustomPreset('user-1', 'standard');
    assert.equal(loadTheiaCustomPresets('user-1').length, 1);
  });

  it('migrates bad stored data instead of crashing and ignores builtin ids', () => {
    const storage = installStorage();
    storage.setItem(theiaPresetsKey('user-1'), '{not json');
    assert.deepEqual(loadTheiaCustomPresets('user-1'), []);

    storage.setItem(
      theiaPresetsKey('user-1'),
      JSON.stringify({
        presets: [
          { id: 'custom-ok', name: '  Valid  ', description: 'ok', tools: ['run_command'], maxSteps: 3 },
          { id: 'standard', name: 'Override attempt' },
          { id: 'custom-ok', name: 'Duplicate' },
          { id: 'Bad Id', name: 'Bad id' },
          { id: 'custom-empty', name: '  ' },
          null,
        ],
      }),
    );
    assert.deepEqual(loadTheiaCustomPresets('user-1'), [
      { id: 'custom-ok', name: 'Valid', description: 'ok', tools: ['run_command'], maxSteps: 3, ui: true },
    ]);
  });

  it('stays safe without storage or when storage throws', () => {
    assert.deepEqual(loadTheiaCustomPresets('user-1'), []);
    const added = addTheiaCustomPreset('user-1', validInput());
    assert.equal(added.name, 'Reviewer');
    assert.doesNotThrow(() => saveTheiaCustomPresets('user-1', [added]));
    assert.doesNotThrow(() => removeTheiaCustomPreset('user-1', added.id));

    const failing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    installStorage(failing);
    assert.deepEqual(loadTheiaCustomPresets('user-1'), []);
    assert.doesNotThrow(() => addTheiaCustomPreset('user-1', validInput()));
    assert.doesNotThrow(() => removeTheiaCustomPreset('user-1', 'custom-missing'));
  });
});
