#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const groups = {
  // Repository guardrails. These need no dev server.
  guardrails: [
    'architecture',
    'csp-hashes',
    'deploy-targets',
    'design-language',
    'dev-worker-watch',
    'docs-manifest-build',
    'experiment',
    'export-popup-headers',
    'file-preview-xss',
    'blocks',
    'i18n-locale',
    'i18n-scope',
    'lazy-imports',
    'legal-markdown',
    'native-build-config',
    'native-compute',
    'native-compute-build',
    'native-crowd-host',
    'legacy-adapters',
    'ogp-player-csp',
    'ogp-meta',
    'postbuild-docs-asset',
    'postbuild-routes',
    'seo-origin',
    'site-description',
    'ssr-cache',
    'ssr-data',
    'ssr-error-head',
    'ssr-handover',
    'ssr-hooks',
    'ssr-hydration',
    'ssr-security-headers',
    'ssr-session-hydration',
    'ssr-styles',
    'svelte-migration',
    'svelte-shell',
    'tailwind-tokens',
    'thread-session',
    'thread-tree',
    'timeline-pull-to-refresh',
    'media-upload-ports',
    'mail-contract-wiring',
    // Pure unit tests for the redesigned inbox helpers and UI contract (no dev server required).
    'mail-inbox',
    'mail-inbox-ui',
    // Pure unit test for notification text formatting (no dev server required).
    'notification-format',
    // Pure unit test for the global unread-badge store (fetch stubbed, no dev server required).
    'unread-badges',
    // Pure unit test for custom stamp ownership helpers and reaction enrichment (no dev server required).
    'custom-stamp-ownership',
    // Pure unit test for the analytics chart geometry (no dev server required).
    'analytics-chart',
    // Pure unit test for the Arcade view dwell clock (no dev server required).
    'arcade-dwell',
    // Pure calendar/date-time helpers for the poll period and scheduling UI (no dev server required).
    'calendar',
    // Pure unit test for the composer commit response unwrap (no dev server required).
    'submit-post',
    // Pure unit tests for mention suggestion, dropzone validation, and command palette matching.
    'mention-suggest',
    'dropzone',
    'command-palette-filter',
    'shortcuts',
    // Guard against native alert/confirm/prompt regressions in src/.
    'ui-dialog-guard',
    // Guard against programmatic focus management and visible focus rings returning.
    'focus-behavior',
    'modal-state',
    'no-npm-publish',
    'crowd-node-entry',
    'upload-limits',
    // Click-latency regression suites (no dev server required).
    'async-side-effects',
    'auth-dedupe',
    'click-latency-indexes',
    'crowd-boot-defer',
    'first-click',
    'follow-optimistic',
    'overlay-click-through',
    'reply-expand-touch',
    'shell-boot',
    'ssr-data-cache',
    'text-links-navigation',
    'thread-no-duplicate-fetch',
    'waitUntil-behavior',
    // Click-latency PR A regression suites.
    'click-leak-fixes',
    'nav-progress',
    'query-indexes-0146',
    'ssr-click-anchor',
    'thread-enrichment-parallel',
    // Click-latency PR B regression suites.
    'auth-hot-path',
    'handle-fetch-cache',
    'optimistic-thread',
    // SSR boot data (hydration gate removal).
    'ssr-boot-client',
    'ssr-boot-injection',
    // Session cookie security invariants (pure unit test, no dev server).
    'session-cookie',
    // D1 migration replay safety (no dev server required).
    'migration-idempotency',
    // Arcade/WVFS sandboxed null-origin: CORP/CORS/nosniff + postMessage + CSP.
    'arcade-wvfs-flawless',
    // Flaxia+ entitlement rules (pure unit test, no dev server required).
    'entitlements',
    // Pure unit tests for the Wisp v1 proxy, ticket auth and LLM forwarder (no dev server required).
    'wisp-deploy-config',
    'wisp-llm',
    'wisp-origin',
    'wisp-policy',
    'wisp-protocol',
    'wisp-session',
    'wisp-socket-message',
    'wisp-ticket',
    // Pure unit tests for the Theia Workspace foundation (no dev server required).
    'theia-config',
    'theia-wisp-servers',
    'theia-prefs',
    'theia-range',
    'theia-events',
    'theia-approvals',
    'theia-tools',
    'theia-skills',
    'theia-subagent',
    'theia-plugins',
    'theia-models',
    'theia-dev-tools',
    'theia-credentials',
    'theia-model-client',
    'theia-model-catalog',
    'theia-agent',
    'theia-openui',
    'theia-chat-transcript',
    'theia-thinking-detail',
    'theia-chatml',
    'theia-markdown',
    'theia-goals',
    'theia-presets',
    'theia-svelte-imports',
    'theia-activity',
    'theia-approval-review',
    'theia-compaction',
    'theia-conversation-queue',
    'theia-memory',
    'theia-session-store',
    'theia-thinking-phases',
    'theia-think-filter',
    'theia-thread-export',
    'theia-thread-sync',
    'theia-native-host',
    'vault-device',
    'vault-items',
    // Guardrails: pure direct-route test (no dev server required).
    'profile-bio-multipart',
    // Federated prior reflection (pure unit test, no dev server required).
    'federated',
  ],
  // Attacking-client API regressions: bypass attempts that must stay server-blocked.
  attack: ['attack-custom-stamps', 'attack-entitlements', 'attack-server-enforcement', 'attack-media-polls'],
  'auth-vault': [
    'auth',
    'auth-cache',
    'auth-credential-retry',
    'auth-deletion-retry',
    'auth-direct-credential-retry',
    'auth-direct-email-retry',
    'auth-direct-session',
    'auth-grant-introspection',
    'auth-guard',
    'auth-local-purge',
    'auth-logout-revocation',
    'auth-provision-guard',
    'auth-rate-limit-fail-closed',
    'auth-vault',
    'email-normalization',
    'auth-redirect',
    'flaxia-auth-session',
    'mail-send-seal',
    'market-auth-session',
    'password-policy',
    'security-guards',
    'security-review-regressions',
    'srp',
    'srp-auth-e2e',
    'srp-copy',
    'srp-kdf',
    'vault',
    'vault-devices',
    'vault-pairing',
    'vault-primitives',
    'vault-session',
    'theia-sync-api',
  ],
  'posts-feeds': [
    'post-text-helpers',
    'ai-index',
    'chunked-upload',
    'game-upload-e2e',
    'game-upload-execution-e2e',
    'composer-logic',
    'ai-tags',
    'ai-tags-e2e',
    'duplicate-posts',
    'foryou-language-affinity',
    'engagement-analytics',
    'iframe-reload',
    'link-preview',
    'link-preview-integration',
    'linucb',
    'media-comments',
    'notifications',
    'notifications-api',
    'pagination',
    'poll-state',
    'poll-images',
    'post-colors',
    'post-colors-api',
    'posts',
    'post-visibility',
    'post-visibility-cache',
    'pending-follow-visibility',
    'quote-notification-visibility',
    'recommendation-visibility',
    'recommendation-action-signals',
    'recommendation-ranking-adjustments',
    'recommendation-dwell',
    'reply-visibility',
    'visibility-quote-media',
    'visibility-read-paths',
    'remote-lookup',
    'zip-range',
    'recommendation',
    'recommended',
    'scheduled-posts',
    'scheduled-time',
    'search',
    'stamp-entitlement',
    'web-index',
    'tags',
    'tag-posts',
    'title-icon',
    'trust-score',
    'titles',
    'unique',
  ],
  'media-games': [
    'arcade-page',
    'arcade-html-title',
    'arcade-fullscreen',
    'arcade-game-handover',
    'media-stage-migration',
    'arcade-availability',
    'arcade-events',
    'attachments',
    'bug-reports',
    'clamav-payload',
    'container-result',
    'content-protection-security',
    'crowd',
    'crowd-callback-signature',
    'crowd-killswitch',
    'crowd-nsfw-binding',
    'crowd-orchestrator-url',
    'crowd-scan-file',
    'diagnostics',
    'embedding-outbox',
    'extract-zip-to-r2',
    'file-blocklist',
    'file-extensions',
    'file-features',
    'file-scan-race',
    'file-scan-schema',
    'file-scans',
    'game-loader',
    'game-loader-fallback',
    'game-loader-race',
    'game-loader-stream',
    'games-visibility-fixes',
    'game-sdk',
    'game-sdk-protocol-sync',
    'game-storage-migration',
    'game-titles',
    'game-versions',
    'i18n-bridge',
    'image-dimensions',
    'latest-game-payload',
    'legacy-sandbox-disabled',
    'media-cues',
    'media-editor-args',
    'media-moderation',
    'mime-guard',
    'multiplayer-api',
    'multiplayer-bridge',
    'multiplayer-client',
    'multiplayer-manager',
    'multiplayer-ticket',
    'multiplayer-worker-hibernation',
    'nsfw',
    'offline-client',
    'offline-games',
    'p2p-topology',
    'pdf-viewer',
    'pending-reap',
    'phash',
    'profile-media-reap',
    'rescreen-quarantined',
    'sandbox-preview-bridge',
    'sandbox-response-policy',
    'sandbox-visibility-gate',
    'translate',
    'wvfs-audio-mute',
    'wvfs-cookie-compat',
    'wvfs-game-url',
    'wvfs-image-cors',
    'wvfs-response-cache',
    'wvfs-source-revision',
    'zip-structure-validation',
    'zip-validation',
    'large-game-playback',
  ],
  activitypub: [
    'activitypub-ap-gaps',
    'ap-dlq-privacy',
    'federation-activity-shape',
    'handlers-pr512-fixes',
    'post-delete-visibility',
    'activitypub-delivery',
    'activitypub-delivery-guard',
    'engagement-federation',
    'activitypub-discovery',
    'activitypub-dlq-config',
    'activitypub-dlq-provision',
    'activitypub-inbox',
    'activitypub-inbox-handlers',
    'activitypub-reaction-sync',
    'activitypub-outbound-reactions',
    'activitypub-attachments',
    'federated-actions-api',
    'activitypub-inbox-integrity',
    'activitypub-note',
    'activitypub-signature',
    'remote-post-text-db',
    'signature',
  ],
  'platform-ui': [
    'modal-logic',
    'draft-visibility',
    'settings/app-update-notice-model',
    'settings/bottom-nav-model',
    'settings/category-specs',
    'settings/experimental-features',
    'settings/private-notes',
    'settings/reply-style',
    'settings/svelte-leaves',
    'settings/user-post-list-model',
    'settings/vault-unlock-state',
    'admin-analytics',
    'engagement-creator-analytics',
    'admin-nsfw',
    'android-origin',
    'android-version-code',
    'api-bridge-methods',
    'app-download',
    'api-origins',
    'app-update',
    'billing',
    'capacitor-security-config',
    'cc-range',
    'cc-webhook',
    'data-saver',
    'dataset-export',
    'deploy-config',
    'device-platform',
    'import-boundary',
    'left-nav-handlers',
    'left-nav-layout',
    'nav-items',
    'mail-routing',
    'mail-search',
    'maps',
    'maps-route',
    'maps-omt-route',
    'native-api',
    'native-crowd',
    'native-fetch',
    'profile-route-redirects',
    'ssr',
    'ssr-docs',
    'ssr-error-page',
    'ssr-game-seo',
    'ssr-jsonld',
    'ssr-legal-route',
    'ssr-localization',
    'ssr-meta',
    'ssr-nav',
    'ssr-routing',
    'ssr-share-tags',
    'push-vapid',
    'render-preset',
    'router',
    'status-transition',
    'tool-arcade-layout',
    'url-guard',
    'users',
    'view-nav',
    'web-push',
  ],
};

function collectTestNames(dir, prefix = '') {
  const names = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      // Nested suites are opt-in; render/integration/federation have their own
      // runners and must not be swept into the server-backed groups.
      if (entry.name === 'settings') {
        names.push(...collectTestNames(join(dir, entry.name), `${prefix}${entry.name}/`));
      }
    } else if (entry.name.endsWith('.test.ts')) {
      names.push(prefix + entry.name.slice(0, -'.test.ts'.length));
    }
  }
  return names;
}

const testNames = collectTestNames(join(root, 'tests')).sort();
const known = new Set(testNames);
const assigned = new Map();

for (const [group, files] of Object.entries(groups)) {
  for (const file of files) {
    if (!known.has(file)) {
      console.error(`Unknown test file in ${group}: tests/${file}.test.ts`);
      process.exit(1);
    }
    if (assigned.has(file)) {
      console.error(`tests/${file}.test.ts is assigned to both ${assigned.get(file)} and ${group}`);
      process.exit(1);
    }
    assigned.set(file, group);
  }
}

const missing = testNames.filter((file) => !assigned.has(file));
if (missing.length > 0) {
  console.error(`Unassigned test files: ${missing.join(', ')}`);
  process.exit(1);
}

const groupName = process.argv[2];
if (!groupName) {
  console.error(`Usage: npm run test:group -- <${Object.keys(groups).join('|')}>`);
  process.exit(1);
}

const files = groups[groupName];
if (!files) {
  console.error(`Unknown test group: ${groupName}`);
  process.exit(1);
}

const result = spawnSync(
  process.execPath,
  [
    '--test',
    '--experimental-strip-types',
    '--test-concurrency=1',
    ...process.argv.slice(3),
    ...files.map((file) => `tests/${file}.test.ts`),
  ],
  { cwd: root, stdio: 'inherit' },
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
