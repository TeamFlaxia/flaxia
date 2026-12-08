<script lang="ts">
// biome-ignore-all lint/correctness/noUnusedVariables: used in the Svelte markup
// Flaxia Computers: the PC power-on show while Linux boots, restored from
// the v1 shell: a BIOS POST screen, then a Windows XP-style splash with an
// indeterminate progress bar. Purely decorative: the real status text
// stays in the live region.
import { onMount } from 'svelte';
import type { ComputersStatus } from '../../computers/runtime.ts';
import { t } from '../../i18n.ts';

let { status }: { status: ComputersStatus } = $props();

const biosLines = [
  'Flaxia Computers BIOS v1.0',
  'Copyright (C) 2001-2026 Flaxia',
  '',
  'Main Processor  : WebAssembly aarch64',
  'Memory Testing  : 2097152K OK',
  '',
  'Detecting IDE drives ...',
  '  Primary Master : debian.erofs (read-only)',
  '  Primary Slave  : kwdata (4 GiB)',
  '',
  'Press DEL to enter SETUP',
];

// The BIOS is a fixed 2.6s bit of theatre; the splash then stays until the
// runtime leaves the boot phases (the page unmounts this component).
let stage = $state<'bios' | 'splash'>('bios');
onMount(() => {
  const timer = setTimeout(() => (stage = 'splash'), 2600);
  return () => clearTimeout(timer);
});
</script>

<div class="computers-boot" role="status" aria-live="polite" aria-label={t('computers.status_title')}>
  {#if stage === 'bios'}
    <div class="bios-screen">
      {#each biosLines as line, index (index)}
        <p class="bios-line" style:animation-delay={`${index * 90}ms`}>{line || '\u00a0'}</p>
      {/each}
      <p class="bios-cursor" aria-hidden="true">_</p>
    </div>
  {:else}
    <div class="splash-screen">
      <div class="splash-brand" aria-hidden="true">
        <span class="splash-flaxia">flaxia</span>
        <span class="splash-computers">Computers</span>
      </div>
      <div class="splash-progress" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <p class="splash-message">{status.message || t('computers.starting')}</p>
      <p class="splash-footnote">Debian 13 · Linux aarch64</p>
    </div>
  {/if}
</div>

<style>
  .computers-boot {
    position: absolute;
    inset: 0;
    /* Above the taskbar and menus: the machine is still powering on. */
    z-index: 90;
    overflow: hidden;
    background: #000;
    color: #c8c8c8;
    font-family: var(--font-mono, ui-monospace, "Courier New", monospace);
    font-size: 12px;
    user-select: none;
  }

  .bios-screen {
    padding: 18px 22px;
  }

  .bios-line {
    margin: 0;
    white-space: pre;
    opacity: 0;
    animation: bios-line 10ms linear forwards;
  }

  @keyframes bios-line {
    to {
      opacity: 1;
    }
  }

  .bios-cursor {
    margin: 8px 0 0;
    animation: bios-blink 1s steps(1) infinite;
  }

  @keyframes bios-blink {
    50% {
      opacity: 0;
    }
  }

  .splash-screen {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 18px;
    height: 100%;
    background: #000;
    color: #fff;
    font-family: Tahoma, "Pixelated MS Sans Serif", sans-serif;
  }

  .splash-brand {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .splash-flaxia {
    font-size: 34px;
    font-weight: 700;
    letter-spacing: -1px;
    color: #fff;
  }

  .splash-computers {
    font-size: 18px;
    font-weight: 700;
    color: #f7931e;
  }

  .splash-progress {
    position: relative;
    width: 180px;
    height: 14px;
    overflow: hidden;
    border: 1px solid #4a5a7a;
    border-radius: 2px;
    background: #0a0f1e;
  }

  .splash-progress span {
    position: absolute;
    top: 2px;
    width: 18px;
    height: 8px;
    border-radius: 1px;
    background: linear-gradient(180deg, #8fb6ff 0%, #2d5bd0 60%, #1b3f9e 100%);
    animation: xp-blocks 2.2s linear infinite;
  }

  .splash-progress span:nth-child(2) {
    animation-delay: 0.15s;
  }

  .splash-progress span:nth-child(3) {
    animation-delay: 0.3s;
  }

  @keyframes xp-blocks {
    from {
      left: -20px;
    }
    to {
      left: 100%;
    }
  }

  .splash-message {
    margin: 0;
    color: #b8c4d8;
    font-size: 12px;
  }

  .splash-footnote {
    margin: 0;
    color: #5b6b85;
    font-size: 11px;
  }

  @media (prefers-reduced-motion: reduce) {
    .bios-line {
      animation: none;
      opacity: 1;
    }

    .bios-cursor,
    .splash-progress span {
      animation: none;
    }

    .splash-progress span:nth-child(1) {
      left: 20px;
    }

    .splash-progress span:nth-child(2) {
      left: 80px;
    }

    .splash-progress span:nth-child(3) {
      left: 140px;
    }
  }

  @media (max-width: 480px) {
    .bios-screen {
      padding: 12px;
      font-size: 10px;
    }

    .splash-flaxia {
      font-size: 26px;
    }

    .splash-computers {
      font-size: 14px;
    }
  }
</style>
