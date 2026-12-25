// unread-badges: the global badge store that feeds LeftNav/BottomNav.
// fetch is stubbed (Node has no browser); /api/notifications returns an
// unread_count, /api/mail/unread returns { unread }.
import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

let notificationCalls = 0;
let mailCalls = 0;
let unreadCount = 4;
let mailUnread = 2;

(globalThis as unknown as Record<string, unknown>).fetch = async (input: unknown) => {
  const url = String(input);
  if (url.includes('/api/mail/unread')) {
    mailCalls++;
    return { ok: true, json: async () => ({ unread: mailUnread }) };
  }
  notificationCalls++;
  return { ok: true, json: async () => ({ notifications: [], unread_count: unreadCount }) };
};

const badges = await import('../src/lib/unread-badges.ts');
const notificationsApi = await import('../src/lib/notifications-api.ts');

describe('unread-badges store', () => {
  beforeEach(() => {
    badges.clearUnreadBadges();
    notificationsApi.invalidateNotificationsCache();
    notificationCalls = 0;
    mailCalls = 0;
    unreadCount = 4;
    mailUnread = 2;
  });

  it('starts at zero and normalizes counts', () => {
    assert.deepEqual(badges.getUnreadBadges(), { notifications: 0, mail: 0 });
    badges.setNotificationUnreadCount(3.9);
    assert.equal(badges.getUnreadBadges().notifications, 3);
    badges.setNotificationUnreadCount(-2);
    assert.equal(badges.getUnreadBadges().notifications, 0);
    badges.setNotificationUnreadCount(Number.NaN);
    assert.equal(badges.getUnreadBadges().notifications, 0);
  });

  it('formats badge labels with the 99+ cap', () => {
    assert.equal(badges.formatBadgeCount(0), '0');
    assert.equal(badges.formatBadgeCount(7), '7');
    assert.equal(badges.formatBadgeCount(99), '99+');
    assert.equal(badges.formatBadgeCount(250), '99+');
  });

  it('notifies subscribers only on change and stops after unsubscribe', () => {
    const seen: number[] = [];
    const unsubscribe = badges.subscribeUnreadBadges((next) => {
      seen.push(next.notifications);
    });
    badges.setNotificationUnreadCount(5);
    badges.setNotificationUnreadCount(5);
    badges.setMailUnreadCount(1);
    unsubscribe();
    badges.setNotificationUnreadCount(9);
    assert.deepEqual(seen, [5, 5]);
  });

  it('clearUnreadBadges resets both counts', () => {
    badges.setNotificationUnreadCount(4);
    badges.setMailUnreadCount(2);
    badges.clearUnreadBadges();
    assert.deepEqual(badges.getUnreadBadges(), { notifications: 0, mail: 0 });
  });

  it('refreshUnreadBadges loads notification and mail counts', async () => {
    await badges.refreshUnreadBadges({ force: true });
    assert.deepEqual(badges.getUnreadBadges(), { notifications: 4, mail: 2 });
    assert.equal(notificationCalls, 1);
    assert.equal(mailCalls, 1);
  });

  it('refreshUnreadBadges is TTL-gated unless forced', async () => {
    await badges.refreshUnreadBadges({ force: true });
    await badges.refreshUnreadBadges();
    assert.equal(notificationCalls, 1);
    assert.equal(mailCalls, 1);
    unreadCount = 8;
    notificationsApi.invalidateNotificationsCache();
    await badges.refreshUnreadBadges({ force: true });
    assert.equal(badges.getUnreadBadges().notifications, 8);
  });

  it('keeps the previous counts when the mail endpoint fails', async () => {
    badges.setNotificationUnreadCount(3);
    badges.setMailUnreadCount(6);
    const original = (globalThis as unknown as Record<string, unknown>).fetch;
    (globalThis as unknown as Record<string, unknown>).fetch = async (input: unknown) => {
      if (String(input).includes('/api/mail/unread')) throw new Error('mail down');
      return { ok: true, json: async () => ({ notifications: [], unread_count: 5 }) };
    };
    try {
      notificationsApi.invalidateNotificationsCache();
      await badges.refreshUnreadBadges({ force: true });
      assert.equal(badges.getUnreadBadges().notifications, 5);
      assert.equal(badges.getUnreadBadges().mail, 6);
    } finally {
      (globalThis as unknown as Record<string, unknown>).fetch = original;
    }
  });
});
