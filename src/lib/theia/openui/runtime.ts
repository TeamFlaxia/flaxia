// Pure OpenUI Lang session runtime for Theia (docs/theia.md §Generative UI).
// Lazily imported by TheiaOpenUiMessage.svelte so @openuidev/lang-core never
// enters the main chat bundle. No Svelte runes live here.
import {
  type ASTNode,
  createParser,
  createStore,
  createStreamingParser,
  type ElementNode,
  type EvalContext,
  type EvaluationContext,
  evaluate,
  evaluateRoot,
  isReactiveAssign,
  type LibraryJSONSchema,
  type OpenUIError,
  type ParseResult,
  resolveStateField,
  type StateField,
  type StreamParser,
  stripReactiveAssign,
} from '@openuidev/lang-core';
import { getTheiaOpenUiLibrary } from './library.ts';
import { THEIA_OPENUI_ROOT } from './manifest.ts';

export interface OpenUiViewError {
  message: string;
  code?: string;
}

export interface OpenUiView {
  tree: ElementNode | null;
  incomplete: boolean;
  errors: OpenUiViewError[];
  streaming: boolean;
}

export type OpenUiActionEffect =
  | { type: 'continue_conversation'; message: string; context?: unknown }
  | { type: 'open_url'; url: string }
  | { type: 'copy_to_clipboard'; text: string };

export interface OpenUiField {
  name: string | null;
  value: unknown;
  set(value: unknown): void;
}

export interface OpenUiSession {
  update(source: string, streaming: boolean): OpenUiView;
  getView(): OpenUiView;
  subscribe(listener: () => void): () => void;
  runAction(action: unknown): OpenUiActionEffect[];
  setState(name: string, value: unknown): void;
  dispose(): void;
  readField(propValue: unknown): OpenUiField | null;
}

const MAX_ERRORS = 12;
const MAX_ERROR_MESSAGE_CHARS = 400;
const MAX_ACTION_MESSAGE_CHARS = 20000;
const MAX_CLIPBOARD_CHARS = 10000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isAstNode(value: unknown): value is ASTNode {
  return isRecord(value) && typeof value.k === 'string';
}

function normalizeStateKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return trimmed;
  return trimmed.startsWith('$') ? trimmed : `$${trimmed}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function boundMessage(message: string): string {
  return message.length > MAX_ERROR_MESSAGE_CHARS ? `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}…` : message;
}

function boundErrors(errors: OpenUiViewError[]): OpenUiViewError[] {
  return errors.slice(0, MAX_ERRORS).map((error) => ({
    message: boundMessage(error.message),
    ...(error.code ? { code: error.code } : {}),
  }));
}

function sanitizeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return trimmed;
  } catch {
    return null;
  }
}

function firstString(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
}

function coerceClipboardText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  return String(value);
}

/** Flatten an ActionPlan / ActionEvent / raw step list into step records. */
function actionSteps(action: unknown): Record<string, unknown>[] {
  const steps: Record<string, unknown>[] = [];
  const visit = (value: unknown, depth: number): void => {
    if (depth > 4 || value == null) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (!isRecord(value)) return;
    if (Array.isArray(value.steps)) {
      for (const item of value.steps) visit(item, depth + 1);
      return;
    }
    steps.push(value);
  };
  visit(action, 0);
  return steps;
}

export function createOpenUiSession(): OpenUiSession {
  const library = getTheiaOpenUiLibrary();
  const schema: LibraryJSONSchema = library.toJSONSchema();
  const streamParser: StreamParser = createStreamingParser(schema, THEIA_OPENUI_ROOT);
  const oneShotParser = createParser(schema, THEIA_OPENUI_ROOT);
  const store = createStore();
  const listeners = new Set<() => void>();

  const functions: NonNullable<EvaluationContext['functions']> = {};
  for (const [name, definition] of Object.entries(library.functions ?? {})) {
    const functionSchema = schema.functions?.[name];
    if (!functionSchema) continue;
    functions[name] = { ...functionSchema, fn: (args) => definition.fn(args) };
  }
  const evaluationContext: EvaluationContext = {
    getState: (name) => store.get(normalizeStateKey(name)) ?? null,
    resolveRef: () => null,
    functions,
    ...(schema.actions ? { actions: schema.actions } : {}),
  };

  let disposed = false;
  let parseResult: ParseResult | null = null;
  let parseErrors: OpenUiViewError[] = [];
  let declaredDefaults = new Map<string, unknown>();
  let currentStreaming = false;
  let currentIncomplete = false;
  let view: OpenUiView = { tree: null, incomplete: false, errors: [], streaming: false };
  let batchDepth = 0;
  let storeChangedInBatch = false;

  const unsubscribeStore = store.subscribe(() => {
    if (disposed) return;
    if (batchDepth > 0) {
      storeChangedInBatch = true;
      return;
    }
    recomputeTree();
    notify();
  });

  function notify(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Subscriber failures must not break the session.
      }
    }
  }

  function recomputeTree(): void {
    const errors: OpenUiViewError[] = parseErrors.slice();
    let tree: ElementNode | null = null;
    if (parseResult && (parseResult.root || parseResult.rootExpression)) {
      const evalErrors: OpenUIError[] = [];
      const evalCtx: EvalContext = {
        ctx: evaluationContext,
        library,
        store,
        errors: evalErrors,
      };
      try {
        tree = evaluateRoot(parseResult, evalCtx);
      } catch (error) {
        tree = null;
        errors.push({ message: `OpenUI evaluation failed: ${errorMessage(error)}`, code: 'runtime-error' });
      }
      for (const error of evalErrors) errors.push({ message: error.message, code: error.code });
    }
    view = {
      tree,
      incomplete: currentIncomplete,
      errors: boundErrors(errors),
      streaming: currentStreaming,
    };
  }

  function applyUpdate(source: string, streaming: boolean): OpenUiView {
    if (disposed) return view;
    let result: ParseResult | null = null;
    let parseFailure: string | null = null;
    try {
      result =
        typeof streamParser.set === 'function' ? streamParser.set(source, !streaming) : oneShotParser.parse(source);
    } catch (firstError) {
      try {
        result = oneShotParser.parse(source);
      } catch (secondError) {
        parseFailure = errorMessage(secondError ?? firstError);
      }
    }

    const blank = source.trim().length === 0;
    parseResult = result;
    currentStreaming = streaming;
    if (result) {
      parseErrors = blank
        ? []
        : result.meta.errors.map((error) => ({
            message: error.message,
            ...(error.code ? { code: error.code } : {}),
          }));
      currentIncomplete = result.meta.incomplete || streaming;
    } else {
      parseErrors = [{ message: `OpenUI parse failed: ${parseFailure ?? 'unknown error'}`, code: 'parse-failed' }];
      currentIncomplete = streaming;
    }
    if (blank) currentIncomplete = streaming;

    if (result) {
      const declarations = isRecord(result.stateDeclarations) ? result.stateDeclarations : {};
      declaredDefaults = new Map(Object.entries(declarations));
      storeChangedInBatch = false;
      batchDepth += 1;
      try {
        store.initialize(declarations, {});
      } finally {
        batchDepth -= 1;
        storeChangedInBatch = false;
      }
    }

    recomputeTree();
    notify();
    return view;
  }

  function readField(propValue: unknown): OpenUiField | null {
    if (propValue == null) return null;
    if (isReactiveAssign(propValue)) {
      const stateField: StateField<unknown> = resolveStateField<unknown>(
        'value',
        propValue,
        store,
        evaluationContext,
        () => undefined,
        () => {},
      );
      return {
        name: propValue.target,
        value: store.get(normalizeStateKey(propValue.target)) ?? null,
        set: (next) => {
          if (!disposed) stateField.setValue(next);
        },
      };
    }
    if (isRecord(propValue) && typeof propValue.setValue === 'function' && 'value' in propValue) {
      const setValue = propValue.setValue as (value: unknown) => void;
      return {
        name: typeof propValue.name === 'string' ? propValue.name : null,
        value: propValue.value,
        set: (next) => {
          if (!disposed) setValue(next);
        },
      };
    }
    if (typeof propValue === 'string' || typeof propValue === 'number' || typeof propValue === 'boolean') {
      return { name: null, value: propValue, set: () => {} };
    }
    return null;
  }

  function evaluateSetValue(step: Record<string, unknown>): unknown {
    const raw = 'valueAST' in step ? step.valueAST : step.value;
    if (!isAstNode(raw)) return raw ?? null;
    try {
      const result = evaluate(raw, evaluationContext, { library });
      return isReactiveAssign(result) ? stripReactiveAssign(result, evaluationContext) : result;
    } catch {
      return null;
    }
  }

  function applyStep(step: Record<string, unknown>, effects: OpenUiActionEffect[]): void {
    const type = typeof step.type === 'string' ? step.type : '';
    const params = isRecord(step.params) ? step.params : null;
    switch (type) {
      case 'set': {
        const rawTarget = typeof step.target === 'string' ? step.target : null;
        if (!rawTarget) return;
        const target = normalizeStateKey(rawTarget);
        if (!target) return;
        store.set(target, evaluateSetValue(step));
        return;
      }
      case 'reset': {
        const rawTargets = Array.isArray(step.targets) ? step.targets : step.target !== undefined ? [step.target] : [];
        for (const raw of rawTargets) {
          if (typeof raw !== 'string') continue;
          const target = normalizeStateKey(raw);
          if (!target) continue;
          const fallback = declaredDefaults.has(target) ? declaredDefaults.get(target) : null;
          store.set(target, fallback ?? null, { pristine: true });
        }
        return;
      }
      case 'continue_conversation': {
        const explicitMessage = firstString(step.message, params?.message, step.humanFriendlyMessage);
        const fallbackMessage = firstString(step.context, params?.context) ?? '';
        const message = explicitMessage ?? fallbackMessage;
        if (!message) return;
        const context =
          explicitMessage !== null ? (step.context !== undefined ? step.context : params?.context) : undefined;
        const bounded = message.slice(0, MAX_ACTION_MESSAGE_CHARS);
        if (context !== undefined) {
          effects.push({ type: 'continue_conversation', message: bounded, context });
        } else {
          effects.push({ type: 'continue_conversation', message: bounded });
        }
        return;
      }
      case 'open_url': {
        const url = sanitizeHttpUrl(step.url ?? params?.url);
        if (url) effects.push({ type: 'open_url', url });
        return;
      }
      case 'custom_action': {
        if (step.name === 'CopyToClipboard') {
          const text = coerceClipboardText(params?.text ?? step.text);
          effects.push({ type: 'copy_to_clipboard', text: text.slice(0, MAX_CLIPBOARD_CHARS) });
        }
        return;
      }
      case 'CopyToClipboard':
      case 'copy_to_clipboard': {
        const text = coerceClipboardText(step.text ?? params?.text);
        effects.push({ type: 'copy_to_clipboard', text: text.slice(0, MAX_CLIPBOARD_CHARS) });
        return;
      }
      default:
        return;
    }
  }

  function runAction(action: unknown): OpenUiActionEffect[] {
    if (disposed) return [];
    const steps = actionSteps(action);
    if (steps.length === 0) return [];
    const effects: OpenUiActionEffect[] = [];
    storeChangedInBatch = false;
    batchDepth += 1;
    try {
      for (const step of steps) applyStep(step, effects);
    } finally {
      batchDepth -= 1;
    }
    const changed = storeChangedInBatch;
    storeChangedInBatch = false;
    if (changed) {
      recomputeTree();
      notify();
    }
    return effects;
  }

  function setState(name: string, value: unknown): void {
    if (disposed) return;
    const key = normalizeStateKey(name);
    if (!key) return;
    store.set(key, value);
  }

  function subscribe(listener: () => void): () => void {
    if (disposed) return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    unsubscribeStore();
    listeners.clear();
    store.dispose();
    parseResult = null;
    parseErrors = [];
    declaredDefaults = new Map();
  }

  return {
    update: applyUpdate,
    getView: () => view,
    subscribe,
    runAction,
    setState,
    dispose,
    readField,
  };
}

/** Read a reactive field binding from an evaluated prop value. */
export function readOpenUiField(session: OpenUiSession, propValue: unknown): OpenUiField | null {
  return session.readField(propValue);
}
