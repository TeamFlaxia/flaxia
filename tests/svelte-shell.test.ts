// F5 shell infrastructure: Svelte wrappers must mount/dispose the legacy nav
// so F6-F8 pages can adopt them without duplicating behavior.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the left nav is owned by Svelte', async () => {
  const source = await read('src/lib/svelte/LeftNav.svelte');
  assert.match(source, /class="left-nav"/);
  assert.match(source, /nav-item/);
  assert.match(source, /nav-user-area/);
  assert.match(source, /nav-legal-links/);
  assert.doesNotMatch(source, /createLeftNav/);
});

test('the right panel is owned by Svelte', async () => {
  const source = await read('src/lib/svelte/RightPanel.svelte');
  assert.match(source, /class="right-panel"/);
  assert.match(source, /trending-item/);
  assert.match(source, /games-list/);
  assert.match(source, /help-list/);
  assert.doesNotMatch(source, /createRightPanel/);
});

test('left nav follows auth props without rebuilding the DOM', async () => {
  const source = await read('src/lib/svelte/LeftNav.svelte');
  assert.match(source, /\$derived\(props\.currentUser/);
  assert.match(source, /navItemsFor\(Boolean\(user\)\)/);
  assert.match(source, /navToolItemsFor\(Boolean\(user\), \{ experimentalFeatures \}\)/);
  assert.doesNotMatch(source, /replaceChildren/);
});

test('left nav installs mobile swipe handling', async () => {
  const source = await read('src/lib/svelte/LeftNav.svelte');
  assert.match(source, /setupMobileLeftNav/);
});

test('the toolbox menu sits directly above the account row', async () => {
  const source = await read('src/lib/svelte/LeftNav.svelte');
  assert.match(source, /navToolItemsFor/);
  assert.match(source, /class="nav-tools"/);
  assert.ok(
    source.indexOf('class="nav-tools"') < source.indexOf('class="nav-user-area"'),
    'the toolbox must render before the account row',
  );
});

test('bottom nav user state follows session props', async () => {
  const source = await read('src/lib/svelte/ShellLayout.svelte');
  assert.match(source, /updateUser/);
});

test('shell feeds unread badges to both navs', async () => {
  const shell = await read('src/lib/svelte/ShellLayout.svelte');
  // Counts come from the global store (polled + WebSocket-fed), not just the
  // notifications page's own prop — otherwise the badges vanish elsewhere.
  assert.match(shell, /subscribeUnreadBadges/);
  assert.match(shell, /refreshUnreadBadges/);
  assert.match(shell, /unreadCount: badges\.notifications/);
  assert.match(shell, /mailUnreadCount: badges\.mail/);
  assert.match(shell, /updateUnreadCount/);
});

test('bottom nav renders the notification badge and exposes its updater', async () => {
  const view = await read('src/lib/svelte/BottomNav.svelte');
  assert.match(view, /bottom-nav-badge/);
  assert.match(view, /export function updateUnreadCount/);
  const bridge = await read('src/components/BottomNav.ts');
  assert.match(bridge, /updateUnreadCount/);
});

test('root layout restores the live badge feed', async () => {
  const layout = await read('src/routes/+layout.svelte');
  assert.match(layout, /createPushSocket/);
  assert.match(layout, /setNotificationUnreadCount/);
  assert.match(layout, /initNativeNotify/);
});

test('shell layout keeps the three-column landmark structure', async () => {
  const source = await read('src/lib/svelte/ShellLayout.svelte');
  assert.match(source, /class="main-container"/);
  assert.match(source, /role="main"/);
  assert.match(source, /<LeftNav/);
  assert.match(source, /<RightPanel/);
});

test('shell bootstrap restores the global Crowd node init', async () => {
  const source = await read('src/lib/svelte/bootstrap.ts');
  assert.match(source, /canRunFlaxiaNode\(\)/);
  assert.match(source, /initCrowdNode\(/);
  assert.match(source, /showCrowdConsentModal\(/);
  assert.match(source, /notifyCrowdConsentChanged\(\)/);
  // A missing node bundle must not break app init.
  assert.match(source, /Failed to initialize Crowd node/);
});

test('the /theia route forwards the full session snapshot for the nav avatar', async () => {
  const route = await read('src/routes/theia/+page.svelte');
  assert.match(route, /getSessionUser/);
  assert.match(route, /user = session;/);
  assert.doesNotMatch(route, /user = \{ id: session\.id, username: session\.username \}/);
});
