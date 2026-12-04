import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type BillingDbEnv, getUserPlan } from '../functions/lib/billing.ts';
import type { Db, DbStatement } from '../functions/lib/ports/index.ts';
import {
  canUsePostColors,
  hasPlusRole,
  isPlusUser,
  MAX_MEDIA_ATTACHMENTS_PLUS,
  maxMediaAttachmentsForUser,
  PLUS_GRANTED_ROLES,
} from '../shared/entitlements.ts';

describe('Flaxia+ role grants', () => {
  it('grants Flaxia+ specially to admins', () => {
    assert.ok(PLUS_GRANTED_ROLES.includes('admin'));
    assert.equal(hasPlusRole({ role: 'admin' }), true);
    assert.equal(isPlusUser({ role: 'admin', badge_type: null }), true);
    assert.equal(canUsePostColors({ role: 'admin', badge_type: null }), true);
    assert.equal(maxMediaAttachmentsForUser({ role: 'admin', badge_type: null }), MAX_MEDIA_ATTACHMENTS_PLUS);
  });

  it('keeps reviewer grant and ignores ordinary users', () => {
    assert.equal(hasPlusRole({ role: 'reviewer' }), true);
    assert.equal(hasPlusRole({ role: 'user' }), false);
    assert.equal(hasPlusRole({ role: null }), false);
    assert.equal(hasPlusRole(null), false);
    assert.equal(isPlusUser({ role: 'user', badge_type: null }), false);
    assert.equal(canUsePostColors({ role: 'user', badge_type: null }), false);
  });

  it('still treats an active Flaxia+ badge as plus', () => {
    assert.equal(isPlusUser({ role: 'user', badge_type: 'flaxia_plus' }), true);
    assert.equal(canUsePostColors({ role: 'user', badge_type: 'flaxia_plus' }), true);
  });
});

function singleRowDb(row: Record<string, unknown> | null): Db {
  let calls = 0;
  const statement = {
    bind(..._values: unknown[]) {
      return statement;
    },
    async first<T>(): Promise<T | null> {
      calls += 1;
      // First query reads the user row; later queries (subscriptions, customer
      // id) find nothing.
      return (calls === 1 ? (row ?? null) : null) as T | null;
    },
    async run() {
      return { results: [], success: true };
    },
    async all() {
      return { results: [], success: true };
    },
    async raw() {
      return [];
    },
  } as DbStatement;
  return {
    prepare(_query: string) {
      return statement;
    },
    async batch() {
      return [];
    },
    async exec() {
      return { count: 0, duration: 0 };
    },
  };
}

describe('getUserPlan admin Flaxia+ grant', () => {
  it('returns active Flaxia+ for admins without a subscription', async () => {
    const env: BillingDbEnv = { DB: singleRowDb({ role: 'admin', username: 'root' }) };
    const plan = await getUserPlan(env, 'user-id');
    assert.equal(plan.planId, 'flaxia_plus');
    assert.equal(plan.planName, 'Flaxia+');
    assert.equal(plan.status, 'active');
    assert.equal(plan.isActive, true);
    assert.equal(plan.currentPeriodEnd, null);
  });

  it('grants Flaxia+ to usernames in ADMIN_USERNAMES bootstrap', async () => {
    const env: BillingDbEnv = {
      DB: singleRowDb({ role: 'user', username: 'bootstrap-admin' }),
      ADMIN_USERNAMES: 'bootstrap-admin',
    };
    const plan = await getUserPlan(env, 'user-id');
    assert.equal(plan.isActive, true);
    assert.equal(plan.planId, 'flaxia_plus');
  });

  it('does not grant Flaxia+ to ordinary users', async () => {
    const env: BillingDbEnv = { DB: singleRowDb({ role: 'user', username: 'alice' }) };
    // subscription query returns no row; fall back to empty plan.
    const plan = await getUserPlan(env, 'user-id');
    assert.equal(plan.isActive, false);
    assert.equal(plan.planId, null);
  });
});
