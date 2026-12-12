import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConsentStore, createMemoryDatabase, type InterestLearningConsent } from '../src/lib/ads-sdk/index.ts';

function memoryStore(): { store: ConsentStore; db: ReturnType<typeof createMemoryDatabase> } {
  const db = createMemoryDatabase();
  return { store: new ConsentStore(Promise.resolve(db)), db };
}

describe('ads/consent', () => {
  it('starts unset with contextual ads always enabled', async () => {
    const { store } = memoryStore();
    const snapshot = await store.get();

    assert.equal(snapshot.interestLearning, 'unset');
    assert.equal(snapshot.contextualAds, true);
  });

  it('persists a granted decision across store instances', async () => {
    const { store, db } = memoryStore();
    await store.setInterestLearning('granted');
    assert.equal(await store.getInterestLearning(), 'granted');

    const reopened = new ConsentStore(Promise.resolve(db));
    assert.equal(await reopened.getInterestLearning(), 'granted');
  });

  it('transitions granted -> denied -> unset', async () => {
    const { store } = memoryStore();

    await store.setInterestLearning('granted');
    assert.equal(await store.getInterestLearning(), 'granted');

    await store.setInterestLearning('denied');
    assert.equal(await store.getInterestLearning(), 'denied');

    await store.setInterestLearning('unset');
    assert.equal(await store.getInterestLearning(), 'unset');
  });

  it('notifies subscribers on every change', async () => {
    const { store } = memoryStore();
    const seen: InterestLearningConsent[] = [];
    const unsubscribe = store.subscribe((snapshot) => {
      seen.push(snapshot.interestLearning);
    });

    await store.setInterestLearning('granted');
    await store.setInterestLearning('denied');
    unsubscribe();
    await store.setInterestLearning('granted');

    assert.deepEqual(seen, ['granted', 'denied']);
  });

  it('rejects unknown consent values', async () => {
    const { store } = memoryStore();
    await assert.rejects(() => store.setInterestLearning('maybe' as InterestLearningConsent), TypeError);
  });
});
