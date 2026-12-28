// Pure follow-up queue rules for Theia's chat composer.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createConversationQueue,
  enqueueMessage,
  pauseQueue,
  removeQueuedMessage,
  resumeQueue,
  shouldDrainQueue,
  takeNextQueuedMessage,
} from '../src/lib/theia/conversation-queue.ts';

describe('Theia conversation queue', () => {
  it('enqueues trimmed text in order and ignores empty submissions', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, ' first ');
    queue = enqueueMessage(queue, '   ');
    queue = enqueueMessage(queue, 'second');
    assert.deepEqual(
      queue.items.map((item) => item.text),
      ['first', 'second'],
    );
    assert.ok(queue.items[0].id !== queue.items[1].id);
  });

  it('takes the next item in FIFO order', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, 'one');
    queue = enqueueMessage(queue, 'two');

    const first = takeNextQueuedMessage(queue);
    assert.equal(first.item?.text, 'one');
    assert.deepEqual(
      first.state.items.map((item) => item.text),
      ['two'],
    );

    const second = takeNextQueuedMessage(first.state);
    assert.equal(second.item?.text, 'two');
    assert.deepEqual(second.state.items, []);
    assert.equal(takeNextQueuedMessage(second.state).item, null);
  });

  it('removes a single queued item by id', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, 'one');
    queue = enqueueMessage(queue, 'two');
    const removed = removeQueuedMessage(queue, queue.items[0].id);
    assert.deepEqual(
      removed.items.map((item) => item.text),
      ['two'],
    );
    const unchanged = removeQueuedMessage(removed, 999);
    assert.equal(unchanged, removed);
  });

  it('drains automatically only while idle and not paused', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, 'follow-up');
    assert.equal(shouldDrainQueue(queue, false), true);
    assert.equal(shouldDrainQueue(queue, true), false);

    const paused = pauseQueue(queue);
    assert.equal(paused.paused, true);
    assert.equal(shouldDrainQueue(paused, false), false);
    assert.equal(takeNextQueuedMessage(paused).item, null);
  });

  it('pauses on stop/error and resumes explicitly', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, 'one');
    queue = enqueueMessage(queue, 'two');
    queue = pauseQueue(queue);
    assert.equal(queue.paused, true);

    const paused = takeNextQueuedMessage(queue);
    assert.equal(paused.item, null);
    assert.deepEqual(
      paused.state.items.map((item) => item.text),
      ['one', 'two'],
    );

    const resumed = resumeQueue(queue);
    assert.equal(resumed.paused, false);
    assert.equal(shouldDrainQueue(resumed, false), true);
    const next = takeNextQueuedMessage(resumed);
    assert.equal(next.item?.text, 'one');
  });

  it('removing the last item clears a paused queue', () => {
    let queue = createConversationQueue();
    queue = enqueueMessage(queue, 'one');
    queue = pauseQueue(queue);
    const cleared = removeQueuedMessage(queue, queue.items[0].id);
    assert.deepEqual(cleared.items, []);
    assert.equal(cleared.paused, false);
  });

  it('pausing an empty queue is a no-op and enqueueing keeps paused state', () => {
    const empty = createConversationQueue();
    assert.equal(pauseQueue(empty), empty);

    let queue = pauseQueue(enqueueMessage(empty, 'one'));
    queue = enqueueMessage(queue, 'two');
    assert.equal(queue.paused, true);
    assert.deepEqual(
      queue.items.map((item) => item.text),
      ['one', 'two'],
    );
  });
});
