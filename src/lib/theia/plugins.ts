// Flaxia Theia plugin manifests and registry.
//
// Built-ins are registered through the same manifest path third-party
// plugins will use. Planned plugins carry metadata only (no fake endpoints).
import { THEIA_OPENUI_ACTIONS, THEIA_OPENUI_COMPONENTS, THEIA_OPENUI_FUNCTIONS } from './openui/manifest.ts';
import type { TheiaPluginManifest } from './types.ts';

export const THEIA_DEV_PLUGIN: TheiaPluginManifest = {
  id: 'dev',
  title: 'Dev',
  description: 'Shell, files and preview inside the Alpine workspace.',
  status: 'active',
  tools: ['run_command', 'spawn_subagent'],
  panels: [
    { id: 'dev-console', title: 'Dev console' },
    { id: 'terminal', title: 'Terminal' },
  ],
};

export const THEIA_UI_PLUGIN: TheiaPluginManifest = {
  id: 'ui',
  title: 'Interactive UI',
  description: 'Render interactive UI cards with the OpenUI Lang subset.',
  status: 'active',
  tools: [],
  uiComponents: THEIA_OPENUI_COMPONENTS,
  uiFunctions: THEIA_OPENUI_FUNCTIONS,
  uiActions: THEIA_OPENUI_ACTIONS,
};

export const THEIA_MAIL_PLUGIN: TheiaPluginManifest = {
  id: 'mail',
  title: 'Flaxia Mail',
  description: 'Embed Flaxia Mail and consent-gated mail tools.',
  status: 'planned',
  panels: [{ id: 'mail', title: 'Mail' }],
};

export const THEIA_SEARCH_PLUGIN: TheiaPluginManifest = {
  id: 'search',
  title: 'Search',
  description: 'Search Flaxia content and the web with citations.',
  status: 'planned',
  panels: [{ id: 'search', title: 'Search' }],
};

export const THEIA_VIDEO_PLUGIN: TheiaPluginManifest = {
  id: 'video',
  title: 'Video',
  description: 'Video creation, reserved for a later release.',
  status: 'planned',
};

/** Built-in plugin catalog in display order. */
export const THEIA_BUILTIN_PLUGINS: readonly TheiaPluginManifest[] = Object.freeze([
  THEIA_DEV_PLUGIN,
  THEIA_UI_PLUGIN,
  THEIA_MAIL_PLUGIN,
  THEIA_SEARCH_PLUGIN,
  THEIA_VIDEO_PLUGIN,
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) repeated.add(value);
    else seen.add(value);
  }
  return [...repeated];
}

/** Validate one manifest's own shape and internal duplicates. */
export function validatePluginManifest(manifest: TheiaPluginManifest): string[] {
  const errors: string[] = [];
  if (!SLUG_RE.test(manifest.id)) errors.push(`Invalid plugin id: ${manifest.id}`);
  if (manifest.id.startsWith('theia-')) errors.push(`Plugin id is reserved: ${manifest.id}`);
  if (!manifest.title.trim()) errors.push(`Plugin ${manifest.id} requires a title`);
  if (manifest.status && manifest.status !== 'active' && manifest.status !== 'planned') {
    errors.push(`Plugin ${manifest.id} has an invalid status`);
  }
  const tools = manifest.tools ?? [];
  for (const tool of tools) {
    if (!TOOL_NAME_RE.test(tool)) errors.push(`Invalid tool name in plugin ${manifest.id}: ${tool}`);
  }
  for (const duplicate of duplicates(tools)) errors.push(`Duplicate tool in plugin ${manifest.id}: ${duplicate}`);
  const toolSkills = manifest.skills ?? [];
  for (const duplicate of duplicates(toolSkills)) errors.push(`Duplicate skill in plugin ${manifest.id}: ${duplicate}`);
  for (const key of ['uiComponents', 'uiFunctions', 'uiActions'] as const) {
    for (const duplicate of duplicates(manifest[key] ?? [])) {
      errors.push(`Duplicate ${key} entry in plugin ${manifest.id}: ${duplicate}`);
    }
  }
  const panels = manifest.panels ?? [];
  const panelIds: string[] = [];
  for (const panel of panels) {
    if (!SLUG_RE.test(panel.id)) errors.push(`Invalid panel id in plugin ${manifest.id}: ${panel.id}`);
    if (!panel.title.trim()) errors.push(`Panel ${panel.id} in plugin ${manifest.id} requires a title`);
    panelIds.push(panel.id);
  }
  for (const duplicate of duplicates(panelIds)) errors.push(`Duplicate panel in plugin ${manifest.id}: ${duplicate}`);
  return errors;
}

export class PluginRegistry {
  readonly #plugins = new Map<string, TheiaPluginManifest>();
  readonly #tools = new Map<string, string>();
  readonly #panels = new Map<string, string>();

  /** Validate a manifest against this registry (shape + cross-plugin duplicates). */
  validate(manifest: TheiaPluginManifest): string[] {
    const errors = validatePluginManifest(manifest);
    if (this.#plugins.has(manifest.id)) errors.push(`Plugin already registered: ${manifest.id}`);
    for (const tool of manifest.tools ?? []) {
      const owner = this.#tools.get(tool);
      if (owner) errors.push(`Tool ${tool} is already owned by plugin ${owner}`);
    }
    for (const panel of manifest.panels ?? []) {
      const owner = this.#panels.get(panel.id);
      if (owner) errors.push(`Panel ${panel.id} is already owned by plugin ${owner}`);
    }
    return errors;
  }

  register(manifest: TheiaPluginManifest): void {
    const errors = this.validate(manifest);
    if (errors.length) throw new Error(errors.join('; '));
    this.#plugins.set(manifest.id, manifest);
    for (const tool of manifest.tools ?? []) this.#tools.set(tool, manifest.id);
    for (const panel of manifest.panels ?? []) this.#panels.set(panel.id, manifest.id);
  }

  list(): TheiaPluginManifest[] {
    return [...this.#plugins.values()];
  }

  get(id: string): TheiaPluginManifest | undefined {
    return this.#plugins.get(id);
  }
}

export function createBuiltinPluginRegistry(): PluginRegistry {
  const registry = new PluginRegistry();
  for (const plugin of THEIA_BUILTIN_PLUGINS) registry.register(plugin);
  return registry;
}
