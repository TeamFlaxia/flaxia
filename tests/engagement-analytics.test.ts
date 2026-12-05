// Integration test against a running dev:test worker (http://localhost:8788).
//
// Drives a real A/B experiment end-to-end with a unique user:
//   resetDb() → SRP registerUser → loginUser (cookie)
//   → POST /api/engagement/batch with control/variant events
//   → GET /api/me/analytics?range=7d and compare variant-level aggregates.
//
// NOTE: each response body is read exactly once; never read it inside an
// assert message before reading it again (Body unusable).
import assert from 'node:assert';
import { describe, it } from 'node:test';
import { BASE_URL, loginUser, registerUser, resetDb } from './helpers/setup.ts';

interface VariantSummary {
  variant: string;
  impressions: number;
  postDwellMs: number;
  revisits: number;
  likes: number;
  reloads: number;
}

interface AnalyticsResponse {
  range: string;
  days: number;
  variants: VariantSummary[];
}

interface BatchEvent {
  kind: string;
  targetId?: string;
  durationMs?: number;
  variant?: string;
}

describe('engagement analytics A/B (dev:test integration)', () => {
  it('records control/variant events and reports variant-level analytics', async () => {
    await resetDb();

    // Unique user per run; learnable usernames are 1-20 chars of [a-zA-Z0-9_].
    const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    const email = `engagement-${suffix}@test.com`;
    const username = `engagement${suffix}`.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20);
    const password = 'password123';

    const registered = await registerUser({
      email,
      password,
      username,
      display_name: `Engagement ${suffix}`,
    });
    const registeredBody = await registered.text();
    assert.ok(registered.ok, `register failed (${registered.status}): ${registeredBody}`);

    const { cookie } = await loginUser(email, password);
    assert.ok(cookie.length > 0, 'login should return a session cookie');

    // A/B payload: control vs variant.
    const events: BatchEvent[] = [];
    const push = (kind: string, variant: string, count: number, durationMs?: number) => {
      for (let i = 0; i < count; i++) {
        events.push({
          kind,
          variant,
          targetId: `post-${i}`,
          ...(durationMs !== undefined ? { durationMs } : {}),
        });
      }
    };
    push('post_view', 'control', 20, 1000); // 20 control views @ 1000ms
    push('post_view', 'variant', 20, 3000); // 20 variant views @ 3000ms
    push('revisit', 'control', 2);
    push('revisit', 'variant', 6);
    push('impression', 'control', 5);
    push('impression', 'variant', 5);

    const batch = await fetch(`${BASE_URL}/api/engagement/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ events }),
    });
    const batchBody = await batch.text();
    assert.ok(batch.ok, `engagement batch failed (${batch.status}): ${batchBody}`);

    const analyticsRes = await fetch(`${BASE_URL}/api/me/analytics?range=7d`, {
      headers: { Cookie: cookie },
    });
    const analyticsRaw = await analyticsRes.text();
    assert.ok(analyticsRes.ok, `analytics failed (${analyticsRes.status}): ${analyticsRaw}`);
    const analytics = JSON.parse(analyticsRaw) as AnalyticsResponse;

    const variants = analytics.variants ?? [];
    const control = variants.find((v) => v.variant === 'control');
    const variant = variants.find((v) => v.variant === 'variant');
    assert.ok(control, `variants should include control: ${analyticsRaw}`);
    assert.ok(variant, `variants should include variant: ${analyticsRaw}`);

    assert.ok(
      variant.postDwellMs > control.postDwellMs,
      `variant.postDwellMs (${variant.postDwellMs}) should exceed control.postDwellMs (${control.postDwellMs})`,
    );
    assert.ok(
      variant.revisits > control.revisits,
      `variant.revisits (${variant.revisits}) should exceed control.revisits (${control.revisits})`,
    );
  });
});
