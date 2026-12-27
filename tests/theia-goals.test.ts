// Theia local goals: account-scoped localStorage persistence and validation.
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import {
  addTheiaGoal,
  loadTheiaGoals,
  removeTheiaGoal,
  saveTheiaGoals,
  setTheiaGoalStatus,
  THEIA_GOALS_KEY_PREFIX,
  type TheiaGoal,
  theiaGoalsKey,
} from '../src/lib/theia/goals.ts';

class MemoryStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

function installStorage(storage: Storage = new MemoryStorage() as unknown as Storage): Storage {
  (globalThis as { localStorage?: Storage }).localStorage = storage;
  return storage;
}

function clearGlobals(): void {
  delete (globalThis as { localStorage?: Storage }).localStorage;
}

describe('theia goals', () => {
  afterEach(clearGlobals);

  it('uses a stable per-user localStorage key', () => {
    assert.equal(theiaGoalsKey('user-1'), `${THEIA_GOALS_KEY_PREFIX}user-1`);
    assert.notEqual(theiaGoalsKey('user-1'), theiaGoalsKey('user-2'));
  });

  it('round-trips goals and scopes them per user', () => {
    const storage = installStorage();
    const first: TheiaGoal[] = [
      { id: 'g1', title: 'Ship Theia UI', status: 'active', createdAt: 100 },
      { id: 'g2', title: 'Write docs', status: 'completed', createdAt: 200 },
    ];
    saveTheiaGoals('user-1', first);
    assert.deepEqual(loadTheiaGoals('user-1'), first);
    assert.deepEqual(loadTheiaGoals('user-2'), []);
    assert.notEqual(storage.getItem(theiaGoalsKey('user-1')), null);
  });

  it('adds trimmed goals, toggles status and removes them', () => {
    installStorage();
    const added = addTheiaGoal('user-1', '  Plan the launch  ');
    assert.equal(added.title, 'Plan the launch');
    assert.equal(added.status, 'active');
    assert.ok(added.id.length > 0);
    assert.equal(typeof added.createdAt, 'number');

    addTheiaGoal('user-1', 'Second goal');
    setTheiaGoalStatus('user-1', added.id, 'completed');
    const afterComplete = loadTheiaGoals('user-1');
    assert.equal(afterComplete.length, 2);
    assert.equal(afterComplete.find((goal) => goal.id === added.id)?.status, 'completed');

    setTheiaGoalStatus('user-1', added.id, 'active');
    assert.equal(loadTheiaGoals('user-1').find((goal) => goal.id === added.id)?.status, 'active');

    removeTheiaGoal('user-1', added.id);
    assert.equal(loadTheiaGoals('user-1').length, 1);
    assert.equal(loadTheiaGoals('user-1')[0].title, 'Second goal');
  });

  it('rejects empty goal titles', () => {
    installStorage();
    assert.throws(() => addTheiaGoal('user-1', '   '), /goal title/i);
  });

  it('migrates bad stored data instead of crashing', () => {
    const storage = installStorage();
    storage.setItem(theiaGoalsKey('user-1'), '{not json');
    assert.deepEqual(loadTheiaGoals('user-1'), []);

    storage.setItem(
      theiaGoalsKey('user-1'),
      JSON.stringify({
        goals: [
          { id: 'ok', title: '  Valid  ', status: 'completed', createdAt: 42 },
          { id: 'legacy', title: 'No status', createdAt: '2026-01-02T03:04:05Z' },
          { id: '', title: 'Missing id' },
          { id: 'empty', title: '   ' },
          { id: 'ok', title: 'Duplicate id', status: 'active' },
          null,
        ],
      }),
    );
    const goals = loadTheiaGoals('user-1');
    assert.deepEqual(goals, [
      { id: 'ok', title: 'Valid', status: 'completed', createdAt: 42 },
      { id: 'legacy', title: 'No status', status: 'active', createdAt: Date.parse('2026-01-02T03:04:05Z') },
    ]);
  });

  it('stays safe without storage or when storage throws', () => {
    assert.deepEqual(loadTheiaGoals('user-1'), []);
    const added = addTheiaGoal('user-1', 'Offline goal');
    assert.equal(added.title, 'Offline goal');
    assert.doesNotThrow(() => setTheiaGoalStatus('user-1', added.id, 'completed'));
    assert.doesNotThrow(() => removeTheiaGoal('user-1', added.id));
    assert.doesNotThrow(() => saveTheiaGoals('user-1', [added]));

    const failing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
      removeItem: () => {
        throw new Error('blocked');
      },
    } as unknown as Storage;
    installStorage(failing);
    assert.deepEqual(loadTheiaGoals('user-1'), []);
    assert.doesNotThrow(() => addTheiaGoal('user-1', 'Still safe'));
    assert.doesNotThrow(() => setTheiaGoalStatus('user-1', 'missing', 'completed'));
    assert.doesNotThrow(() => removeTheiaGoal('user-1', 'missing'));
  });
});
