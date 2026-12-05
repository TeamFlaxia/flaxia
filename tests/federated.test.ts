import assert from 'node:assert';
import { describe, it } from 'node:test';
import {
  applyFederatedAggregate,
  handleFederatedWebhook,
  isFederatedAggregateOutput,
} from '../functions/lib/federated.ts';

function fakeCache() {
  const store = new Map<string, string>();
  return {
    store,
    binding: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    } as unknown as KVNamespace,
  };
}

function aggregate(theta: number[] = new Array(64).fill(0.1)) {
  return {
    kind: 'federated-aggregate' as const,
    round: 4,
    modelVersion: 'dwell-v1',
    priorFingerprint: 'fingerprint',
    sampleCount: 42,
    theta,
    durationMs: 3,
  };
}

describe('federated prior reflection', () => {
  it('writes the aggregated theta to arcade:bandit:prior', async () => {
    const cache = fakeCache();
    const ok = await applyFederatedAggregate({ CACHE: cache.binding }, aggregate());
    assert.equal(ok, true);

    const raw = cache.store.get('arcade:bandit:prior');
    assert.ok(raw);
    const prior = JSON.parse(raw) as { theta: number[]; records: number; dim: number };
    assert.equal(prior.dim, 64);
    assert.equal(prior.records, 42);
    assert.equal(prior.theta.length, 64);
    assert.equal(prior.theta[0], 0.1);
  });

  it('rejects a theta that does not match the configured dimension', async () => {
    const cache = fakeCache();
    const ok = await applyFederatedAggregate({ CACHE: cache.binding }, aggregate([0.1, 0.2]));
    assert.equal(ok, false);
    assert.equal(cache.store.has('arcade:bandit:prior'), false);
  });

  it('handleFederatedWebhook applies a Crowd callback aggregate to arcade:bandit:prior', async () => {
    const cache = fakeCache();
    await handleFederatedWebhook(
      { taskId: 't', status: 'done', result: { output: aggregate() } },
      { CACHE: cache.binding },
    );

    const raw = cache.store.get('arcade:bandit:prior');
    assert.ok(raw);
    const prior = JSON.parse(raw) as { theta: number[]; records: number; dim: number };
    assert.equal(prior.theta[0], 0.1);
  });

  it('handleFederatedWebhook writes nothing for an invalid output', async () => {
    const cache = fakeCache();
    await handleFederatedWebhook(
      { taskId: 't', status: 'done', result: { output: { ...aggregate(), theta: ['nope'] } } },
      { CACHE: cache.binding },
    );

    assert.equal(cache.store.has('arcade:bandit:prior'), false);
    assert.equal(cache.store.size, 0);
  });

  it('validates the aggregate envelope', () => {
    assert.equal(isFederatedAggregateOutput(aggregate()), true);
    assert.equal(isFederatedAggregateOutput({ ...aggregate(), theta: ['nope'] }), false);
    assert.equal(isFederatedAggregateOutput({ ...aggregate(), sampleCount: 0 }), false);
  });
});
