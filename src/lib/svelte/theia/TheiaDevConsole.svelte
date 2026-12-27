<script lang="ts">
// Dev console: run a shell command in the Alpine guest through the Theia
// tool pipeline. Every command waits for explicit approval.
import { onDestroy } from 'svelte';
import { translate } from '../../i18n-svelte.ts';
import { TheiaDevSession } from '../../theia/dev-session.ts';
import type { TheiaGuestExec } from '../../theia/dev-tools.ts';
import type { TheiaRuntime } from '../../theia/runtime.ts';
import type { TheiaPhase } from '../../theia/runtime-types.ts';
import { TheiaToolError } from '../../theia/tools.ts';
import type { TheiaApprovalDecision, TheiaApprovalRequest } from '../../theia/types.ts';

let { runtime, phase }: { runtime: TheiaRuntime | null; phase: TheiaPhase } = $props();

let command = $state('');
let running = $state(false);
let outputText = $state<string | null>(null);
let exitCode = $state<number | null>(null);
let errorText = $state<string | null>(null);
let approvalLabel = $state<TheiaApprovalDecision | null>(null);
let trace = $state<string[]>([]);
let pendingApproval = $state<{
  request: TheiaApprovalRequest;
  resolve: (decision: TheiaApprovalDecision) => void;
} | null>(null);

const isRunning = $derived(phase === 'running' && runtime !== null);
const canRun = $derived(isRunning && !running && command.trim().length > 0);

const guestExec: TheiaGuestExec = async (cmd, options) => {
  const kernel = runtime?.kernel;
  if (!kernel) throw new Error('Flaxia Theia is not running');
  try {
    const result = await kernel.exec('sh', ['-c', cmd], {
      user: 'user',
      timeout: options.timeoutMs,
      signal: options.signal,
    });
    return { exitCode: result.exitCode ?? 1, stdout: result.stdout, stderr: result.stderr };
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const message = error instanceof Error ? error.message : String(error);
    if (/timed?\s*out|timeout/i.test(message)) {
      return { exitCode: 124, stdout: '', stderr: message, timedOut: true };
    }
    throw error;
  }
};

const session = new TheiaDevSession({
  exec: guestExec,
  sessionId: 'theia-dev',
  onApproval: (request) => {
    return new Promise<TheiaApprovalDecision>((resolve) => {
      pendingApproval = { request, resolve };
    });
  },
});

function decideApproval(decision: TheiaApprovalDecision): void {
  const request = pendingApproval;
  if (!request) return;
  pendingApproval = null;
  approvalLabel = decision;
  request.resolve(decision);
}

async function runCommand(): Promise<void> {
  if (!canRun) return;
  const cmd = command.trim();
  if (!cmd) return;
  running = true;
  outputText = null;
  exitCode = null;
  errorText = null;
  approvalLabel = null;
  try {
    const result = await session.runCommand(cmd, 30_000);
    const output = result.output as { exitCode?: unknown } | null;
    exitCode = output && typeof output.exitCode === 'number' ? output.exitCode : null;
    outputText =
      result.presentation?.text ?? (typeof result.output === 'string' ? result.output : JSON.stringify(result.output));
  } catch (error) {
    if (error instanceof TheiaToolError) {
      errorText = `${error.code}: ${error.message}`;
    } else {
      errorText = error instanceof Error ? error.message : String(error);
    }
  } finally {
    running = false;
    trace = session.traceLines();
  }
}

onDestroy(() => {
  const request = pendingApproval;
  if (!request) return;
  pendingApproval = null;
  request.resolve('deny');
});
</script>

<section class="theia-panel" aria-label={$translate('theia.dev_console')}>
  <h2>{$translate('theia.dev_console')}</h2>
  {#if !isRunning}
    <p class="theia-hint">
      {phase === 'unsupported' ? $translate('theia.unsupported') : $translate('theia.not_running')}
    </p>
  {/if}
  <form
    class="theia-dev-form"
    onsubmit={(event) => {
      event.preventDefault();
      void runCommand();
    }}
  >
    <label class="theia-sr-only" for="theia-command">{$translate('theia.command_label')}</label>
    <input
      id="theia-command"
      class="theia-command-input"
      type="text"
      bind:value={command}
      placeholder={$translate('theia.command_placeholder')}
      disabled={!isRunning || running}
      autocomplete="off"
      spellcheck="false"
    />
    <button class="theia-run-button" type="submit" disabled={!canRun}>
      {running ? $translate('theia.running') : $translate('theia.run')}
    </button>
  </form>

  {#if pendingApproval}
    <div class="theia-approval" role="alertdialog" aria-labelledby="theia-approval-title">
      <h3 id="theia-approval-title">{$translate('theia.approve_title')}</h3>
      <p class="theia-approval-summary">{pendingApproval.request.summary}</p>
      <p class="theia-approval-kind">
        {$translate('theia.approval')}: {pendingApproval.request.actionKind}
      </p>
      <pre class="theia-approval-args">{pendingApproval.request.argsPreview}</pre>
      <div class="theia-approval-actions">
        <button class="theia-button theia-button-primary" type="button" onclick={() => decideApproval('allow-once')}>
          {$translate('theia.approve_once')}
        </button>
        <button class="theia-button theia-button-danger" type="button" onclick={() => decideApproval('deny')}>
          {$translate('theia.deny')}
        </button>
      </div>
    </div>
  {/if}

  {#if approvalLabel}
    <p class="theia-approval-result">
      {$translate('theia.approval')}: {approvalLabel}
    </p>
  {/if}

  {#if errorText}
    <p class="theia-error" role="alert">{errorText}</p>
  {/if}

  {#if outputText !== null}
    <div class="theia-output">
      <h3>{$translate('theia.output')}</h3>
      {#if exitCode !== null}
        <p class="theia-exit-code">{$translate('theia.exit_code')}: {exitCode}</p>
      {/if}
      <pre class="theia-output-text">{outputText}</pre>
    </div>
  {/if}

  {#if trace.length > 0}
    <div class="theia-trace">
      <h3>{$translate('theia.trace')}</h3>
      <div class="theia-trace-lines" role="log" aria-live="off">
        {#each trace as line, index (index)}
          <div class="theia-trace-line">{line}</div>
        {/each}
      </div>
    </div>
  {/if}
</section>

<style>
  .theia-panel {
    border: 1px solid var(--border);
    border-radius: var(--radius-card);
    background: var(--bg-elevated);
    padding: 14px;
  }
  .theia-panel h2 {
    margin: 0 0 10px;
    font-size: 1rem;
    font-family: var(--font-display);
  }
  .theia-panel h3 {
    margin: 0 0 6px;
    font-size: 0.9rem;
  }
  .theia-hint {
    margin: 0 0 10px;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .theia-dev-form {
    display: flex;
    gap: 8px;
  }
  .theia-command-input {
    flex: 1;
    min-width: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-input);
    color: var(--text-primary);
    padding: 8px 10px;
    font-family: var(--font-mono);
    font-size: 0.88rem;
  }
  .theia-command-input:disabled {
    opacity: 0.6;
  }
  .theia-run-button {
    border: 1px solid var(--primary);
    border-radius: var(--radius-button);
    background: var(--primary);
    color: var(--primary-fg);
    padding: 8px 14px;
    font: inherit;
    cursor: pointer;
  }
  .theia-run-button:hover:not(:disabled) {
    background: var(--primary-hover);
  }
  .theia-run-button:disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .theia-button {
    border: 1px solid var(--border);
    border-radius: var(--radius-button);
    background: var(--bg-elevated);
    color: var(--text-primary);
    padding: 7px 12px;
    font: inherit;
    cursor: pointer;
  }
  .theia-button-primary {
    border-color: var(--primary);
    background: var(--primary);
    color: var(--primary-fg);
  }
  .theia-button-danger {
    border-color: var(--danger);
    color: var(--danger-text);
  }
  .theia-approval {
    margin-top: 12px;
    border: 1px solid var(--warning);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    padding: 12px;
  }
  .theia-approval-summary {
    margin: 0 0 6px;
    color: var(--text-primary);
  }
  .theia-approval-kind {
    margin: 0 0 8px;
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .theia-approval-args {
    margin: 0 0 10px;
    overflow: auto;
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    padding: 8px;
    font-family: var(--font-mono);
    font-size: 0.82rem;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-approval-actions {
    display: flex;
    gap: 8px;
  }
  .theia-approval-result {
    margin: 10px 0 0;
    color: var(--text-secondary);
    font-size: 0.88rem;
  }
  .theia-error {
    margin: 10px 0 0;
    color: var(--danger-text);
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-output,
  .theia-trace {
    margin-top: 12px;
  }
  .theia-exit-code {
    margin: 0 0 6px;
    color: var(--text-muted);
    font-size: 0.85rem;
  }
  .theia-output-text,
  .theia-trace-lines {
    margin: 0;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-primary);
    padding: 8px;
    font-family: var(--font-mono);
    font-size: 0.82rem;
    max-height: 220px;
  }
  .theia-output-text {
    white-space: pre-wrap;
    word-break: break-word;
  }
  .theia-trace-line {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-secondary);
  }
  .theia-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
