# Flaxia Computers screenshots (v1)

Captured from the real app (native build + the built Debian image) in Chrome
for Testing under Playwright (1600x1000). Regenerate with
`npm run test:app:browser`, `npm run test:computers:browser`, and a local
Playwright script serving `dist` for the booted states.

The shell uses **XP.css** (`xp.css/dist/XP.css`, MIT), scoped to
`/computers`, over unkernel's real Wayland compositor (`wland`) and guest
terminal. Microsoft's assets (Bliss photo, logos, fonts) are not shipped:
the wallpaper is an original CSS sky/hill gradient.

- `computers-xp-desktop.png` — booted XP desktop: original sky/hill wallpaper,
  desktop icons, green `start` button and blue taskbar; Flaxia's own rails are
  hidden.
- `computers-xp-start.png` — the two-pane Start menu.
- `computers-xp-terminal.png` — XP window + command prompt running `uname -a`
  and `cat /etc/os-release` (Debian 13 trixie).
- `computers-xp-firefox.png` — Firefox as a `wland` window in the page,
  listed in the taskbar (end-to-end test artifact).
