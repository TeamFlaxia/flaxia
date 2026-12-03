# Flaxia Computers

Flaxia Computers is the Flaxia feature that gives every Flaxia account one
portable aarch64 Linux PC:

- canonical image: **`flaxia-computers.erofs`**
- OS: **Debian 13 (trixie) aarch64**
- GUI: **Xfce 4.20** on X.Org's fbdev driver
- runtime: **unkernel** (`unkernel.wasm` + `unkernel/web`)
- persistence: one account-scoped `kwdata` disk
- access: Flaxia account required; one PC per account

## v1 (portable mode)

The browser runs the machine locally. The canonical image is read-only; all
changes go to `flaxia-computers-<account>-<digest>` in IndexedDB. Cross-device
snapshot sync is v2, not v1.

## Build the image

```sh
npm run build:computers-image
```

This clones pinned `TeamFlaxia/unkernel` and `TeamFlaxia/nextraos` checkouts
under `.cache/flaxia-computers` (unless `UNKERNEL_DIR` / `NEXTRAOS_DIR` are
set), stages NextraOS as `flaxia-computers`, adds X.Org and Xfce packages, and
writes:

```txt
public/computers/flaxia-computers.erofs
public/computers/distros.json
```

The image is intentionally gitignored. The `/computers` route expects it at
`/computers/flaxia-computers.erofs`.

## Run

`/computers` is available to signed-in Flaxia accounts. The browser must support
JSPI and cross-origin isolation; `unkernel`'s `checkSupport()` reports what is
missing otherwise.

## Licenses

- Flaxia Computers package and app code: AGPL-3.0-only (the Flaxia repo).
- unkernel SDK: MIT; unkernel kernel: GPL-2.0-only. Separate library.
- NextraOS: GPL-2.0-or-later, plus Debian package licenses.
- Debian packages: their own licenses, under `/usr/share/doc/*/copyright` in
  the image.

Do not relicense unkernel or NextraOS. Keep their notices with the image.
