// Theia approvals: fail-closed gate, always-ask action kinds, audit entries.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ALWAYS_ASK_KINDS, ApprovalGate, isAlwaysAskKind } from '../src/lib/theia/approvals.ts';
import type { TheiaApprovalDecision, TheiaApprovalRequest } from '../src/lib/theia/types.ts';

function request(overrides: Partial<TheiaApprovalRequest> = {}): TheiaApprovalRequest {
  return {
    id: 'apr-1',
    tool: 'run_command',
    actionKind: 'execute',
    summary: 'Run command',
    argsPreview: '{"command":"ls"}',
    contentHash: 'hash-1',
    ...overrides,
  };
}

describe('approval action kinds', () => {
  it('lists the always-ask kinds', () => {
    assert.deepEqual([...ALWAYS_ASK_KINDS].sort(), [
      'credential',
      'delete',
      'pay',
      'post',
      'security',
      'send',
      'share',
    ]);
    assert.equal(isAlwaysAskKind('delete'), true);
    assert.equal(isAlwaysAskKind('write'), false);
    assert.equal(isAlwaysAskKind('read'), false);
  });
});

describe('ApprovalGate', () => {
  it('never asks for read-only actions', async () => {
    let called = 0;
    const gate = new ApprovalGate(() => {
      called += 1;
      return 'deny';
    });
    const outcome = await gate.decide(request({ actionKind: 'read' }));
    assert.equal(outcome.decision, 'allow-once');
    assert.equal(outcome.asked, false);
    assert.equal(outcome.cached, false);
    assert.equal(outcome.reason, 'read-only');
    assert.equal(called, 0);
  });

  it('fails closed without a handler or on handler failure/undefined', async () => {
    const noHandler = new ApprovalGate();
    const denied = await noHandler.decide(request());
    assert.equal(denied.decision, 'deny');
    assert.equal(denied.asked, false);
    assert.equal(denied.reason, 'no-handler');

    const throwing = new ApprovalGate(() => {
      throw new Error('ui unavailable');
    });
    const failed = await throwing.decide(request());
    assert.equal(failed.decision, 'deny');
    assert.equal(failed.asked, true);
    assert.equal(failed.reason, 'handler-error');

    const undefinedAnswer = new ApprovalGate(() => undefined);
    const undef = await undefinedAnswer.decide(request());
    assert.equal(undef.decision, 'deny');
    assert.equal(undef.asked, true);
    assert.equal(undef.reason, 'handler-undefined');
  });

  it('asks every time for allow-once', async () => {
    let calls = 0;
    let answer: TheiaApprovalDecision = 'allow-once';
    const gate = new ApprovalGate(() => {
      calls += 1;
      return answer;
    });
    const first = await gate.decide(request());
    const second = await gate.decide(request());
    assert.equal(first.decision, 'allow-once');
    assert.equal(second.decision, 'allow-once');
    assert.equal(first.cached, false);
    assert.equal(calls, 2);
    answer = 'deny';
    const third = await gate.decide(request());
    assert.equal(third.decision, 'deny');
  });

  it('caches allow-conversation for the same tool/action kind/content hash', async () => {
    let calls = 0;
    const gate = new ApprovalGate(() => {
      calls += 1;
      return 'allow-conversation';
    });
    const first = await gate.decide(request());
    assert.equal(first.decision, 'allow-conversation');
    assert.equal(first.asked, true);
    const second = await gate.decide(request());
    assert.equal(second.decision, 'allow-conversation');
    assert.equal(second.asked, false);
    assert.equal(second.cached, true);
    assert.equal(calls, 1);
    const changed = await gate.decide(request({ contentHash: 'hash-2' }));
    assert.equal(changed.asked, true);
    assert.equal(calls, 2);
    gate.resetConversation();
    await gate.decide(request());
    assert.equal(calls, 3);
  });

  it('caches allow-always until resetAll', async () => {
    let calls = 0;
    const gate = new ApprovalGate(() => {
      calls += 1;
      return 'allow-always';
    });
    await gate.decide(request());
    const cached = await gate.decide(request());
    assert.equal(cached.decision, 'allow-always');
    assert.equal(cached.cached, true);
    assert.equal(calls, 1);
    gate.resetAll();
    await gate.decide(request());
    assert.equal(calls, 2);
  });

  it('never caches always-ask kinds even with allow-always', async () => {
    for (const kind of ALWAYS_ASK_KINDS) {
      let calls = 0;
      const gate = new ApprovalGate(() => {
        calls += 1;
        return 'allow-always';
      });
      const first = await gate.decide(request({ actionKind: kind }));
      assert.equal(first.decision, 'allow-once', `${kind} must collapse to a one-time allow`);
      assert.equal(first.asked, true);
      assert.equal(first.cached, false);
      assert.equal(first.reason, 'always-ask');
      const second = await gate.decide(request({ actionKind: kind }));
      assert.equal(second.asked, true, `${kind} must ask again`);
      assert.equal(calls, 2);
    }
  });

  it('records audit-friendly decisions', async () => {
    const gate = new ApprovalGate(() => 'allow-once', { now: () => 42 });
    await gate.decide(request());
    await gate.decide(request({ actionKind: 'read' }));
    const audit = gate.audit;
    assert.equal(audit.length, 2);
    assert.equal(audit[0].at, 42);
    assert.equal(audit[0].decision, 'allow-once');
    assert.equal(audit[0].request.tool, 'run_command');
    assert.equal(audit[1].reason, 'read-only');
    audit[0].request.tool = 'mutated';
    assert.equal(gate.audit[0].request.tool, 'run_command');
  });
});
