// Lazy browser-only React island for Theia's upstream OpenUI renderer.
//
// This module is dynamically imported from TheiaOpenUiMessage.svelte in a
// browser-only effect; it must never be statically imported by SSR/server or
// agent code. React 19 + the upstream Intelligent UI library are used for
// exact parity (ThemeProvider, Renderer, 52 components / 59 functions).

import { ThemeProvider } from '@openuidev/intelligent-ui-library';
import { Renderer } from '@openuidev/react-lang';
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import {
  buildContinueConversationMessage,
  safeClipboardText,
  safeHttpUrl,
  type TheiaOpenUiActionEventLike,
} from './actions.ts';
import { getTheiaOpenUiLibrary } from './library.ts';

export type OpenUiThemeMode = 'light' | 'dark';

export interface OpenUiRendererOptions {
  onAssistant?: (text: string) => void;
  onAction?: (event: unknown) => void;
  onRenderError?: () => void;
}

export interface OpenUiRendererHandle {
  update(source: string, streaming: boolean): void;
  setTheme(mode: OpenUiThemeMode): void;
  destroy(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readThemeMode(): OpenUiThemeMode {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

export function createOpenUiRenderer(
  container: HTMLElement,
  options: OpenUiRendererOptions = {},
): OpenUiRendererHandle {
  const library = getTheiaOpenUiLibrary();
  let currentSource: string | null = null;
  let currentStreaming = false;
  let themeMode: OpenUiThemeMode = readThemeMode();
  let destroyed = false;

  const root: Root = createRoot(container, {
    onUncaughtError: () => {
      if (!destroyed) options.onRenderError?.();
    },
  });

  function handleAction(event: TheiaOpenUiActionEventLike): void {
    if (destroyed) return;
    try {
      const type = typeof event.type === 'string' ? event.type : '';
      if (type === 'continue_conversation') {
        const message = buildContinueConversationMessage(event);
        if (message) options.onAssistant?.(message);
      } else if (type === 'open_url') {
        const params = event.params;
        if (isRecord(params)) {
          const url = safeHttpUrl(params.url);
          if (url && typeof window !== 'undefined') {
            window.open(url, '_blank', 'noopener,noreferrer');
          }
        }
      } else if (type === 'CopyToClipboard') {
        const params = event.params;
        if (isRecord(params)) {
          const text = safeClipboardText(params.text);
          const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
          if (text && clipboard?.writeText) {
            void clipboard.writeText(text).catch(() => {});
          }
        }
      }
      options.onAction?.(event);
    } catch {
      // Malformed action events are ignored (never propagate into React).
    }
  }

  function handleErrors(errors: readonly { code?: string }[]): void {
    if (destroyed) return;
    if (errors.some((error) => error.code === 'render-error')) options.onRenderError?.();
  }

  function render(): void {
    if (destroyed) return;
    root.render(
      createElement(
        ThemeProvider,
        { mode: themeMode },
        createElement(Renderer, {
          response: currentSource ?? '',
          library,
          isStreaming: currentStreaming,
          publishObservability: false,
          onAction: handleAction,
          onError: handleErrors,
        }),
      ),
    );
  }

  const observer =
    typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
      ? new MutationObserver(() => {
          const next = readThemeMode();
          if (next !== themeMode) setTheme(next);
        })
      : null;
  if (observer && typeof document !== 'undefined') {
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  function setTheme(next: OpenUiThemeMode): void {
    if (destroyed || next === themeMode) return;
    themeMode = next;
    render();
  }

  function update(source: string, streaming: boolean): void {
    if (destroyed) return;
    const nextStreaming = streaming === true;
    if (source === currentSource && nextStreaming === currentStreaming) return;
    currentSource = source;
    currentStreaming = nextStreaming;
    render();
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    observer?.disconnect();
    try {
      root.unmount();
    } catch {
      // The container may already be detached by Svelte.
    }
  }

  return { update, setTheme, destroy };
}
