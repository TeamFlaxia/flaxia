// Modal stack ordering: Escape belongs to the most recently registered modal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  consumeModalEscape,
  getModalCount,
  isModalOpen,
  isTopmostModal,
  registerModal,
} from '../src/lib/modal-state.ts';

test('the modal stack tracks ordering and restores the modal beneath', () => {
  assert.equal(getModalCount(), 0);
  assert.equal(isModalOpen(), false);

  const a = registerModal();
  const b = registerModal();
  assert.equal(getModalCount(), 2);
  assert.equal(isModalOpen(), true);
  assert.equal(a.isTopmost(), false);
  assert.equal(b.isTopmost(), true);
  assert.equal(isTopmostModal(a.token), false);
  assert.equal(isTopmostModal(b.token), true);

  b.unregister();
  assert.equal(getModalCount(), 1);
  assert.equal(a.isTopmost(), true, 'unregistering the top modal restores the modal beneath');
  assert.equal(isTopmostModal(a.token), true);
  assert.equal(b.isTopmost(), false);
  assert.equal(isTopmostModal(b.token), false);

  a.unregister();
  assert.equal(getModalCount(), 0);
  assert.equal(isModalOpen(), false);
});

test('unregister is idempotent and an out-of-order close keeps the top modal', () => {
  const a = registerModal();
  const b = registerModal();
  assert.equal(getModalCount(), 2);

  a.unregister();
  assert.equal(getModalCount(), 1);
  assert.equal(a.isTopmost(), false);
  assert.equal(b.isTopmost(), true, 'closing beneath leaves the top modal in charge of Escape');

  a.unregister();
  assert.equal(getModalCount(), 1, 'a repeated unregister must not decrement twice');
  assert.equal(b.isTopmost(), true);

  b.unregister();
  b.unregister();
  assert.equal(getModalCount(), 0);
  assert.equal(isModalOpen(), false);
  assert.equal(isTopmostModal(), false);
});

test('a new registration becomes topmost and closing a middle modal keeps the top', () => {
  const a = registerModal();
  const b = registerModal();
  const c = registerModal();
  assert.equal(getModalCount(), 3);
  assert.equal(c.isTopmost(), true);
  assert.equal(isTopmostModal(c.token), true);

  b.unregister();
  assert.equal(getModalCount(), 2);
  assert.equal(c.isTopmost(), true, 'closing a middle modal keeps the top modal on top');

  c.unregister();
  assert.equal(a.isTopmost(), true);
  a.unregister();
  assert.equal(getModalCount(), 0);
});

test('consumeModalEscape runs the topmost handler once and never falls through', () => {
  let lower = 0;
  let upper = 0;
  const a = registerModal({ onEscape: () => lower++ });
  const b = registerModal();
  assert.equal(consumeModalEscape(), false, 'a modal without onEscape consumes nothing');
  assert.equal(lower, 0, 'Escape does not fall through to lower modals');

  const c = registerModal({ onEscape: () => upper++ });
  assert.equal(consumeModalEscape(), true);
  assert.equal(upper, 1, 'the topmost handler runs once per Escape');
  assert.equal(lower, 0, 'lower handlers are not called alongside the topmost one');
  assert.equal(consumeModalEscape(), true);
  assert.equal(upper, 2, 'each Escape invokes the topmost handler once');

  c.unregister();
  assert.equal(consumeModalEscape(), false, 'the next topmost has no handler');
  assert.equal(lower, 0, 'lower handlers still do not see Escape');

  b.unregister();
  assert.equal(consumeModalEscape(), true, 'after unregister the modal beneath becomes topmost');
  assert.equal(lower, 1, 'the newly exposed topmost handler takes the next Escape');

  a.unregister();
  assert.equal(consumeModalEscape(), false);
  assert.equal(getModalCount(), 0);
});

test('out-of-order removal exposes the next topmost handler for the next Escape', () => {
  const calls: string[] = [];
  const a = registerModal({ onEscape: () => calls.push('a') });
  const b = registerModal({ onEscape: () => calls.push('b') });
  const c = registerModal({ onEscape: () => calls.push('c') });

  b.unregister();
  assert.equal(consumeModalEscape(), true);
  assert.deepEqual(calls, ['c'], 'closing a middle modal leaves the top handler in charge');

  c.unregister();
  assert.equal(consumeModalEscape(), true);
  assert.deepEqual(calls, ['c', 'a'], 'the next Escape goes to the newly exposed topmost');

  a.unregister();
  assert.equal(consumeModalEscape(), false);
  assert.equal(getModalCount(), 0);
});
