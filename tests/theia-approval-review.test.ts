import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { APPROVAL_ARGS_MAX_CHARS, summarizeApprovalArgs } from '../src/lib/theia/approval-review.ts';

describe('Theia approval review helpers', () => {
  it('keeps short argument previews unchanged apart from trailing whitespace', () => {
    assert.equal(summarizeApprovalArgs('{"path":"notes.txt"}'), '{"path":"notes.txt"}');
    assert.equal(summarizeApprovalArgs('{"path":"notes.txt"}\n\n'), '{"path":"notes.txt"}');
    assert.equal(summarizeApprovalArgs(''), '');
    assert.equal(summarizeApprovalArgs('   '), '');
  });

  it('bounds long argument previews with an ellipsis', () => {
    const long = `{"path":"${'a'.repeat(1000)}"}`;
    const bounded = summarizeApprovalArgs(long);
    assert.ok(bounded.length <= APPROVAL_ARGS_MAX_CHARS);
    assert.ok(bounded.endsWith('…'));

    const custom = summarizeApprovalArgs(long, 24);
    assert.ok(custom.length <= 24);
    assert.ok(custom.endsWith('…'));
  });

  it('escapes nothing itself but keeps markup as plain text', () => {
    const preview = '<script>alert(1)</script>';
    assert.equal(summarizeApprovalArgs(preview), preview);
  });
});
