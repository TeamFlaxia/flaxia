// Theia provider presets and forwarder URL/credential helpers (no network).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildTheiaLlmUrl,
  getTheiaProvider,
  isTheiaProviderId,
  normalizeTheiaApiKey,
  normalizeTheiaBaseUrl,
  THEIA_PROVIDER_PRESETS,
  validateTheiaCredential,
} from '../src/lib/theia/models.ts';

describe('provider presets', () => {
  it('exposes the four experimental forwarder providers', () => {
    assert.deepEqual(
      THEIA_PROVIDER_PRESETS.map((preset) => preset.id),
      ['opencode-go', 'commandcode', 'openrouter', 'byom'],
    );
    for (const preset of THEIA_PROVIDER_PRESETS) {
      assert.equal(preset.experimental, true);
      assert.equal(preset.forwarderPath, `/llm/${preset.id}`);
      assert.ok(preset.label.length > 0);
    }
    assert.equal(getTheiaProvider('opencode-go').upstreamBaseUrl, 'https://opencode.ai/inference/go');
    assert.equal(getTheiaProvider('commandcode').upstreamBaseUrl, 'https://api.commandcode.ai/provider/v1');
    assert.equal(getTheiaProvider('openrouter').upstreamBaseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(getTheiaProvider('byom').upstreamBaseUrl, null);
    assert.equal(getTheiaProvider('byom').requiresBaseUrl, true);
    assert.equal(getTheiaProvider('opencode-go').sessionHeader, 'x-opencode-session');
    assert.equal(getTheiaProvider('commandcode').sessionHeader, 'CommandCode-Session-Id');
    assert.equal(isTheiaProviderId('openrouter'), true);
    assert.equal(isTheiaProviderId('nope'), false);
  });

  it('normalizes pasted API keys and rejects placeholders only', () => {
    assert.equal(normalizeTheiaApiKey('  user_abc123  '), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('Bearer user_abc123'), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('Authorization: Bearer user_abc123'), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('"Bearer user_abc123"'), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('`user_abc123`'), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('\u200Buser_abc123\uFEFF'), 'user_abc123');
    assert.equal(normalizeTheiaApiKey('Bearer   '), '');
    assert.match(
      validateTheiaCredential({ provider: 'commandcode', apiKey: 'Bearer  ' }).join(';'),
      /requires an apiKey/,
    );
  });

  it('builds the per-provider LLM base URL', () => {
    const preset = getTheiaProvider('opencode-go');
    assert.equal(preset.llmBaseUrl('https://wisp.flaxia.app'), 'https://wisp.flaxia.app/llm/opencode-go');
    assert.equal(preset.llmBaseUrl('https://wisp.flaxia.app/'), 'https://wisp.flaxia.app/llm/opencode-go');
    assert.equal(getTheiaProvider('byom').llmBaseUrl('https://wisp.flaxia.app'), 'https://wisp.flaxia.app/llm/byom');
  });
});

describe('buildTheiaLlmUrl', () => {
  it('joins the forwarder base, provider segment, path and query', () => {
    assert.equal(
      buildTheiaLlmUrl('https://wisp.flaxia.app', 'openrouter', 'chat/completions'),
      'https://wisp.flaxia.app/llm/openrouter/chat/completions',
    );
    assert.equal(
      buildTheiaLlmUrl('https://wisp.flaxia.app/', 'commandcode', '/v1/chat/completions'),
      'https://wisp.flaxia.app/llm/commandcode/v1/chat/completions',
    );
    assert.equal(
      buildTheiaLlmUrl('https://wisp.flaxia.app', 'opencode-go', 'openai/v1/chat/completions', 'stream=true'),
      'https://wisp.flaxia.app/llm/opencode-go/openai/v1/chat/completions?stream=true',
    );
    assert.equal(
      buildTheiaLlmUrl('https://wisp.flaxia.app', 'openrouter', 'models', { limit: '5' }),
      'https://wisp.flaxia.app/llm/openrouter/models?limit=5',
    );
  });

  it('rejects absolute paths, unknown providers and invalid bases', () => {
    assert.throws(
      () => buildTheiaLlmUrl('https://wisp.flaxia.app', 'openrouter', 'https://evil.example/x'),
      /must be relative/,
    );
    assert.throws(
      () => buildTheiaLlmUrl('https://wisp.flaxia.app', 'openrouter', '//evil.example/x'),
      /must be relative/,
    );
    assert.throws(
      () => buildTheiaLlmUrl('https://wisp.flaxia.app', 'nope' as never, 'chat/completions'),
      /Unknown Theia provider/,
    );
    assert.throws(() => normalizeTheiaBaseUrl('ftp://wisp.flaxia.app'), /must be http/);
    assert.throws(() => normalizeTheiaBaseUrl(''), /required/);
  });
});

describe('validateTheiaCredential', () => {
  it('accepts a valid credential payload', () => {
    assert.deepEqual(validateTheiaCredential({ provider: 'openrouter', apiKey: 'sk-test' }), []);
    assert.deepEqual(
      validateTheiaCredential({
        provider: 'byom',
        apiKey: 'local-key',
        baseUrl: 'https://models.example/v1',
        defaultModel: 'my-model',
      }),
      [],
    );
  });

  it('rejects missing keys, bad providers, bad base URLs and empty models', () => {
    assert.match(validateTheiaCredential({ provider: 'openrouter', apiKey: ' ' }).join(';'), /requires an apiKey/);
    assert.match(validateTheiaCredential({ provider: 'unknown', apiKey: 'k' }).join(';'), /Unknown Theia provider/);
    assert.match(validateTheiaCredential({ provider: 'byom', apiKey: 'k' }).join(';'), /require a baseUrl/);
    assert.match(
      validateTheiaCredential({ provider: 'openrouter', apiKey: 'k', baseUrl: 'ftp://example' }).join(';'),
      /http/,
    );
    assert.match(
      validateTheiaCredential({ provider: 'openrouter', apiKey: 'k', defaultModel: ' ' }).join(';'),
      /defaultModel/,
    );
    assert.match(validateTheiaCredential('bad').join(';'), /must be an object/);
  });
});
