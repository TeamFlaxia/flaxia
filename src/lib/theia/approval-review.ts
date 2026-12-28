// Flaxia Theia approval card presentation helpers. Pure TypeScript (no DOM)
// so the structured review card bounds argument previews without touching
// the fail-closed approval gate.

export const APPROVAL_ARGS_MAX_CHARS = 320;

/**
 * Bound an approval argument preview for display. Whitespace at the ends is
 * trimmed, very long previews are truncated with a single ellipsis, and the
 * result is plain text (Svelte interpolates it escaped, never as HTML).
 */
export function summarizeApprovalArgs(argsPreview: string, maxChars = APPROVAL_ARGS_MAX_CHARS): string {
  const source = typeof argsPreview === 'string' ? argsPreview : String(argsPreview ?? '');
  const trimmed = source.trimEnd();
  if (!trimmed) return '';
  const limit = Math.max(1, Math.floor(maxChars));
  if (trimmed.length <= limit) return trimmed;
  const cut = Math.max(1, limit - 1);
  return `${trimmed.slice(0, cut).trimEnd()}…`;
}
