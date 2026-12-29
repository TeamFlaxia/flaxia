import { asRecord } from './model-ticket.ts';
import type { TheiaUsage } from './types.ts';

function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function nestedCachedTokens(value: unknown): number | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  return finiteNonNegative(record.cached_tokens);
}

export function extractUsage(value: unknown): TheiaUsage | undefined {
  const record = asRecord(value);
  if (!record) return undefined;
  const usage: TheiaUsage = {};
  const inputTokens = finiteNonNegative(record.prompt_tokens) ?? finiteNonNegative(record.input_tokens);
  if (inputTokens !== undefined) usage.inputTokens = inputTokens;
  const outputTokens = finiteNonNegative(record.completion_tokens) ?? finiteNonNegative(record.output_tokens);
  if (outputTokens !== undefined) usage.outputTokens = outputTokens;
  const totalTokens = finiteNonNegative(record.total_tokens);
  if (totalTokens !== undefined) usage.totalTokens = totalTokens;
  const cachedInputTokens =
    nestedCachedTokens(record.prompt_tokens_details) ??
    nestedCachedTokens(record.input_tokens_details) ??
    finiteNonNegative(record.cached_tokens) ??
    finiteNonNegative(record.cache_read_input_tokens) ??
    finiteNonNegative(record.prompt_cache_hit_tokens);
  if (cachedInputTokens !== undefined) usage.cachedInputTokens = cachedInputTokens;
  return Object.keys(usage).length ? usage : undefined;
}
