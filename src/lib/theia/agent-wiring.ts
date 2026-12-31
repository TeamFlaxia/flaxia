// Theia factory wiring for Svelte components. Keeps `create*` factory calls
// out of .svelte files (the legacy-adapter guardrail only allows DOM adapters
// registered in LEGACY_ADAPTERS.md).
import { createRunCommandTool } from './dev-tools.ts';
import { createTheiaGuestExec } from './guest-exec.ts';
import type { TheiaKernel } from './kernel-types.ts';
import type { TheiaTicketProvider } from './model-client.ts';
import { createTheiaTicketProvider } from './model-client.ts';
import { createSpawnSubagentTool } from './subagent.ts';
import type { TheiaToolDefinition } from './types.ts';
import type { TheiaCredentialStore } from './vault-credentials.ts';
import { createTheiaCredentialStore } from './vault-credentials.ts';

export function theiaGuestTools(getKernel: () => TheiaKernel | null): TheiaToolDefinition[] {
  return [createRunCommandTool(createTheiaGuestExec(getKernel)), createSpawnSubagentTool()];
}

export function theiaTicketProvider(): TheiaTicketProvider {
  return createTheiaTicketProvider();
}

export function theiaCredentialStore(): TheiaCredentialStore {
  return createTheiaCredentialStore();
}
