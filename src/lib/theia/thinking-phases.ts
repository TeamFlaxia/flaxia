// Pure phase resolver for the Theia thinking loader. Translates the current
// transcript state into localised phase specs without adding agent events.
import type { TheiaTranscriptEntry } from './chat-transcript.ts';

export interface TheiaThinkingPhaseSpec {
  key: string;
  params?: Record<string, string>;
}

export function resolveThinkingPhases(entries: readonly TheiaTranscriptEntry[]): TheiaThinkingPhaseSpec[] {
  let pending: TheiaTranscriptEntry | undefined;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i];
    if (entry.role === 'tool' && entry.status === 'pending') {
      pending = entry;
      break;
    }
  }
  const phases: TheiaThinkingPhaseSpec[] = [];
  if (pending) {
    const tool = pending.text.trim();
    phases.push(tool ? { key: 'theia.running_tool_name', params: { tool } } : { key: 'theia.running_tool' });
  }
  phases.push({ key: 'theia.thinking_phase' }, { key: 'theia.working_phase' });
  return phases;
}
