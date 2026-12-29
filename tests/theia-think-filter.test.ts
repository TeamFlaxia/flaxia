// <think>…</think> stream filter: removes inline reasoning blocks, tolerates
// tags split across chunks, preserves visible text and drops unclosed blocks.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createTheiaThinkFilter } from '../src/lib/theia/think-filter.ts';

describe('Theia think filter', () => {
  it('removes think blocks and keeps visible text', () => {
    const filter = createTheiaThinkFilter();
    assert.equal(filter.push('<think>secret reasoning</think>Hello'), 'Hello');
    assert.equal(filter.flush(), '');
  });

  it('handles tags and content split across chunks', () => {
    const filter = createTheiaThinkFilter();
    const chunks = ['<thi', 'nk>hid', 'den</thi', 'nk>Wel', 'come <', 'think>more</think>!'];
    let out = '';
    for (const chunk of chunks) out += filter.push(chunk);
    out += filter.flush();
    assert.equal(out, 'Welcome !');
  });

  it('drops an unclosed think block at flush but keeps ordinary partial text', () => {
    const filter = createTheiaThinkFilter();
    assert.equal(filter.push('a < b'), 'a < b');
    const unclosed = createTheiaThinkFilter();
    assert.equal(unclosed.push('visible<think>hidden'), 'visible');
    assert.equal(unclosed.flush(), '');
  });

  it('supports case and extra whitespace in tags and multiple blocks', () => {
    const filter = createTheiaThinkFilter();
    assert.equal(filter.push('A< THINK >one</think >B<think>two</think>C'), 'ABC');
  });
});
