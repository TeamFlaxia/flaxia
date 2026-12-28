import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildTheiaActivity, buildTheiaAuditTimeline, filterTheiaActivityEntries } from '../src/lib/theia/activity.ts';
import { SessionLog } from '../src/lib/theia/events.ts';

describe('Theia activity helpers', () => {
  it('marks pending approvals as needing review and filters them', () => {
    const log = new SessionLog({ now: () => 1000 });
    log.append({ type: 'turn/start', turnId: 't1' });
    log.append({
      type: 'approval/asked',
      approvalId: 'a1',
      tool: 'guest.exe',
      actionKind: 'write',
      summary: 'Write a file',
      argsPreview: '{"path":"x"}',
      contentHash: 'h1',
    });

    const { entries, summary } = buildTheiaActivity(log.events);
    assert.equal(summary.approvals, 1);
    assert.equal(summary.needsReview, 1);

    const approval = entries.find((entry) => entry.kind === 'approval');
    assert.ok(approval);
    assert.equal(approval.statusKey, 'theia.activity_awaiting_review');
    assert.equal(approval.tone, 'warning');
    assert.equal(approval.needsReview, true);
    assert.match(approval.title, /guest\.exe/);

    assert.equal(filterTheiaActivityEntries(entries, 'all').length, entries.length);
    const review = filterTheiaActivityEntries(entries, 'needs-review');
    assert.equal(review.length, 1);
    assert.equal(review[0]?.key, approval.key);
    assert.equal(filterTheiaActivityEntries(entries, 'needs-review')[0]?.needsReview, true);
  });

  it('clears needs-review once decided and applies success/error tones', () => {
    const allowed = new SessionLog({ now: () => 2000 });
    allowed.append({
      type: 'approval/asked',
      approvalId: 'a1',
      tool: 'guest.exe',
      actionKind: 'write',
      summary: 'Write a file',
      argsPreview: '{}',
      contentHash: 'h1',
    });
    allowed.append({ type: 'approval/decided', approvalId: 'a1', decision: 'allow-once', cached: true });

    const allowedActivity = buildTheiaActivity(allowed.events);
    const allowedEntry = allowedActivity.entries.find((entry) => entry.kind === 'approval');
    assert.ok(allowedEntry);
    assert.equal(allowedEntry.needsReview, false);
    assert.equal(allowedEntry.tone, 'success');
    assert.equal(allowedEntry.statusKey, 'theia.activity_decision_allow_once');
    assert.equal(allowedEntry.cached, true);
    assert.equal(allowedActivity.summary.needsReview, 0);
    assert.deepEqual(filterTheiaActivityEntries(allowedActivity.entries, 'needs-review'), []);

    const denied = new SessionLog({ now: () => 3000 });
    denied.append({
      type: 'approval/asked',
      approvalId: 'a2',
      tool: 'guest.exe',
      actionKind: 'delete',
      summary: 'Delete a file',
      argsPreview: '{}',
      contentHash: 'h2',
    });
    denied.append({ type: 'approval/decided', approvalId: 'a2', decision: 'deny' });

    const deniedActivity = buildTheiaActivity(denied.events);
    const deniedEntry = deniedActivity.entries.find((entry) => entry.kind === 'approval');
    assert.ok(deniedEntry);
    assert.equal(deniedEntry.tone, 'danger');
    assert.equal(deniedEntry.isError, true);
    assert.equal(deniedActivity.summary.errors, 1);
    assert.equal(deniedActivity.summary.needsReview, 0);
  });

  it('builds a readable receipts/audit timeline with tool, decision, time and cache flag', () => {
    const log = new SessionLog({ now: () => 5000 });
    log.append({
      type: 'approval/asked',
      approvalId: 'a1',
      tool: 'guest.exe',
      actionKind: 'execute',
      summary: 'Run a command',
      argsPreview: '{}',
      contentHash: 'h1',
    });
    log.append({ type: 'receipt', operationId: 'op-9', tool: 'guest.exe', argsHash: 'h1', status: 'failed' });
    log.append({ type: 'approval/decided', approvalId: 'a1', decision: 'allow-once', cached: true });

    const timeline = buildTheiaAuditTimeline(log.events);
    assert.equal(timeline.length, 2);

    const receipt = timeline[0];
    assert.ok(receipt);
    assert.equal(receipt.kind, 'receipt');
    assert.equal(receipt.tool, 'guest.exe');
    assert.equal(receipt.operationId, 'op-9');
    assert.equal(receipt.statusKey, 'theia.activity_receipt_failed');
    assert.equal(receipt.tone, 'danger');
    assert.equal(receipt.isError, true);
    assert.equal(receipt.at, 5000);

    const decision = timeline[1];
    assert.ok(decision);
    assert.equal(decision.kind, 'approval');
    assert.equal(decision.tool, 'guest.exe');
    assert.equal(decision.decision, 'allow-once');
    assert.equal(decision.statusKey, 'theia.activity_decision_allow_once');
    assert.equal(decision.tone, 'success');
    assert.equal(decision.cached, true);
    assert.equal(decision.at, 5000);
  });
});
