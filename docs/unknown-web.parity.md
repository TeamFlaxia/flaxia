# unkernel.dev (unknown-web) parity checklist

Oracle source: `tests/fixtures/unknown-web.oracle.json`, extracted from
`unkernel/web` (`unknown.dev`) source at the pinned build: `src/style.css`
(`@theme`, `:root` tokens), component structure, app registry
(`src/apps/index.ts` + `apps/<group>/*.ts`), keybindings.

**Constraints that always hold** (not negotiable): **not iframe, no React,
no Xfce, no X11, no X11 apps in the guest**; **Flaxia left nav on the left**;
**full width** like Arcade; the guest toolset is **the same** (unknown's
stock Debian image, same `wland` + `unknown` + kwvk/virgl + wisp + kwshm +
kwtty + persistence) — my shell is only a thinner Svelte chrome.

## Verified by oracle test (`tests/computers-oracle.browser.mjs`)

- not iframe / not React / no Xfce / no X11
- full width `max-width:100%`, Flaxia left nav on the **left**
- my PC-style structure present (`stage`/`desktop` + taskbar + Start + window list)
- **window sync** (`data-window-count`, `snapshotWindows`, `onWindowsChange`) — separate e2e `tests/computers.browser.mjs`
- reference fixture integrity (tokens `#000/#0a0a0a/#ededed/#52a8ff`, Geist, `--dock-h`, `--wm-*`, `--tb-h`, app groups, `Ctrl-A/Cmd-J`, `Alt+F9/F10/F11`, wisp, `memoryMiB=2048`, `kwvk`/`virgl` defaults)

## NOT yet at perfect `unknown.dev` parity (honest gaps — **not claimed complete**)

1. **My chrome is my own Svelte, not a port of `unknown-web`.** Structure/class
   names differ (`#app/#desktop/#workspace/#dock/#topbar` on unknown-web vs my
   `.computers-page/-stage/-desktop/-taskbar`). Pixel-perfect output is **not**
   proven. No `@fontsource` Geist bundling; my shell uses Flaxia fonts; my dark
   scheme is close to `#000/#0a0a0a/#ededed` but not audited per-property.
2. **"Windows-style taskbar" vs `unknown.dev`'s macOS-style `#dock` + `#topbar`.**
   unknown-web has a top menu bar + bottom Dock, not my Windows-style taskbar.
   I picked taskbar per the current UX requirement; not pixel-identical.
3. **Toolset**: `unknown-web` registry has ~50 apps (system inline + 11 groups:
   agents/tools/runtimes/servers/linux/browsers/desktop/games/media/gl; e.g.
   Chromium, Ladybird, Xfce-app, kmscube, `gl`, …). I expose a minimal set
   (Firefox + Terminal + Start/Logs/Power/Reset); the **guest toolset is the
   same stock image** but apps aren't all surfaced.
4. **Features in `unknown-web` not wired**: `wland` GPU source, `va` (VA-API),
   **`sound`**, `camera`, `usb`, `bluetooth`, `vsock preview + service
   workers`, snapshots, multi-distro, `?wisp=` routing/`fetchRoutes`, app
   `needs`/`packages` installs, `PREFIX` keybinding layer, `ControlCenter`,
   `DesktopSettings`, theming/dark-light, wallpaper, toasts/dialogs, drag&drop
   files, clipboard details, `kwshm` `copyout`, `xwayland` (we use **no X11**),
   suspend/resume, appwindows stacking effects. These need separate work.
5. **Left nav**: my Flaxia `.left-nav` on the left + full width — matching my
   requirement, but **not** unknown-web's borderless full-screen `#app`.
6. **Pixel diff is measured, not green.** `tests/computers-pixel-oracle.browser.mjs`
   pixel-compares my `/computers` against a real `unknown-web` reference
   screenshot (`tests/fixtures/unknown-web.reference.png`, captured from the
   locally-built reference app; **note `www.unknown.dev` publicly is NOT the
   unknown-web app**). Structural oracle checks pass; **measured pixel
   diff ratio ≈ 0.97 (not ≤ 0.02)** — my Svelte chrome vs `unknown-web`'s
   own output. `unknown.dev`/`www.unknown.dev` publicly is a different site;
   the oracle reference is the pinned local `unknown-web` build.
