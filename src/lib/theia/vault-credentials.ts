// Flaxia Theia BYOK provider credentials stored encrypted in the Personal
// Vault (docs/theia.md §7). One Vault item per provider connection, kind
// `theia_provider_credential`. Keys never leave the browser except per-request
// to the Wisp LLM forwarder and are never logged.
import { deleteVaultItem, listVaultItems, listVaultItemsSafe, newVaultItemId, saveVaultItem } from '../vault/items.ts';
import { normalizeTheiaApiKey, validateTheiaCredential } from './models.ts';
import type { TheiaProviderCredential } from './types.ts';

export const THEIA_CREDENTIAL_KIND = 'theia_provider_credential' as const;

export interface TheiaVaultPort {
  list(kind: typeof THEIA_CREDENTIAL_KIND): Promise<Array<{ id: string; value: unknown }>>;
  listSafe?(
    kind: typeof THEIA_CREDENTIAL_KIND,
  ): Promise<{ items: Array<{ id: string; value: unknown }>; unreadableIds: string[] }>;
  save(id: string, kind: typeof THEIA_CREDENTIAL_KIND, value: TheiaProviderCredential): Promise<void>;
  remove(id: string): Promise<void>;
  newId(): string;
}

export interface TheiaCredentialEntry {
  id: string;
  credential: TheiaProviderCredential;
}

export interface TheiaCredentialList {
  credentials: TheiaCredentialEntry[];
  invalidIds: string[];
}

export interface TheiaCredentialStore {
  list(): Promise<TheiaCredentialList>;
  save(id: string | null, credential: TheiaProviderCredential): Promise<string>;
  remove(id: string): Promise<void>;
}

function defaultVaultPort(): TheiaVaultPort {
  return {
    list: (kind) => listVaultItems<unknown>(kind),
    listSafe: (kind) => listVaultItemsSafe<unknown>(kind),
    save: (id, kind, value) => saveVaultItem(id, kind, value),
    remove: (id) => deleteVaultItem(id),
    newId: () => newVaultItemId(),
  };
}

/** Keep only the documented payload fields, trimming user-supplied text. */
function cleanCredential(credential: TheiaProviderCredential): TheiaProviderCredential {
  const cleaned: TheiaProviderCredential = {
    provider: credential.provider,
    apiKey: normalizeTheiaApiKey(credential.apiKey),
  };
  const baseUrl = credential.baseUrl?.trim();
  if (baseUrl) cleaned.baseUrl = baseUrl;
  const defaultModel = credential.defaultModel?.trim();
  if (defaultModel) cleaned.defaultModel = defaultModel;
  return cleaned;
}

export function createTheiaCredentialStore(port: TheiaVaultPort = defaultVaultPort()): TheiaCredentialStore {
  return {
    async list(): Promise<TheiaCredentialList> {
      const listed = port.listSafe
        ? await port.listSafe(THEIA_CREDENTIAL_KIND)
        : { items: await port.list(THEIA_CREDENTIAL_KIND), unreadableIds: [] };
      const credentials: TheiaCredentialEntry[] = [];
      const invalidIds: string[] = [...listed.unreadableIds];
      for (const item of listed.items) {
        const errors = validateTheiaCredential(item.value);
        if (errors.length) {
          invalidIds.push(item.id);
          continue;
        }
        credentials.push({
          id: item.id,
          credential: cleanCredential(item.value as TheiaProviderCredential),
        });
      }
      return { credentials, invalidIds };
    },

    async save(id: string | null, credential: TheiaProviderCredential): Promise<string> {
      const errors = validateTheiaCredential(credential);
      if (errors.length) throw new Error(errors.join('; '));
      const cleaned = cleanCredential(credential);
      const targetId = id ?? port.newId();
      await port.save(targetId, THEIA_CREDENTIAL_KIND, cleaned);
      return targetId;
    },

    async remove(id: string): Promise<void> {
      await port.remove(id);
    },
  };
}
