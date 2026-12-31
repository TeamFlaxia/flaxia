# Flaxia Theia Workspace

Flaxia Theia gives every Flaxia account one portable Alpine Linux workspace
inside a normal Flaxia page (`/theia`), not an iframe:

- OS: Alpine Linux aarch64, built from unkernel's Alpine distro image
- Workspace: terminal (wterm over the guest pty) and framebuffer display
  (`/dev/fb0` / virtio-gpu)
- Harness: in-house, lightweight tool pipeline, approvals, event-sourced
  sessions, skills, plugins and provider presets
- Network: the guest's TCP through the Flaxia Wisp proxy
  (`wss://wisp.flaxia.app/`)
- Persistence: one account-scoped 4 GiB data disk in IndexedDB
- Access: Flaxia account required; one workspace per account

## Build the image

```sh
npm run build:theia-image
```

This builds `public/theia/alpine.erofs` from a pinned unkernel checkout
(`UNKERNEL_DIR` to reuse an existing one). Keep the `UNKERNEL_REF` in
`image/build.sh` in step with the `unkernel` dependency in the root
`package.json`. It needs the prerequisites listed in unkernel's
`guest/README` — **Node.js >= 24**, **Zig 0.16**, and the native build tools
(clang/LLVM, cmake, ninja) — plus network on the first run.

The image is gitignored; the route expects it at `/theia/alpine.erofs`. Upload
it to the `flaxia-content` R2 bucket:

```sh
npx wrangler r2 object put flaxia-content/theia/alpine.erofs \
  --file public/theia/alpine.erofs --content-type application/octet-stream
```

## Run

`/theia` is available to signed-in Flaxia accounts. The browser must support
JSPI and cross-origin isolation; `unkernel`'s `checkSupport()` reports what is
missing otherwise.

## Native compute host

The desktop app runs the same kernel outside the WebView: the Tauri native
compute layer starts `packages/flaxia-theia/host/unkernel-host.mjs` with the
bundled staged Node 26 runtime (verified >= 26 at staging time; no `PATH`
fallback) and `unkernel/node`. The host speaks the line JSON protocol defined
in `src/lib/theia/host-protocol.ts` (one request/response/event object per line
over stdin/stdout: `boot`, `exec`, `spawn`, `pty-write`, `pty-resize`,
`pty-close`, `sync`, `stop`, `reset`, `status`, `shutdown`), stores the data
disk as a sparse native file under `FLAXIA_NATIVE_DATA_DIR`, caches the distro
image downloaded from the HTTPS route, and stays headless (no display surface).
`src/lib/theia/native-host.ts` adapts it to the same kernel interface as the
WebView path. `stop` and `shutdown` flush the kernel before stopping; the Tauri
host sends `shutdown` and closes stdin before falling back to killing the
process.

Staging happens as part of `npm run build:desktop` via
`scripts/build-native-compute.mjs`, which copies `host/unkernel-host.mjs`, the
`unkernel` package (including `THIRD-PARTY.md`) and its licenses into
`src-tauri/native-compute/` (bundled as `$RESOURCES/native-compute`) along with
the Node runtime and the optional `flaxia-node-native` Crowd binary. Release
workflows do not stage `flaxia-node-native` yet, so shipped desktop releases
fall back to the WebView `/native-crowd` node. See `docs/native-compute.md` for
protocol details, fallback rules and limits.

## Licenses

- Flaxia Theia package and app code: AGPL-3.0-only (the Flaxia repo).
- unkernel SDK: MIT; unkernel kernel: GPL-2.0-only. Separate library.
- @wterm/dom: its own license (see the package).
- Alpine packages: their own licenses, under `/usr/share/doc/*` in the image.

Do not relicense unkernel. Keep its notices with the image.
