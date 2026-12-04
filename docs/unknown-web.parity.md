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
   names are being aligned (`app`/`desktop`/`workspace` + `topbar`/`dock`; my
   `computers-*` aliases retained); exact per-property audit isn't done. No
   `@fontsource` Geist bundling; my shell uses Flaxia fonts; dark scheme is
   close to `#000/#0a0a0a/#ededed` but not byte-identical CSS.
2. **macOS-style `#dock` + `#topbar`.** `unknown-web` has a top menu bar +
   bottom Dock; my invented Windows-style taskbar is being replaced to match
   (`computers-dock`/`dock`, `computers-topbar`/`topbar`, aliases retained).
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
6. **NOT byte-identical CSS.** Goal is **same layout + same look + same
   features**, not CSS-text match. (An earlier pixel-screenshot-diff oracle
   was removed; `unknown-web` is React + borderless `#app`, my shell is
   Svelte inside Flaxia, so pixel-identical can't be claimed.) Structure is
   being aligned to `unknown-web` names (`app` / `desktop` / `workspace` /
   `topbar` + `dock`, my `computers-*` aliases retained); my own invented
   **Windows-style taskbar is being replaced by `unknown-web`'s macOS-style
   `#dock` + `#topbar`. `unknown-web` `#app` can't nest (Flaxia root is
   `#app`, not iframe + left-nav).
   **`www.unknown.dev` publicly is NOT the unknown-web app**; oracle
   reference = pinned local `unknown-web` build.
