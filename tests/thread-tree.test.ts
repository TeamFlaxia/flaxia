// The nested reply tree is the only reply layout; buildTree attaches replies
// to their parent_id and keeps chronological sibling order.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Post } from '../shared/types/post.ts';
import { buildTree, countReplies, findNode } from '../src/lib/thread.ts';

const makePost = (id: string, parentId: string | null, createdAt: string): Post =>
  ({ id, parent_id: parentId, created_at: createdAt }) as Post;

describe('thread tree', () => {
  it('nests replies under their parent and orders them chronologically', () => {
    const tree = buildTree([
      makePost('root', null, '2026-01-01T00:00:00Z'),
      makePost('child-b', 'root', '2026-01-03T00:00:00Z'),
      makePost('grandchild', 'child-a', '2026-01-04T00:00:00Z'),
      makePost('child-a', 'root', '2026-01-02T00:00:00Z'),
    ]);

    assert.equal(tree.length, 1);
    assert.equal(tree[0].post.id, 'root');
    assert.deepEqual(
      tree[0].children.map((node) => node.post.id),
      ['child-a', 'child-b'],
    );
    assert.deepEqual(
      tree[0].children[0].children.map((node) => node.post.id),
      ['grandchild'],
    );
    assert.equal(findNode(tree, 'grandchild')?.post.id, 'grandchild');
    assert.equal(countReplies(tree), 4);
  });

  it('keeps replies whose parent is missing as roots', () => {
    const tree = buildTree([
      makePost('first', null, '2026-01-01T00:00:00Z'),
      makePost('orphan', 'missing-parent', '2026-01-02T00:00:00Z'),
    ]);

    assert.deepEqual(
      tree.map((node) => node.post.id),
      ['first', 'orphan'],
    );
  });
});
