<script module lang="ts">
let pickerCounter = 0;
</script>

<script lang="ts">
import { untrack } from 'svelte';
import {
  DATE_TIME_PRESETS,
  formatDateLabel,
  formatDateTimeLabel,
  formatLocalDateInput,
  formatLocalDateTimeInput,
  isAtOrAfterMin,
  isLocalDayBeforeMin,
  isoToLocalInput,
  localDateAndTimeToIso,
  monthGrid,
  monthLabel,
  parseDateTimeToIso,
  presetIsoFromNow,
  stepCalendarMonth,
  weekdayLabels,
} from '../../calendar.ts';
import { getLocale, t } from '../../i18n.ts';

interface Props {
  /** Selected instant as an ISO string (or null when unset). */
  value?: string | null;
  onChange: (iso: string | null) => void;
  /** Earliest selectable instant (ISO or local datetime input). */
  min?: string | null;
  label: string;
  placeholder?: string;
  clearable?: boolean;
  /** Render the calendar panel permanently instead of inside a popover. */
  inline?: boolean;
}

let {
  value = null,
  onChange,
  min = null,
  label,
  placeholder,
  clearable = true,
  inline = false,
}: Props = $props();

const locale = getLocale();
const timeId = `fx-picker-time-${++pickerCounter}`;
const todayDate = formatLocalDateInput(new Date());

const initialLocal = isoToLocalInput(value);
const initialIso = parseDateTimeToIso(value) ?? parseDateTimeToIso(min) ?? new Date().toISOString();
const initialDate = new Date(initialIso);

let open = $state(false);
let draftDate = $state(initialLocal ? initialLocal.slice(0, 10) : formatLocalDateInput(initialDate));
let draftTime = $state(
  initialLocal ? initialLocal.slice(11, 16) : formatLocalDateTimeInput(initialDate).slice(11, 16),
);
let view = $state({ year: initialDate.getFullYear(), month: initialDate.getMonth() });
let lastValue = $state<string | null>(value);

const displayText = $derived(value ? formatDateTimeLabel(value, locale) : '');
const heading = $derived(monthLabel(view.year, view.month, locale));
const weekdays = $derived(weekdayLabels(locale));
const days = $derived(monthGrid(view.year, view.month));
const draftIso = $derived(localDateAndTimeToIso(draftDate, draftTime));
const canApply = $derived(Boolean(draftIso) && isAtOrAfterMin(draftIso, min));

$effect(() => {
  const next = value;
  if (next === lastValue) return;
  lastValue = next;
  untrack(() => syncDraftFromValue());
});

function syncDraftFromValue(): void {
  const local = isoToLocalInput(value);
  if (local) {
    draftDate = local.slice(0, 10);
    draftTime = local.slice(11, 16);
    const iso = parseDateTimeToIso(value);
    if (iso) {
      const date = new Date(iso);
      view = { year: date.getFullYear(), month: date.getMonth() };
    }
    return;
  }
  const baseIso = parseDateTimeToIso(min) ?? new Date().toISOString();
  const base = new Date(baseIso);
  draftDate = formatLocalDateInput(base);
  draftTime = formatLocalDateTimeInput(base).slice(11, 16);
  view = { year: base.getFullYear(), month: base.getMonth() };
}

function togglePopover(): void {
  open = !open;
  if (open) syncDraftFromValue();
}

function selectDay(dateValue: string): void {
  if (isLocalDayBeforeMin(dateValue, min)) return;
  draftDate = dateValue;
}

function applyPreset(ms: number): void {
  const iso = presetIsoFromNow(ms);
  onChange(iso);
  const local = isoToLocalInput(iso);
  if (local) {
    draftDate = local.slice(0, 10);
    draftTime = local.slice(11, 16);
    const date = new Date(iso);
    view = { year: date.getFullYear(), month: date.getMonth() };
  }
  if (!inline) open = false;
}

function applyDraft(): void {
  const iso = localDateAndTimeToIso(draftDate, draftTime);
  if (!iso || !isAtOrAfterMin(iso, min)) return;
  onChange(iso);
  lastValue = iso;
  if (!inline) open = false;
}

function clearValue(): void {
  onChange(null);
  lastValue = null;
  if (!inline) open = false;
  syncDraftFromValue();
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && open && !inline) {
    event.preventDefault();
    open = false;
  }
}
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="date-time-picker" class:is-inline={inline}>
  {#if !inline}
    <div class="picker-trigger-row">
      <button
        type="button"
        class="picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        onclick={togglePopover}
      >
        <span class="picker-trigger-value" class:is-empty={!displayText}>
          {displayText || placeholder || t('calendar.none')}
        </span>
        <span class="picker-trigger-icon" aria-hidden="true">▾</span>
      </button>
      {#if clearable && value}
        <button type="button" class="picker-trigger-clear" aria-label={t('calendar.clear')} onclick={clearValue}>×</button>
      {/if}
    </div>
  {/if}

  {#if inline || open}
    <div class="picker-panel" class:is-popover={!inline} role="dialog" aria-label={label}>
      <div class="picker-header">
        <button
          type="button"
          class="picker-nav"
          aria-label={t('calendar.previous_month')}
          onclick={() => (view = stepCalendarMonth(view, -1))}
        >
          ‹
        </button>
        <span class="picker-month" aria-live="polite">{heading}</span>
        <button
          type="button"
          class="picker-nav"
          aria-label={t('calendar.next_month')}
          onclick={() => (view = stepCalendarMonth(view, 1))}
        >
          ›
        </button>
      </div>

      <div class="picker-weekdays" role="row">
        {#each weekdays as weekday (weekday)}
          <span class="picker-weekday" role="columnheader">{weekday}</span>
        {/each}
      </div>

      <div class="picker-grid" role="grid">
        {#each days as item (item.date)}
          {@const disabled = isLocalDayBeforeMin(item.date, min)}
          <button
            type="button"
            class="picker-day"
            class:is-outside={!item.inMonth}
            class:is-selected={item.date === draftDate}
            class:is-today={item.date === todayDate}
            disabled={disabled}
            aria-label={formatDateLabel(item.date, locale)}
            aria-pressed={item.date === draftDate}
            onclick={() => selectDay(item.date)}
          >
            {item.day}
          </button>
        {/each}
      </div>

      <div class="picker-time-row">
        <label class="picker-time-label" for={timeId}>{t('calendar.time_label')}</label>
        <input id={timeId} class="picker-time" type="time" bind:value={draftTime} />
      </div>

      <div class="picker-presets" role="group" aria-label={t('calendar.presets_label')}>
        {#each DATE_TIME_PRESETS as preset (preset.key)}
          <button type="button" class="picker-preset" onclick={() => applyPreset(preset.ms)}>
            {t(`calendar.${preset.key}`)}
          </button>
        {/each}
      </div>

      <div class="picker-footer">
        {#if clearable}
          <button type="button" class="picker-clear" onclick={clearValue}>{t('calendar.clear')}</button>
        {/if}
        <button type="button" class="picker-apply" disabled={!canApply} onclick={applyDraft}>
          {t('calendar.apply')}
        </button>
      </div>
    </div>
  {/if}
</div>

<style>
  .date-time-picker {
    position: relative;
    display: inline-flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    font-family: var(--font-sans);
  }

  .date-time-picker.is-inline {
    display: flex;
    width: 100%;
  }

  .picker-trigger-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }

  .picker-trigger {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-width: 12rem;
    max-width: 100%;
    padding: 0.45rem 0.6rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 0.8rem;
    text-align: left;
    cursor: pointer;
    transition: border-color var(--duration-fast) var(--ease-standard);
  }

  .picker-trigger:hover {
    border-color: var(--border-strong);
  }

  .picker-trigger:focus-visible,
  .picker-trigger-clear:focus-visible,
  .picker-nav:focus-visible,
  .picker-day:focus-visible,
  .picker-time:focus-visible,
  .picker-preset:focus-visible,
  .picker-clear:focus-visible,
  .picker-apply:focus-visible {
    outline: 2px solid var(--ring);
    outline-offset: 1px;
  }

  .picker-trigger-value {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .picker-trigger-value.is-empty {
    color: var(--text-muted);
  }

  .picker-trigger-icon {
    color: var(--text-muted);
    font-size: 0.7rem;
  }

  .picker-trigger-clear {
    width: 1.7rem;
    height: 1.7rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    color: var(--text-muted);
    cursor: pointer;
  }

  .picker-panel {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
    width: 100%;
    padding: 0.65rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-lg);
    background: var(--bg-primary);
    color: var(--text-primary);
  }

  .picker-panel.is-popover {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 30;
    width: 18rem;
    max-width: calc(100vw - 24px);
    border-color: var(--border-strong);
  }

  .picker-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .picker-month {
    font-size: 0.85rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  .picker-nav {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.9rem;
    height: 1.9rem;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-primary);
    font-size: 1.05rem;
    cursor: pointer;
  }

  .picker-nav:hover {
    background: var(--bg-hover);
    border-color: var(--border);
  }

  .picker-weekdays {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 2px;
  }

  .picker-weekday {
    padding: 0.15rem 0;
    color: var(--text-muted);
    font-size: 0.68rem;
    font-weight: 500;
    text-align: center;
  }

  .picker-grid {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 2px;
  }

  .picker-day {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: 2rem;
    padding: 0;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--text-primary);
    font-family: inherit;
    font-size: 0.78rem;
    font-variant-numeric: tabular-nums;
    cursor: pointer;
  }

  .picker-day:hover:not(:disabled) {
    background: var(--bg-hover);
    border-color: var(--border);
  }

  .picker-day.is-outside {
    color: var(--text-muted);
    opacity: 0.65;
  }

  .picker-day.is-today {
    border-color: var(--accent);
  }

  .picker-day.is-selected {
    background: var(--accent);
    color: var(--on-accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .picker-day:disabled {
    color: var(--text-muted);
    opacity: 0.35;
    cursor: not-allowed;
  }

  .picker-time-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }

  .picker-time-label {
    color: var(--text-muted);
    font-size: 0.75rem;
  }

  .picker-time {
    padding: 0.3rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-primary);
    color: var(--text-primary);
    font-family: inherit;
    font-size: 0.8rem;
  }

  .picker-presets {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .picker-preset {
    padding: 0.25rem 0.45rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    background: var(--bg-secondary);
    color: var(--text-secondary);
    font-family: inherit;
    font-size: 0.7rem;
    cursor: pointer;
  }

  .picker-preset:hover {
    background: var(--bg-hover);
    border-color: var(--border-strong);
  }

  .picker-footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.4rem;
  }

  .picker-clear,
  .picker-apply {
    padding: 0.35rem 0.65rem;
    border-radius: var(--radius-md);
    font-family: inherit;
    font-size: 0.75rem;
    font-weight: 500;
    cursor: pointer;
  }

  .picker-clear {
    margin-right: auto;
    border: 1px solid var(--border);
    background: var(--bg-primary);
    color: var(--text-secondary);
  }

  .picker-clear:hover {
    background: var(--bg-hover);
  }

  .picker-apply {
    border: 1px solid var(--accent);
    background: var(--accent);
    color: var(--on-accent);
  }

  .picker-apply:disabled {
    border-color: var(--border);
    background: var(--bg-secondary);
    color: var(--text-muted);
    cursor: not-allowed;
  }
</style>
