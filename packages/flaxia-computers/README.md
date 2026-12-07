# Flaxia Computers

Flaxia Computers gives every Flaxia account one portable Debian 13 PC inside a
normal Flaxia page (`/computers`), not an iframe:

- OS: Debian 13 (trixie) aarch64, from unkernel's stock image
- Desktop: unkernel's own Wayland compositor (`wland`), apps as windows in the
  page — no Xfce; the only X11 path is Minecraft's Display (guest Xorg)
- UI: the Flaxia Svelte page (Svelte 5 + scoped XP.css), no React
- Apps: Firefox, OpenCode (terminal), Minecraft Java 1.16.5 (X11 Display)
- Sound: the guest's ALSA through `createAudioOut` (user-gesture enable)
- Network: the guest's TCP through a Wisp proxy (v1: `wss://wisp.unkernel.dev`)
- Persistence: one account-scoped 4 GiB `kwdata` disk
- Access: Flaxia account required; one PC per account

## v2

A PC-like desktop where a terminal runs `uname -a` / `cat /etc/os-release`,
Firefox opens a Google search, OpenCode opens in a terminal, and Minecraft
1.16.5 reaches its title screen in the Display window. Changes stay on the
account's data disk: the image is read-only. Cross-device snapshots and a
Flaxia-owned Wisp proxy are later work.

## Build the image

```sh
npm run build:computers-image
```

This builds `public/computers/debian.erofs` from a pinned unkernel checkout
(`UNKERNEL_DIR` to reuse an existing one). It needs **Node.js >= 24**, **Zig
0.16**, and **clang >= 21 with the LLVM tools** (`clang++`, `ld.lld`,
`llvm-ar/nm/objcopy/objdump/ranlib/readelf/strip`) plus cmake and ninja: the
same prerequisites as unkernel's `setup.sh`. It needs network on the first
run: Debian's tarball and packages, wlandr, and unkernel's base bundle. The
image is gitignored; the route expects it at `/computers/debian.erofs`.

## Run

`/computers` is available to signed-in Flaxia accounts. The browser must support
JSPI and cross-origin isolation; `unkernel`'s `checkSupport()` reports what is
missing otherwise.

## Licenses

- Flaxia Computers package and app code: AGPL-3.0-only (the Flaxia repo).
- unkernel SDK: MIT; unkernel kernel: GPL-2.0-only. Separate library.
- wland: MPL-2.0 AND MIT. The guest relay is pinned by unkernel's Debian distro.
- @wterm/dom: its own license (see the package).
- Debian packages: their own licenses, under `/usr/share/doc/*/copyright` in
  the image.

Do not relicense unkernel or wland. Keep their notices with the image.
