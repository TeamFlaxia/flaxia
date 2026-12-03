# Flaxia Computers

- Status: v1 portable mode
- Updated: 2026-12-03
- Related: `packages/flaxia-computers/`, `src/routes/computers/`,
  `packages/flaxia-computers/image/build.sh`

Flaxia Computers is a Flaxia feature that gives every Flaxia account one
portable aarch64 Linux PC.

## Contract

| Item | v1 |
|---|---|
| Access | Flaxia account required |
| PCs per account | exactly one |
| Mode | portable (local browser execution) |
| Image | `flaxia-computers.erofs` |
| Architecture | aarch64 |
| OS | Debian 13 (trixie) |
| GUI | Xfce 4.20 |
| Runtime | unkernel (`unkernel/web`) |
| Base | NextraOS (pinned source) |
| Persistence | account-scoped `kwdata` disk |
| Cross-device sync | no (v2) |
| Shared running VM | no |

`portable` means the canonical image is identical for everyone, while changes
stay on the account's own data disk. v1 is not a shared, simultaneously
controlled machine. v2 adds snapshot sync so the same account can resume on
another device.

## Image

The base is NextraOS, a GPL-2.0-or-later Flaxia sub-service that builds a
Debian 13 aarch64 `nextra.erofs` for unkernel. Flaxia Computers does not merge
NextraOS into the Flaxia repository. It pins a NextraOS checkout and stages it
as a distro named `flaxia-computers`.

The build adds:

- X.Org on the framebuffer (`xserver-xorg`, fbdev, evdev)
- Xfce core (`xfce4-session`, `xfwm4`, `xfce4-panel`, `xfdesktop4`,
  `xfce4-settings`, `xfce4-terminal`, `thunar`)
- fonts, icon theme, DBus session tools, Mesa software GL

The image keeps NextraOS's `kw-init`, `kw-overlay`, `kwdata`, safe mode and
image-update behavior. Do not use `switch_root`; the overlay root depends on
`pivot_root`.

## Runtime

`src/lib/computers/runtime.ts` boots unkernel in a Web Worker, attaches a
canvas to `/dev/fb0`, forwards keyboard/mouse events through kwinput, starts
X.Org on the fbdev driver, then starts Xfce through `dbus-run-session`.

The SDK import is dynamic; the Flaxia shell does not load the unkernel bundle
on other routes. `checkSupport()` gates boot.

## Persistence

The account-scoped disk name is derived from the server-provided Flaxia
session id: a sanitized id prefix plus a 64-bit FNV-1a digest of the id, so
distinct accounts can never collide on one disk:

```txt
name = flaxia-computers-<sanitized-id>-<fnv1a64-hex>
version = v1
```

The default `kwdata` store is not shared between Flaxia accounts. Never clear
unkernel's `kwdisk/kwdata-v1` / `kwdisk:kwdata-v1` stores implicitly.

## Headers

`/computers` and its image need:

```txt
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
Cross-Origin-Resource-Policy: same-origin
```

These are scoped to Computers in `_headers`, the dev server, and
`src/hooks.server.ts`. They are not site-wide because COEP would break
third-party images and frames elsewhere in Flaxia.

## v2

v2 adds account-scoped snapshots:

- `unkernel` `snapshot({ commit })` / `sync()`
- R2 `BlobStore` for snapshots, D1 metadata
- machine id, generation, kernel fingerprint, disk identity, device set
- lease/lock so only one writer touches the disk at a time
- restore on the same kernel build, CPU count, devices and unchanged disk

v2 remains portable: one account, one PC, one writer at a time.
