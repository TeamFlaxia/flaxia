// Theia Vault-backed BYOK credential store: validation, trimming, only the
// documented payload fields, invalid entries surfaced for deletion.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import type { TheiaProviderCredential } from '../src/lib/theia/types.ts';
import {
  createTheiaCredentialStore,
  THEIA_CREDENTIAL_KIND,
  type TheiaVaultPort,
} from '../src/lib/theia/vault-credentials.ts';

interface FakePort extends TheiaVaultPort {
  items: Map<string, unknown>;
  saved: Array<{ id: string; kind: string; value: unknown }>;
  removed: string[];
}

function createFakePort(initial: Record<string, unknown> = {}): FakePort {
  const items = new Map<string, unknown>(Object.entries(initial));
  const saved: Array<{ id: string; kind: string; value: unknown }> = [];
  const removed: string[] = [];
  let counter = 0;
  return {
    items,
    saved,
    removed,
    async list() {
      return [...items.entries()].map(([id, value]) => ({ id, value }));
    },
    async save(id, kind, value) {
      saved.push({ id, kind, value });
      items.set(id, value);
    },
    async remove(id) {
      removed.push(id);
      items.delete(id);
    },
    newId() {
      counter += 1;
      return `generated-${counter}`;
    },
  };
}

const validCredential = (overrides: Partial<TheiaProviderCredential> = {}): TheiaProviderCredential => ({
  provider: 'openrouter',
  apiKey: 'sk-secret',
  defaultModel: 'model-a',
  ...overrides,
});

describe('Theia credential store', () => {
  it('lists valid credentials and separates invalid payloads', async () => {
    const port = createFakePort({
      one: validCredential(),
      two: { provider: 'openrouter', apiKey: '   ' },
      three: { provider: 'unknown', apiKey: 'k' },
      four: validCredential({ provider: 'byom', apiKey: 'b', baseUrl: 'https://models.example/v1' }),
    });
    const store = createTheiaCredentialStore(port);
    const result = await store.list();
    assert.deepEqual(
      result.credentials.map((entry) => entry.id),
      ['one', 'four'],
    );
    assert.deepEqual(result.credentials[0].credential, validCredential());
    assert.deepEqual(result.invalidIds, ['two', 'three']);
  });

  it('skips a payload that is not a credential object', async () => {
    const port = createFakePort({ bad: 'not-an-object', worse: [1, 2] });
    const result = await createTheiaCredentialStore(port).list();
    assert.deepEqual(result.credentials, []);
    assert.deepEqual(result.invalidIds, ['bad', 'worse']);
  });

  it('merges unreadable vault ids into invalidIds when the port supports listSafe', async () => {
    const port = createFakePort({
      one: validCredential(),
      two: { provider: 'openrouter', apiKey: '   ' },
    });
    const store = createTheiaCredentialStore({
      ...port,
      async listSafe() {
        return {
          items: [...port.items.entries()].map(([id, value]) => ({ id, value })),
          unreadableIds: ['corrupt'],
        };
      },
    });
    const result = await store.list();
    assert.deepEqual(
      result.credentials.map((entry) => entry.id),
      ['one'],
    );
    assert.deepEqual(result.invalidIds, ['corrupt', 'two']);
  });

  it('trims and stores only the documented credential fields', async () => {
    const port = createFakePort();
    const store = createTheiaCredentialStore(port);
    const id = await store.save(null, {
      provider: 'byom',
      apiKey: '  key-1  ',
      baseUrl: '  https://models.example/v1  ',
      defaultModel: '  model-x  ',
      extra: 'drop-me',
    } as unknown as TheiaProviderCredential);
    assert.equal(id, 'generated-1');
    assert.equal(port.saved.length, 1);
    assert.deepEqual(port.saved[0], {
      id: 'generated-1',
      kind: THEIA_CREDENTIAL_KIND,
      value: {
        provider: 'byom',
        apiKey: 'key-1',
        baseUrl: 'https://models.example/v1',
        defaultModel: 'model-x',
      },
    });
  });

  it('validates on save and omits empty optional fields', async () => {
    const port = createFakePort();
    const store = createTheiaCredentialStore(port);
    await assert.rejects(() => store.save(null, { provider: 'openrouter', apiKey: '' }), /requires an apiKey/);
    await assert.rejects(() => store.save(null, { provider: 'openrouter', apiKey: 'Bearer   ' }), /requires an apiKey/);
    await assert.rejects(() => store.save(null, { provider: 'byom', apiKey: 'k' }), /require a baseUrl/);
    await assert.rejects(
      () => store.save(null, { provider: 'openrouter', apiKey: 'k', baseUrl: '' }),
      /baseUrl must not be empty/,
    );
    assert.equal(port.saved.length, 0);

    const id = await store.save('existing-id', { provider: 'openrouter', apiKey: ' k ' });
    assert.equal(id, 'existing-id');
    assert.deepEqual(port.saved[0].value, { provider: 'openrouter', apiKey: 'k' });
  });

  it('strips an accidentally pasted Authorization/Bearer prefix and quotes', async () => {
    const port = createFakePort();
    const store = createTheiaCredentialStore(port);
    const id = await store.save(null, {
      provider: 'commandcode',
      apiKey: ' Authorization: Bearer "user_abc123" ',
    });
    assert.equal(port.saved[0].id, id);
    assert.equal(port.saved[0].value.apiKey, 'user_abc123');
  });

  it('removes a credential by id', async () => {
    const port = createFakePort({ one: validCredential() });
    const store = createTheiaCredentialStore(port);
    await store.remove('one');
    assert.deepEqual(port.removed, ['one']);
    const result = await store.list();
    assert.deepEqual(result.credentials, []);
  });

  it('allowlists the credential kind in the Vault item type and route', async () => {
    const items = await readFile(new URL('../src/lib/vault/items.ts', import.meta.url), 'utf8');
    const route = await readFile(new URL('../functions/api/routes/vault.ts', import.meta.url), 'utf8');
    assert.match(items, /'theia_provider_credential'/);
    assert.match(route, /'theia_provider_credential'/);
  });
});
