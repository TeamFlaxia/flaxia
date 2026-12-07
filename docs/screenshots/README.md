# Flaxia Computers screenshots

Captured from the real app (native build + the built Debian image) in Chrome
for Testing under Playwright (1440x960). Regenerate with:

```sh
npm run build:native
PLAYWRIGHT_MODULE=<playwright> node --test tests/computers-shell.browser.mjs
```

The shell uses **XP.css** (`xp.css/dist/XP.css`, MIT), scoped to
`/computers`, over unkernel's real Wayland compositor (`wland`) and guest
terminal. Microsoft's assets (Bliss photo, logos, fonts) are not shipped:
the wallpaper is an original CSS sky/hill gradient.

## v3: unkernel's PC UI ported into the XP shell

- `computers-shell-desktop.png` — the booted desktop with the dock-like
  taskbar and a terminal window.
- `computers-shell-launcher.png` — the launcher: unkernel's app catalog in
  folders, with search.
- `computers-shell-settings.png` — Settings: unkernel's sections in an XP
  two-pane window.

## v1 (the earlier XP shell, kept for comparison)

- `computers-xp-desktop.png` — booted XP desktop: original sky/hill wallpaper,
  desktop icons, green `start` button and blue taskbar; Flaxia's own rails are
  hidden.
- `computers-xp-start.png` — the two-pane Start menu.
- `computers-xp-terminal.png` — XP window + command prompt running `uname -a`
  and `cat /etc/os-release` (Debian 13 trixie).
- `computers-xp-firefox.png` — Firefox as a `wland` window in the page,
  listed in the taskbar (end-to-end test artifact).
