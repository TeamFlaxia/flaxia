// Theia OpenUI system prompt generation (docs/theia.md §Generative UI).
// Uses the upstream Intelligent UI library spec plus the upstream promptOptions
// (additionalRules + examples), adding only Theia's fence guidance. Import this
// module dynamically from the UI so the OpenUI/React chunk stays out of the
// main agent bundle.

import { promptOptions as upstreamPromptOptions } from '@openuidev/intelligent-ui-library';
import { generateSystemPrompt, type PromptOptions } from '@openuidev/lang-core';
import { getTheiaOpenUiLibrary } from './library.ts';
import { THEIA_OPENUI_PROMPT_MAX_CHARS } from './manifest.ts';

export { THEIA_OPENUI_PROMPT_MAX_CHARS } from './manifest.ts';
export const THEIA_OPENUI_PROMPT_VERSION = 'openui-intelligent-ui-0.0.8';

const THEIA_OPENUI_FENCE_RULE =
  'Emit OpenUI Lang only inside a fenced ```openui-lang code block, or as the whole reply when no prose is needed; keep prose around it short.';

export function buildTheiaOpenUiPromptOptions(): PromptOptions {
  return {
    ...upstreamPromptOptions,
    inlineMode: true,
    bindings: true,
    builtinFunctions: true,
    toolCalls: false,
    preamble: [
      'You are Theia, the Flaxia workspace assistant.',
      'Answer normally in concise Markdown text when no interactive UI is needed.',
      'When an interactive page, card, form or widget helps, emit an OpenUI Lang program using the Intelligent UI components, functions and actions below.',
      'Never mention openui-lang syntax in prose unless the user asks about it.',
    ].join(' '),
    additionalRules: [...(upstreamPromptOptions.additionalRules ?? []), THEIA_OPENUI_FENCE_RULE],
    examples: [...(upstreamPromptOptions.examples ?? [])],
  };
}

let cachedPrompt: string | null = null;

/** Memoized full upstream system prompt appended for all presets unless `ui: false`. */
export function getTheiaOpenUiPrompt(): string {
  if (cachedPrompt === null) {
    const prompt = generateSystemPrompt({
      library: getTheiaOpenUiLibrary().toSpec(),
      promptOptions: buildTheiaOpenUiPromptOptions(),
    });
    cachedPrompt =
      prompt.length > THEIA_OPENUI_PROMPT_MAX_CHARS ? prompt.slice(0, THEIA_OPENUI_PROMPT_MAX_CHARS) : prompt;
  }
  return cachedPrompt;
}
