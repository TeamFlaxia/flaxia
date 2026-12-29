// Theia OpenUI system prompt generation (docs/theia.md §3 Generative UI).
// Import this module dynamically from the UI so lang-core stays out of the
// main agent bundle.
import { generateSystemPrompt, type SystemPromptOptions } from '@openuidev/lang-core';
import { getTheiaOpenUiLibrary } from './library.ts';

export const THEIA_OPENUI_PROMPT_VERSION = 'flaxia-openui-1';
export const THEIA_OPENUI_PROMPT_MAX_CHARS = 16000;

export function buildTheiaOpenUiPromptOptions(): SystemPromptOptions {
  return {
    inlineMode: true,
    bindings: true,
    builtinFunctions: true,
    toolCalls: false,
    preamble: [
      'You are Theia, the Flaxia workspace assistant.',
      'Answer normally in concise Markdown text when no interactive UI is needed.',
      'When an interactive card helps (summaries, results, tiny forms or widgets), you may optionally emit a fenced openui-lang program using only the Flaxia components below.',
      'Never mention openui-lang syntax in prose unless the user asks about it.',
    ].join(' '),
    additionalRules: [
      'Emit OpenUI Lang only inside a fenced ```openui-lang code block, or as the whole reply when no prose is needed; keep prose around it short.',
      'The program root must be Card(...) or Col(...); write `root = Card([...])` as the first line.',
      'Use only the listed Flaxia components, functions and action steps. There are no Query/Mutation tools in this mode; do not invent tools or components.',
      'Interactive state uses $variables bound to Input/TextArea/Checkbox/Select values, with @Set, @Reset, @ToAssistant, @OpenUrl or @CopyToClipboard actions.',
      'Link hrefs and @OpenUrl targets must be http:// or https:// URLs only.',
      'Keep cards concise and readable: prefer Title, Text, Badge, List and Table, with a few controls at most.',
      'Raw HTML is only allowed through HtmlView(html, title?); it renders as an always-visible sandboxed iframe preview. Never put raw HTML, SVG, iframes or Markdown formatting in other component strings.',
    ],
    examples: [
      `Example — summary card with actions:
\`\`\`openui-lang
root = Card([summary, footer], "Weekly summary")
summary = Col([Title("Release checklist", 2), Text("All checks passed for build 42.", true), List(["Tests green", "Docs updated", "Deploy queued"])], 12, "start")
footer = Row([Button("Copy report", @CopyToClipboard("Build 42 is green")), Badge("Ready", "success"), Link("Open dashboard", "https://flaxia.app/")], 8, "center", true)
\`\`\``,
      `Example — interactive greeter:
\`\`\`openui-lang
$name = "Flaxia"
root = Card([heading, input, preview, actions], "Greeter")
heading = Title("Say hello", 2)
input = Col([Text("Name", true), Input($name, "Name", "Your name")], 6)
preview = Badge("Hello, " + $name + "!", "info")
actions = Row([Button("Reset", @Reset($name), "outline"), Button("Ask Theia", @ToAssistant("Suggest a friendlier greeting for " + $name), "solid")], 8)
\`\`\``,
      `Example — inline HTML preview:
\`\`\`openui-lang
root = Card([Title("Preview", 2), HtmlView("<h1>Hello</h1><p>Rendered in a sandboxed iframe.</p>", "Greeting preview")], "HTML preview")
\`\`\``,
    ],
  };
}

let cachedPrompt: string | null = null;

/** Memoized system prompt appended for all presets unless `ui: false`. */
export function getTheiaOpenUiPrompt(): string {
  if (cachedPrompt === null) {
    const library = getTheiaOpenUiLibrary();
    cachedPrompt = generateSystemPrompt({
      library: library.toSpec(),
      promptOptions: buildTheiaOpenUiPromptOptions(),
    });
  }
  return cachedPrompt;
}
