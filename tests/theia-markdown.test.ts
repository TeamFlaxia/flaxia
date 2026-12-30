// Safe Markdown AST parser for Theia assistant messages: block/inline structure,
// single-newline breaks, raw HTML blocks as sandboxed preview blocks, inline
// HTML kept as text, strict link schemes, and non-throwing behavior on
// malformed input. The Svelte renderer stays free of raw HTML primitives.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  canPreviewTheiaHtml,
  THEIA_HTML_PREVIEW_MAX_BYTES,
  THEIA_HTML_PREVIEW_SANDBOX,
} from '../src/lib/theia/html-preview.ts';
import {
  parseTheiaMarkdown,
  safeTheiaHref,
  type TheiaMarkdownBlock,
  type TheiaMarkdownInline,
} from '../src/lib/theia/markdown.ts';

function inlineText(nodes: TheiaMarkdownInline[]): string {
  return nodes
    .map((node) => {
      if (node.type === 'text' || node.type === 'code') return node.text;
      if (node.type === 'break') return '\n';
      if (node.type === 'link' || node.type === 'strong' || node.type === 'em' || node.type === 'strike') {
        return inlineText(node.children);
      }
      return '';
    })
    .join('');
}

function firstParagraph(blocks: TheiaMarkdownBlock[]): TheiaMarkdownInline[] {
  const paragraph = blocks.find((block) => block.type === 'paragraph');
  assert.ok(paragraph && paragraph.type === 'paragraph', 'expected a paragraph block');
  return paragraph.children;
}

describe('parseTheiaMarkdown', () => {
  it('returns no blocks for empty or whitespace input', () => {
    assert.deepEqual(parseTheiaMarkdown(''), []);
    assert.deepEqual(parseTheiaMarkdown('   \n\t '), []);
  });

  it('renders headings, paragraphs and single-newline breaks', () => {
    const blocks = parseTheiaMarkdown('# Heading\n\nLine one\nLine two');
    assert.deepEqual(blocks[0], { type: 'heading', level: 1, children: [{ type: 'text', text: 'Heading' }] });
    assert.deepEqual(blocks[1], {
      type: 'paragraph',
      children: [{ type: 'text', text: 'Line one' }, { type: 'break' }, { type: 'text', text: 'Line two' }],
    });
    const levels = parseTheiaMarkdown('## Two\n\n### Three').filter((block) => block.type === 'heading');
    assert.deepEqual(
      levels.map((block) => (block.type === 'heading' ? block.level : 0)),
      [2, 3],
    );
  });

  it('handles emphasis, strikethrough and inline code', () => {
    const children = firstParagraph(parseTheiaMarkdown('**bold** *italic* ~~gone~~ `code`'));
    const types = children.map((node) => node.type);
    assert.ok(types.includes('strong'));
    assert.ok(types.includes('em'));
    assert.ok(types.includes('strike'));
    assert.ok(types.includes('code'));
    assert.equal(children.find((node) => node.type === 'strong')?.children[0]?.type, 'text');
    assert.equal(children.find((node) => node.type === 'code')?.text, 'code');
    assert.equal(inlineText(children), 'bold italic gone code');
  });

  it('turns raw HTML blocks into preview blocks and keeps inline HTML as escaped text', () => {
    const blocks = parseTheiaMarkdown('<script>alert(1)</script>\n\n**<b>bold</b>**');
    assert.deepEqual(blocks[0], { type: 'html', text: '<script>alert(1)</script>' });
    const paragraph = blocks[1];
    assert.ok(paragraph && paragraph.type === 'paragraph');
    if (!paragraph || paragraph.type !== 'paragraph') return;
    assert.equal(inlineText(paragraph.children), '<b>bold</b>');
    for (const node of paragraph.children) {
      assert.ok(['text', 'break', 'strong', 'em', 'strike', 'code', 'link'].includes(node.type));
    }
  });

  it('coalesces consecutive raw HTML blocks into one preview block', () => {
    const blocks = parseTheiaMarkdown('<div>\n<p>One</p>\n</div>\n\n<section>\n<p>Two</p>\n</section>');
    assert.equal(blocks.length, 1);
    const block = blocks[0];
    assert.ok(block && block.type === 'html');
    if (!block || block.type !== 'html') return;
    assert.match(block.text, /<div>[\s\S]*<p>One<\/p>[\s\S]*<\/div>\n<section>[\s\S]*<p>Two<\/p>[\s\S]*<\/section>/);
  });

  it('keeps inline HTML as text inside paragraphs', () => {
    const blocks = parseTheiaMarkdown('Hello <span data-x="1">inline</span> world');
    assert.equal(blocks.length, 1);
    const block = blocks[0];
    assert.ok(block && block.type === 'paragraph');
    if (!block || block.type !== 'paragraph') return;
    assert.equal(inlineText(block.children), 'Hello <span data-x="1">inline</span> world');
  });

  it('parses fenced and indented code blocks with language', () => {
    const fenced = parseTheiaMarkdown('```ts\nconst x = 1;\n```');
    assert.deepEqual(fenced, [{ type: 'code_block', language: 'ts', text: 'const x = 1;' }]);
    const htmlFence = parseTheiaMarkdown('```html\n<div>Hi</div>\n```');
    assert.deepEqual(htmlFence, [{ type: 'code_block', language: 'html', text: '<div>Hi</div>' }]);
    const upperFence = parseTheiaMarkdown('```HTM\n<span>x</span>\n```');
    assert.deepEqual(upperFence, [{ type: 'code_block', language: 'HTM', text: '<span>x</span>' }]);
    const indented = parseTheiaMarkdown('    const y = 2;');
    assert.deepEqual(indented, [{ type: 'code_block', language: '', text: 'const y = 2;' }]);
  });

  it('parses nested unordered lists and ordered list starts', () => {
    const nested = parseTheiaMarkdown('- one\n- two\n  - nested');
    assert.equal(nested.length, 1);
    const list = nested[0];
    assert.ok(list && list.type === 'list');
    assert.equal(list.ordered, false);
    assert.equal(list.start, 1);
    assert.equal(list.items.length, 2);
    assert.equal(inlineText(firstParagraph(list.items[0]?.children ?? [])), 'one');
    assert.equal(inlineText(firstParagraph(list.items[1]?.children ?? [])), 'two');
    const childList = list.items[1]?.children.find((block) => block.type === 'list');
    assert.ok(childList && childList.type === 'list');
    assert.equal(inlineText(firstParagraph(childList.items[0]?.children ?? [])), 'nested');

    const ordered = parseTheiaMarkdown('3. third\n4. fourth');
    const orderedList = ordered[0];
    assert.ok(orderedList && orderedList.type === 'list');
    assert.equal(orderedList.ordered, true);
    assert.equal(orderedList.start, 3);
    assert.equal(orderedList.items.length, 2);
    assert.equal(inlineText(firstParagraph(orderedList.items[1]?.children ?? [])), 'fourth');
  });

  it('parses blockquotes, horizontal rules and tables', () => {
    const quote = parseTheiaMarkdown('> quoted text');
    const blockquote = quote[0];
    assert.ok(blockquote && blockquote.type === 'blockquote');
    assert.equal(inlineText(firstParagraph(blockquote.children)), 'quoted text');

    assert.deepEqual(parseTheiaMarkdown('---'), [{ type: 'hr' }]);

    const table = parseTheiaMarkdown('| Name | Status |\n| --- | --- |\n| A | OK |');
    const tableView = table[0];
    assert.ok(tableView && tableView.type === 'table');
    assert.equal(tableView.header.length, 2);
    assert.equal(inlineText(tableView.header[0] ?? []), 'Name');
    assert.equal(inlineText(tableView.header[1] ?? []), 'Status');
    assert.equal(tableView.rows.length, 1);
    assert.equal(inlineText(tableView.rows[0]?.[0] ?? []), 'A');
    assert.equal(inlineText(tableView.rows[0]?.[1] ?? []), 'OK');
  });

  it('allows safe http, https and mailto links and image links', () => {
    const children = firstParagraph(
      parseTheiaMarkdown(
        '[site](https://flaxia.app) [plain](http://example.com/docs) [mail](mailto:hi@flaxia.app) ![logo](https://flaxia.app/logo.png)',
      ),
    );
    const links = children.filter((node) => node.type === 'link');
    assert.deepEqual(
      links.map((node) => (node.type === 'link' ? node.href : '')),
      ['https://flaxia.app', 'http://example.com/docs', 'mailto:hi@flaxia.app', 'https://flaxia.app/logo.png'],
    );
    assert.deepEqual(
      links.map((node) => (node.type === 'link' ? inlineText(node.children) : '')),
      ['site', 'plain', 'mail', 'logo'],
    );
  });

  it('strips unsafe links to their plain label text', () => {
    const children = firstParagraph(
      parseTheiaMarkdown(
        '[click](javascript:alert) [data](data:text/html,abc) [vb](vbscript:msgbox) [rel](//evil.example/x) ![bad](javascript:alert)',
      ),
    );
    assert.equal(
      children.some((node) => node.type === 'link'),
      false,
    );
    const text = inlineText(children);
    assert.match(text, /click/);
    assert.match(text, /data/);
    assert.match(text, /vb/);
    assert.match(text, /rel/);
    assert.match(text, /bad/);
    assert.doesNotMatch(text, /javascript|vbscript|evil\.example/);
  });

  it('tolerates malformed or incomplete markdown without throwing', () => {
    for (const input of [
      '```ts\nconst x =',
      '**unclosed',
      '[label](https://',
      '> ',
      '| broken |',
      '![](',
      '\\',
      '#'.repeat(400),
    ]) {
      assert.doesNotThrow(() => parseTheiaMarkdown(input));
      assert.ok(Array.isArray(parseTheiaMarkdown(input)));
    }
  });
});

describe('safeTheiaHref', () => {
  it('accepts only absolute http, https and mailto URLs', () => {
    assert.equal(safeTheiaHref('https://flaxia.app/a?b=1'), 'https://flaxia.app/a?b=1');
    assert.equal(safeTheiaHref('http://example.com'), 'http://example.com');
    assert.equal(safeTheiaHref('mailto:hi@flaxia.app'), 'mailto:hi@flaxia.app');
    assert.equal(safeTheiaHref('  https://flaxia.app  '), 'https://flaxia.app');
  });

  it('rejects dangerous schemes, relative URLs and control characters', () => {
    for (const raw of [
      'javascript:alert(1)',
      'JaVaScRiPt:alert(1)',
      'data:text/html,abc',
      'data:image/png;base64,xx',
      'vbscript:msgbox',
      'file:///etc/passwd',
      '//evil.example/x',
      '/relative/path',
      'https:no-slashes',
      'https://',
      'mailto:',
      'https://flaxia.app/\u0000x',
      'https://flaxia.app/a b',
      'java\tscript:alert(1)',
      '',
      null,
      undefined,
    ]) {
      assert.equal(safeTheiaHref(raw), null, `expected rejected: ${String(raw)}`);
    }
  });
});

describe('Theia Markdown renderer guardrails', () => {
  it('renders through Svelte interpolation without unsafe HTML primitives', () => {
    const component = readFileSync(new URL('../src/lib/svelte/theia/TheiaMarkdown.svelte', import.meta.url), 'utf8');
    const parser = readFileSync(new URL('../src/lib/theia/markdown.ts', import.meta.url), 'utf8');
    for (const source of [component, parser]) {
      assert.doesNotMatch(source, /\{@html\b/);
      assert.doesNotMatch(source, /\binnerHTML\b/);
      assert.doesNotMatch(source, /\beval\s*\(/);
    }
    assert.match(component, /parseTheiaMarkdown/);
    assert.match(component, /rel="noopener noreferrer"/);
  });
});

describe('Theia HTML preview guardrails', () => {
  it('uses the ZIP-equivalent sandbox without same-origin and caps preview size', () => {
    assert.equal(THEIA_HTML_PREVIEW_SANDBOX, 'allow-scripts');
    assert.match(THEIA_HTML_PREVIEW_SANDBOX, /allow-scripts/);
    assert.doesNotMatch(THEIA_HTML_PREVIEW_SANDBOX, /allow-same-origin/);
    assert.equal(canPreviewTheiaHtml(''), false);
    assert.equal(canPreviewTheiaHtml('   \n\t '), false);
    assert.equal(canPreviewTheiaHtml('<p>Hello</p>'), true);
    assert.equal(canPreviewTheiaHtml('x'.repeat(THEIA_HTML_PREVIEW_MAX_BYTES)), true);
    assert.equal(canPreviewTheiaHtml('x'.repeat(THEIA_HTML_PREVIEW_MAX_BYTES + 1)), false);
  });

  it('keeps the preview component sandboxed and free of unsafe HTML primitives', () => {
    const component = readFileSync(new URL('../src/lib/svelte/theia/TheiaHtmlPreview.svelte', import.meta.url), 'utf8');
    const helper = readFileSync(new URL('../src/lib/theia/html-preview.ts', import.meta.url), 'utf8');
    for (const source of [component, helper]) {
      assert.doesNotMatch(source, /\{@html\b/);
      assert.doesNotMatch(source, /\binnerHTML\b/);
      assert.doesNotMatch(source, /\beval\s*\(/);
      assert.doesNotMatch(source, /allow-same-origin/);
    }
    assert.match(component, /THEIA_HTML_PREVIEW_SHELL_PATH/);
    assert.match(component, /THEIA_HTML_PREVIEW_MESSAGE/);
    assert.match(component, /THEIA_HTML_PREVIEW_CREDENTLESS_ATTRIBUTE/);
    assert.match(component, /referrerpolicy="no-referrer"/);
    assert.match(component, /allow="fullscreen"/);
    assert.doesNotMatch(component, /createObjectURL|revokeObjectURL|sandbox=/);
    assert.doesNotMatch(component, /<button/);
    assert.match(helper, /allow-scripts/);
  });

  it('renders raw HTML blocks and html/htm fenced code through the preview component', () => {
    const component = readFileSync(new URL('../src/lib/svelte/theia/TheiaMarkdown.svelte', import.meta.url), 'utf8');
    assert.match(component, /import TheiaHtmlPreview/);
    assert.match(component, /block\.type === 'html'/);
    assert.match(component, /isHtmlLanguage/);
    assert.match(component, /'html'/);
    assert.match(component, /'htm'/);
    assert.match(component, /toLowerCase/);
    assert.doesNotMatch(component, /allow-same-origin/);
  });
});
