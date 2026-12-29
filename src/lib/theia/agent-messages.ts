// Flaxia Theia model-message assembly from the event-sourced session log.
// Keeping this out of agent.ts keeps the agent loop file under the size guard.
import type { SessionLog, TheiaDerivedMessage } from './events.ts';
import type { TheiaChatMessage } from './model-client.ts';

function stringifyArgs(args: unknown): string {
  try {
    const json = JSON.stringify(args ?? {});
    if (typeof json === 'string') return json;
  } catch {
    // Fall through to the empty object the model can still understand.
  }
  return '{}';
}

function stringifyOutput(output: unknown): string {
  try {
    const json = JSON.stringify(output ?? null);
    if (typeof json === 'string') return json;
  } catch {
    // A circular or otherwise unserializable output is reported as an error.
  }
  return JSON.stringify({ error: 'Unserializable tool output' });
}

export function buildTheiaModelMessages(sessionLog: Pick<SessionLog, 'deriveMessages'>): TheiaChatMessage[] {
  const messages: TheiaChatMessage[] = [];
  for (const message of sessionLog.deriveMessages() as TheiaDerivedMessage[]) {
    if (message.role === 'system') {
      messages.push({ role: 'system', content: message.content });
      continue;
    }
    if (message.role === 'user') {
      messages.push({ role: 'user', content: message.content });
      continue;
    }
    if (message.role === 'assistant') {
      const assistant: TheiaChatMessage = { role: 'assistant', content: message.content || null };
      if (message.toolCalls?.length) {
        assistant.tool_calls = message.toolCalls.map((call) => ({
          id: call.callId,
          type: 'function' as const,
          function: { name: call.tool, arguments: stringifyArgs(call.args) },
        }));
      }
      messages.push(assistant);
      continue;
    }
    messages.push({
      role: 'tool',
      tool_call_id: message.callId,
      content: stringifyOutput(message.output),
    });
  }
  return messages;
}
