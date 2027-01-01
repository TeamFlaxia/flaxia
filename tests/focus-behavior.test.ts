// Focus behaviour guard: the post button, composer and modals must not steer
// focus programmatically (no initial focus, focus trap or focus restoration)
// and must not paint focus rings / focus-dependent layout shifts. Functional
// keyboard focus in menus, settings and search stays out of scope.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const FOCUS_MANAGED_SURFACES = [
  'src/lib/svelte/ui/Dialog.svelte',
  'src/lib/svelte/PostModal.svelte',
  'src/lib/svelte/AddStampModal.svelte',
  'src/lib/svelte/PostComposer.svelte',
  'src/lib/svelte/ReplyComposer.svelte',
  'src/lib/svelte/media/ImageLightbox.svelte',
  'src/lib/svelte/media/VideoComments.svelte',
  'src/lib/modal-overlay.ts',
  'src/lib/modals/modal-behavior.ts',
  'src/lib/confirm-dialog.ts',
  'src/lib/prompt-dialog.ts',
];

test('dialogs, modals and composers do not manage focus programmatically', () => {
  for (const path of FOCUS_MANAGED_SURFACES) {
    const source = read(path);
    assert.doesNotMatch(source, /\.focus\s*\(/, `${path} must not call .focus()`);
    assert.doesNotMatch(source, /previouslyFocused/, `${path} must not capture/restore previouslyFocused`);
    assert.doesNotMatch(source, /getTabbableElements/, `${path} must not query tabbable elements for a focus trap`);
    assert.doesNotMatch(source, /captureFocus|restoreFocus/, `${path} must not keep capture/restore focus helpers`);
    assert.doesNotMatch(source, /tabIndex\s*=\s*-1/, `${path} must not add a programmatic focus target`);
  }
});

test('modal surfaces delegate Escape to the shared modal stack', () => {
  const surfaces = [
    'src/lib/svelte/ui/Dialog.svelte',
    'src/lib/svelte/PostModal.svelte',
    'src/lib/svelte/media/ImageLightbox.svelte',
    'src/lib/modal-overlay.ts',
    'src/lib/modals/modal-behavior.ts',
    'src/lib/confirm-dialog.ts',
    'src/lib/prompt-dialog.ts',
    'src/lib/shortcut-sheet.ts',
    'src/lib/svelte/AddStampModal.svelte',
    'src/lib/svelte/FollowerListModal.svelte',
    'src/lib/svelte/CrowdConsentModal.svelte',
    'src/lib/svelte/EditProfileModal.svelte',
    'src/lib/svelte/arcade/ArcadeCommentsPanel.svelte',
    'src/lib/svelte/arcade/ArcadeReportModal.svelte',
    'src/lib/svelte/AdminAdsTab.svelte',
    'src/lib/svelte/CommandPalette.svelte',
  ];
  for (const path of surfaces) {
    const source = read(path);
    assert.doesNotMatch(source, /getModalCount\(\)\s*>\s*1/, `${path} must not use the modal-count > 1 guard`);
    assert.doesNotMatch(
      source,
      /(?:key\s*(?:===|!==)\s*['"]Escape['"]|case\s+['"]Escape['"])/,
      `${path} must not attach its own Escape keydown handling`,
    );
  }
  for (const path of [
    'src/lib/svelte/ui/Dialog.svelte',
    'src/lib/svelte/PostModal.svelte',
    'src/lib/modal-overlay.ts',
    'src/lib/modals/modal-behavior.ts',
    'src/lib/shortcut-sheet.ts',
    'src/lib/svelte/AddStampModal.svelte',
    'src/lib/svelte/FollowerListModal.svelte',
    'src/lib/svelte/CrowdConsentModal.svelte',
    'src/lib/svelte/EditProfileModal.svelte',
    'src/lib/svelte/arcade/ArcadeCommentsPanel.svelte',
    'src/lib/svelte/arcade/ArcadeReportModal.svelte',
    'src/lib/svelte/AdminAdsTab.svelte',
  ]) {
    assert.doesNotMatch(
      read(path),
      /addEventListener\(\s*['"]keydown['"]/,
      `${path} must not keep a keydown listener only for Escape`,
    );
  }
  for (const path of [
    'src/lib/svelte/ui/Dialog.svelte',
    'src/lib/svelte/PostModal.svelte',
    'src/lib/svelte/media/ImageLightbox.svelte',
    'src/lib/modal-overlay.ts',
    'src/lib/modals/modal-behavior.ts',
    'src/lib/confirm-dialog.ts',
    'src/lib/prompt-dialog.ts',
    'src/lib/svelte/AddStampModal.svelte',
    'src/lib/svelte/FollowerListModal.svelte',
    'src/lib/svelte/CrowdConsentModal.svelte',
    'src/lib/svelte/EditProfileModal.svelte',
    'src/lib/svelte/arcade/ArcadeCommentsPanel.svelte',
    'src/lib/svelte/arcade/ArcadeReportModal.svelte',
  ]) {
    assert.match(read(path), /onEscape/, `${path} must pass onEscape to the modal stack`);
  }

  const state = read('src/lib/modal-state.ts');
  assert.match(
    state,
    /addEventListener\(\s*['"]keydown['"],\s*[A-Za-z0-9_]+,\s*true\s*\)/,
    'modal-state installs one capture-phase keydown listener',
  );
  assert.match(state, /stopImmediatePropagation\(\)/, 'the shared Escape handler stops other listeners');
  assert.match(state, /consumeModalEscape/, 'the shared Escape handler routes through consumeModalEscape');
});

test('command palette focuses its own search input on open', () => {
  const palette = read('src/lib/svelte/CommandPalette.svelte');
  assert.doesNotMatch(palette, /data-autofocus/, 'the inert data-autofocus attribute is removed');
  assert.match(palette, /inputEl\?\.focus\(/, 'the palette focuses its search input when it opens');
});

test('Dialog and lightbox markup do not make the container a focus target', () => {
  for (const path of ['src/lib/svelte/ui/Dialog.svelte', 'src/lib/svelte/media/ImageLightbox.svelte']) {
    const source = read(path);
    assert.doesNotMatch(source, /tabindex\s*=\s*"-1"/, `${path} must not set tabindex="-1" on the dialog root`);
  }
  const dialog = read('src/lib/svelte/ui/Dialog.svelte');
  assert.doesNotMatch(dialog, /data-autofocus/, 'Dialog must not look for an autofocus target');
});

test('composer flows never focus a composer or the post list', () => {
  const forbidden = [
    [/rootComposer\?\.focus\s*\(/, 'ThreadPage must not focus the root composer'],
    [/replyComposer\?\.focus\s*\(/, 'PostCard must not focus the inline reply composer'],
    [/postList\?\.focus\s*\(/, 'Timeline must not focus the post list'],
  ];
  for (const [pattern, message] of forbidden) {
    for (const path of [
      'src/lib/svelte/ThreadPage.svelte',
      'src/lib/svelte/PostCard.svelte',
      'src/lib/svelte/Timeline.svelte',
    ]) {
      assert.doesNotMatch(read(path), pattern as RegExp, `${path}: ${message}`);
    }
  }
  const postCard = read('src/lib/svelte/PostCard.svelte');
  assert.doesNotMatch(postCard, /composer\??\.focus\s*\(/, 'PostCard must not focus a composer');
  const timeline = read('src/lib/svelte/Timeline.svelte');
  assert.doesNotMatch(timeline, /composer\??\.focus\s*\(/, 'Timeline must not focus a composer');
});

test('ModalOverlay no longer exports a tab-trap helper', () => {
  const overlay = read('src/lib/modal-overlay.ts');
  assert.doesNotMatch(overlay, /export\s+function\s+getTabbableElements/, 'getTabbableElements is removed');
  assert.doesNotMatch(overlay, /TABBABLE_SELECTOR/, 'the tabbable selector is removed');
  const behavior = read('src/lib/modals/modal-behavior.ts');
  assert.doesNotMatch(behavior, /initialFocus/, 'modal behaviour no longer accepts an initial focus target');
});

test('global focus rings are removed', () => {
  const foundation = read('src/styles/redesign/foundation.css');
  const rule = foundation.match(
    /:is\(a, button, input, select, textarea, summary, \[tabindex\]\):focus-visible\s*\{([^}]*)\}/,
  );
  assert.ok(rule, 'foundation.css keeps the global focus-visible rule');
  assert.match(rule[1], /outline:\s*none/, 'the global focus-visible rule must not draw an outline');

  const main = read('src/styles/main.css');
  assert.doesNotMatch(
    main,
    /:focus-visible\s*\{[^}]*outline:\s*2px\s+solid\s+var\(--accent-text\)/,
    'main.css must not paint the green keyboard focus outline',
  );
  assert.doesNotMatch(main, /:focus-visible\s*\{[^}]*outline:\s*2px/, 'main.css must not paint focus outlines');

  const motion = read('src/styles/redesign/motion.css');
  assert.doesNotMatch(motion, /:focus-visible\s*\{[^}]*outline/, 'motion.css must not paint dark-theme focus outlines');
});

test('composer CSS has no focus ring or focus-dependent layout shift', () => {
  const composer = read('src/styles/redesign/composer.css');
  assert.doesNotMatch(composer, /:focus-within/, 'composer.css must not style :focus-within');
  assert.doesNotMatch(composer, /:not\(:focus-within\)/, 'composer.css must not collapse layout without focus');
  assert.doesNotMatch(composer, /outline:\s*2px/, 'composer.css must not draw a 2px focus outline');
  assert.doesNotMatch(
    composer,
    /:focus\s*\{[^}]*(?:border-color|background|box-shadow|color|filter)/,
    'composer.css must not decorate :focus with border/background/shadow/colour',
  );
  assert.doesNotMatch(
    composer,
    /\.reply-composer-textarea:focus\s*\{/,
    'reply composer textarea keeps no :focus decoration',
  );
});

test('timeline, shell, pages and overlays do not draw focus rings', () => {
  const timeline = read('src/styles/redesign/timeline.css');
  assert.doesNotMatch(
    timeline,
    /\.post-card:focus-within\s*\{[^}]*box-shadow/,
    'post cards must not show a focus ring',
  );
  assert.doesNotMatch(timeline, /\.post-card:focus-within/, 'post cards must not style :focus-within');
  assert.doesNotMatch(timeline, /:focus-visible\s*\{[^}]*outline/, 'timeline.css must not draw focus outlines');

  const main = read('src/styles/main.css');
  assert.doesNotMatch(
    main,
    /\.reply-composer-textarea:focus\s*\{/,
    'main.css must not decorate the reply composer textarea on :focus',
  );

  const legacyOverrides = read('src/styles/legacy/overrides.css');
  assert.doesNotMatch(
    legacyOverrides,
    /\.post-card:focus-within/,
    'legacy overrides must not style post cards on :focus-within',
  );

  const shell = read('src/styles/redesign/shell.css');
  assert.doesNotMatch(
    shell,
    /\.nav-post-button:focus-visible\s*\{[^}]*outline/,
    'the post button must not show a focus outline',
  );
  assert.doesNotMatch(shell, /:focus-visible\s*\{[^}]*outline/, 'shell.css must not draw focus outlines');

  const pages = read('src/styles/redesign/pages.css');
  assert.doesNotMatch(
    pages,
    /\.settings-switch:focus-visible\s*\{[^}]*outline/,
    'the settings switch must not show a green focus outline',
  );
  assert.doesNotMatch(pages, /:focus-visible\s*\{[^}]*outline/, 'pages.css must not draw focus outlines');

  const overlays = read('src/styles/redesign/overlays.css');
  assert.doesNotMatch(
    overlays,
    /:focus-within\s*\{[^}]*box-shadow:\s*var\(--shadow-ring\)/,
    'overlays must not draw focus rings',
  );
  assert.doesNotMatch(
    overlays,
    /:focus-visible\s*(?:~[^{]+)?\{[^}]*box-shadow:\s*var\(--shadow-ring\)/,
    'overlays must not draw focus rings on controls',
  );
});
