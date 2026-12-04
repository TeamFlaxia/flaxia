# Flaxia Computers screenshots (v1)

Captured from the real app (native build + the built Debian image) in Chrome
for Testing under Playwright (1600x1000 unless noted). Regenerate with
`npm run test:app:browser` (layout) and `npm run test:computers:browser`
(real Wayland window), or a local script serving `dist`.

- `computers-desktop.png` — booted PC: full-width, left nav on the right,
  Windows-style taskbar with clock/power.
- `computers-start.png` — the taskbar Start menu open.
- `computers-terminal.png` — the terminal shell running `uname -a` and
  `cat /etc/os-release` (Debian 13 trixie).
- `computers-firefox.png` (1400x1000) — Firefox as a `wland` window in the
  page, listed in the taskbar (end-to-end test artifact).
