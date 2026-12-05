import { type CrowdWebhookEvent, extractCallbackOutput } from '@flaxia/sdk';
import { type BanditPrior, parseBanditConfig } from './linucb.ts';

/**
 * Output of Crowd's `POST /federated/aggregate`. The orchestrator already
 * averaged the per-node deltas; Flaxia only validates the shape and publishes
 * the new theta to the KV slot the recommender reads on its next request.
 */
export interface FederatedAggregateOutput {
  kind: 'federated-aggregate' | 'federated-update';
  round: number;
  modelVersion: string;
  priorFingerprint: string;
  sampleCount: number;
  theta: number[];
  durationMs: number;
}

export function isFederatedAggregateOutput(value: unknown): value is FederatedAggregateOutput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const body = value as Record<string, unknown>;
  if (body.kind !== 'federated-aggregate' && body.kind !== 'federated-update') return false;
  if (!Number.isSafeInteger(body.round) || Number(body.round) < 0) return false;
  if (typeof body.modelVersion !== 'string' || !body.modelVersion) return false;
  if (typeof body.priorFingerprint !== 'string') return false;
  if (!Number.isSafeInteger(body.sampleCount) || Number(body.sampleCount) < 1) return false;
  if (!Array.isArray(body.theta) || body.theta.length === 0) return false;
  return body.theta.every((item) => typeof item === 'number' && Number.isFinite(item));
}

/**
 * Publish an aggregated theta into `arcade:bandit:prior`. Returns false when
 * the deployment has no KV binding, the config is missing, or the vector does
 * not match the projection the recommender is using.
 */
export async function applyFederatedAggregate(
  env: { CACHE?: KVNamespace },
  output: FederatedAggregateOutput,
): Promise<boolean> {
  if (!env.CACHE) return false;

  const config = parseBanditConfig(await env.CACHE.get('arcade:bandit:config'));
  if (output.theta.length !== config.dim) return false;

  const prior: BanditPrior = {
    v: 1,
    dim: config.dim,
    seed: config.seed,
    srcDim: config.srcDim,
    theta: output.theta,
    lambda0: Math.max(config.lambda, 1e-6),
    trainedAt: new Date().toISOString(),
    records: output.sampleCount,
  };

  await env.CACHE.put('arcade:bandit:prior', JSON.stringify(prior));
  return true;
}

/** Apply a `?type=federated-update` callback when it carries an aggregate. */
export async function handleFederatedWebhook(event: CrowdWebhookEvent, env: { CACHE?: KVNamespace }): Promise<void> {
  const output = extractCallbackOutput(event);
  if (isFederatedAggregateOutput(output)) await applyFederatedAggregate(env, output);
}
