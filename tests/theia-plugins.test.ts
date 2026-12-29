// Theia plugin manifests, validation and builtin catalog.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createBuiltinPluginRegistry,
  PluginRegistry,
  THEIA_BUILTIN_PLUGINS,
  validatePluginManifest,
} from '../src/lib/theia/plugins.ts';
import type { TheiaPluginManifest } from '../src/lib/theia/types.ts';

describe('builtin Theia plugins', () => {
  it('exposes Dev and Interactive UI as active and Mail/Search/Video as planned metadata only', () => {
    assert.deepEqual(
      THEIA_BUILTIN_PLUGINS.map((plugin) => plugin.id),
      ['dev', 'ui', 'mail', 'search', 'video'],
    );
    const dev = THEIA_BUILTIN_PLUGINS.find((plugin) => plugin.id === 'dev');
    assert.equal(dev?.status, 'active');
    assert.deepEqual(dev?.tools, ['run_command', 'spawn_subagent']);
    const ui = THEIA_BUILTIN_PLUGINS.find((plugin) => plugin.id === 'ui');
    assert.equal(ui?.status, 'active');
    assert.deepEqual(ui?.tools, []);
    for (const plugin of THEIA_BUILTIN_PLUGINS.filter((entry) => entry.id !== 'dev' && entry.id !== 'ui')) {
      assert.equal(plugin.status, 'planned');
    }
  });

  it('registers builtins through the same registry path', () => {
    const registry = createBuiltinPluginRegistry();
    assert.deepEqual(
      registry.list().map((plugin) => plugin.id),
      ['dev', 'ui', 'mail', 'search', 'video'],
    );
    assert.equal(registry.get('mail')?.status, 'planned');
  });
});

describe('manifest validation', () => {
  it('accepts a valid manifest', () => {
    assert.deepEqual(
      validatePluginManifest({
        id: 'custom-plugin',
        title: 'Custom',
        tools: ['custom_tool'],
        panels: [{ id: 'custom-panel', title: 'Custom panel' }],
      }),
      [],
    );
  });

  it('rejects invalid ids, reserved ids and duplicate entries', () => {
    assert.match(validatePluginManifest({ id: 'Bad Id', title: 'x' }).join(';'), /Invalid plugin id/);
    assert.match(validatePluginManifest({ id: 'theia-core', title: 'x' }).join(';'), /reserved/);
    assert.match(validatePluginManifest({ id: 'ok', title: ' ' }).join(';'), /requires a title/);
    assert.match(
      validatePluginManifest({ id: 'ok', title: 'x', tools: ['run_command', 'run_command'] }).join(';'),
      /Duplicate tool/,
    );
    assert.match(
      validatePluginManifest({
        id: 'ok',
        title: 'x',
        panels: [
          { id: 'p1', title: 'One' },
          { id: 'p1', title: 'Two' },
        ],
      }).join(';'),
      /Duplicate panel/,
    );
  });

  it('rejects invalid panel ids and tool names', () => {
    assert.match(
      validatePluginManifest({ id: 'ok', title: 'x', panels: [{ id: 'Bad', title: 'p' }] }).join(';'),
      /Invalid panel id/,
    );
    assert.match(validatePluginManifest({ id: 'ok', title: 'x', tools: ['Bad-Tool'] }).join(';'), /Invalid tool name/);
  });
});

describe('PluginRegistry', () => {
  const base: TheiaPluginManifest = {
    id: 'first',
    title: 'First',
    tools: ['run_command'],
    panels: [{ id: 'dev-console', title: 'Console' }],
  };

  it('rejects duplicate plugin ids, tool names and panel names across plugins', () => {
    const registry = new PluginRegistry();
    registry.register(base);
    assert.match(registry.validate(base).join(';'), /already registered/);
    const duplicateTool: TheiaPluginManifest = { id: 'second', title: 'Second', tools: ['run_command'] };
    assert.match(registry.validate(duplicateTool).join(';'), /already owned by plugin first/);
    assert.throws(() => registry.register(duplicateTool), /already owned/);
    const duplicatePanel: TheiaPluginManifest = {
      id: 'third',
      title: 'Third',
      panels: [{ id: 'dev-console', title: 'Again' }],
    };
    assert.match(registry.validate(duplicatePanel).join(';'), /already owned by plugin first/);
  });

  it('registers independent plugins and looks them up', () => {
    const registry = new PluginRegistry();
    registry.register(base);
    const second: TheiaPluginManifest = {
      id: 'second',
      title: 'Second',
      tools: ['other_tool'],
      panels: [{ id: 'second-panel', title: 'Second panel' }],
    };
    registry.register(second);
    assert.equal(registry.get('second'), second);
    assert.equal(registry.list().length, 2);
    assert.equal(registry.get('missing'), undefined);
  });
});
