// Phase specs driving the Theia thinking loader.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { TheiaTranscriptEntry } from '../src/lib/theia/chat-transcript.ts';
import { resolveThinkingPhases } from '../src/lib/theia/thinking-phases.ts';

describe('resolveThinkingPhases', () => {
  it('shows thinking and working while no tool is pending', () => {
    assert.deepEqual(resolveThinkingPhases([]), [{ key: 'theia.thinking_phase' }, { key: 'theia.working_phase' }]);
  });

  it('puts the pending tool first, using its name when present', () => {
    const entries: TheiaTranscriptEntry[] = [
      { key: '1', role: 'tool', labelKey: 'theia.tool', text: 'run_command', status: 'pending' },
      { key: '2', role: 'tool', labelKey: 'theia.tool', text: 'old', status: 'ok' },
    ];
    assert.deepEqual(resolveThinkingPhases(entries), [
      { key: 'theia.running_tool_name', params: { tool: 'run_command' } },
      { key: 'theia.thinking_phase' },
      { key: 'theia.working_phase' },
    ]);
  });

  it('falls back to the generic running label for an unnamed pending tool', () => {
    const entries: TheiaTranscriptEntry[] = [
      { key: '1', role: 'tool', labelKey: 'theia.tool', text: '  ', status: 'pending' },
    ];
    assert.deepEqual(resolveThinkingPhases(entries), [
      { key: 'theia.running_tool' },
      { key: 'theia.thinking_phase' },
      { key: 'theia.working_phase' },
    ]);
  });
});
