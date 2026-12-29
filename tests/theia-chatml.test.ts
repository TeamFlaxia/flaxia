// ChatML parsing for Theia chat messages: role-labelled segments, streaming-safe
// incomplete turns, hidden special tokens, and a plain-text fallback for
// messages without ChatML markers.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chatMlPlainText, parseChatMl } from '../src/lib/theia/chatml.ts';

const TOKEN_RE = /<\|(?:im_start|im_end|im_sep|endoftext)\|>/;

describe('parseChatMl', () => {
  it('leaves plain text untouched when no ChatML start marker is present', () => {
    const input = 'Just a normal answer.\n\n```ts\nconst x = 1;\n```';
    assert.deepEqual(parseChatMl(input), { isChatMl: false, segments: [] });
    assert.deepEqual(parseChatMl('<|im_end|> stray marker'), { isChatMl: false, segments: [] });
    assert.equal(chatMlPlainText(input), input);
  });

  it('parses a single assistant block', () => {
    const parsed = parseChatMl('<|im_start|>assistant\nHello there<|im_end|>');
    assert.equal(parsed.isChatMl, true);
    assert.deepEqual(parsed.segments, [{ key: 'chatml:0', role: 'assistant', text: 'Hello there', complete: true }]);
  });

  it('parses multiple role blocks in order', () => {
    const parsed = parseChatMl(
      '<|im_start|>system\nBe concise<|im_end|>' +
        '<|im_start|>developer\nUse tools<|im_end|>' +
        '<|im_start|>user\nHi<|im_end|>' +
        '<|im_start|>assistant\nHello<|im_end|>' +
        '<|im_start|>tool\nresult<|im_end|>',
    );
    assert.deepEqual(
      parsed.segments.map((segment) => [segment.key, segment.role, segment.text, segment.complete]),
      [
        ['chatml:0', 'system', 'Be concise', true],
        ['chatml:1', 'developer', 'Use tools', true],
        ['chatml:2', 'user', 'Hi', true],
        ['chatml:3', 'assistant', 'Hello', true],
        ['chatml:4', 'tool', 'result', true],
      ],
    );
  });

  it('keeps streaming content incomplete when the closing token has not arrived', () => {
    const parsed = parseChatMl('<|im_start|>assistant\nPartial stream');
    assert.deepEqual(parsed.segments, [
      { key: 'chatml:0', role: 'assistant', text: 'Partial stream', complete: false },
    ]);
  });

  it('returns no segments for a bare or incomplete marker with no content', () => {
    assert.deepEqual(parseChatMl('<|im_start|>'), { isChatMl: true, segments: [] });
    assert.deepEqual(parseChatMl('<|im_start|>assistant\n'), { isChatMl: true, segments: [] });
    assert.deepEqual(parseChatMl('<|im_start|>assis'), { isChatMl: true, segments: [] });
    assert.deepEqual(parseChatMl('<|im_start|>assistant\n   <|im_end|>'), { isChatMl: true, segments: [] });
  });

  it('closes a block incomplete when the next start marker arrives early', () => {
    const parsed = parseChatMl('<|im_start|>assistant\nFirst piece<|im_start|>assistant\nSecond piece<|im_end|>');
    assert.deepEqual(
      parsed.segments.map((segment) => [segment.role, segment.text, segment.complete]),
      [
        ['assistant', 'First piece', false],
        ['assistant', 'Second piece', true],
      ],
    );
  });

  it('trims, lowercases, defaults, and preserves unknown roles', () => {
    const parsed = parseChatMl(
      '<|im_start|>  Assistant  \nA<|im_end|>' +
        '<|im_start|>\nDefault<|im_end|>' +
        '<|im_start|>  Custom_Role \nU<|im_end|>',
    );
    assert.deepEqual(
      parsed.segments.map((segment) => [segment.role, segment.text]),
      [
        ['assistant', 'A'],
        ['assistant', 'Default'],
        ['custom_role', 'U'],
      ],
    );
  });

  it('handles im_sep inside content and endoftext termination without exposing tokens', () => {
    const sep = parseChatMl('<|im_start|>assistant\nFirst<|im_sep|>Second<|im_end|>');
    assert.deepEqual(sep.segments, [{ key: 'chatml:0', role: 'assistant', text: 'First\nSecond', complete: true }]);

    const eof = parseChatMl('<|im_start|>assistant\nBefore end<|endoftext|><|im_start|>user\nAfter<|im_end|>');
    assert.deepEqual(eof.segments, [{ key: 'chatml:0', role: 'assistant', text: 'Before end', complete: false }]);

    for (const segment of [...sep.segments, ...eof.segments]) {
      assert.doesNotMatch(segment.text, TOKEN_RE);
    }
  });

  it('preserves non-whitespace preamble as an assistant segment and ignores whitespace', () => {
    const parsed = parseChatMl('Intro line\n\n<|im_start|>assistant\nBody<|im_end|>');
    assert.deepEqual(parsed.segments, [
      { key: 'chatml:0', role: 'assistant', text: 'Intro line', complete: true },
      { key: 'chatml:1', role: 'assistant', text: 'Body', complete: true },
    ]);

    const whitespacePreamble = parseChatMl('  \n\t<|im_start|>assistant\nBody<|im_end|>');
    assert.equal(whitespacePreamble.segments.length, 1);
    assert.equal(whitespacePreamble.segments[0]?.key, 'chatml:0');
  });

  it('normalizes CRLF, preserves interior newlines, and strips trailing formatting newlines', () => {
    const input = '<|im_start|>assistant\r\nLine 1\r\nLine 2\r\n<|im_end|>';
    const parsed = parseChatMl(input);
    assert.deepEqual(parsed.segments, [{ key: 'chatml:0', role: 'assistant', text: 'Line 1\nLine 2', complete: true }]);
  });

  it('returns isChatMl false for empty or whitespace-only input', () => {
    assert.deepEqual(parseChatMl(''), { isChatMl: false, segments: [] });
    assert.deepEqual(parseChatMl('   \n  '), { isChatMl: false, segments: [] });
  });
});

describe('chatMlPlainText', () => {
  it('joins non-empty segment texts with blank lines and hides tokens', () => {
    const input =
      'Preamble\n<|im_start|>system\nRules<|im_end|>' + '<|im_start|>assistant\nHello<|im_sep|>world<|im_end|>';
    assert.equal(chatMlPlainText(input), 'Preamble\n\nRules\n\nHello\nworld');
  });

  it('returns the input as-is for non-ChatML text', () => {
    const input = 'plain\r\ntext with <|im_end|> only';
    assert.equal(chatMlPlainText(input), input);
  });
});
