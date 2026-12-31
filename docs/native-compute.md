# Native compute host

- Status: implemented (2026-12-31)
- Applies to: Tauri desktop (`src-tauri/`), Capacitor plugin contract, Theia Workspace (`/theia`) and the Crowd node
- Code: `src-tauri/src/native_compute.rs`, `src-tauri/src/native_compute/host.rs`, `src/lib/native-compute.ts`, `src/lib/theia/native-host.ts`, `src/lib/crowd-native-host.ts`, `packages/flaxia-theia/host/unkernel-host.mjs`, `scripts/build-native-compute.mjs`

## 1. Purpose

Native app versions previously ran heavy compute inside the WebView: the Crowd
node as a multi-gigabyte WASM bundle and the Theia kernel as `unkernel/web`.
The Tauri desktop app now hosts both outside the WebView:

- **Crowd** runs as the native `flaxia-node-native` process only when a binary is
  explicitly staged (`FLAXIA_NODE_NATIVE_BIN` or a local sibling `flaxia-crowd`
  release build). Shipped release builds do not bundle `flaxia-node-native`
  yet: release workflows use the Node 26 runtime staged by `build:desktop` for
  the Theia kernel host, continue to fall back to the WebView `/native-crowd`
  Crowd node, and only enable native Crowd when that binary is staged.
- **Theia** runs `unkernel/node` in a dedicated Node 26 process
  (`packages/flaxia-theia/host/unkernel-host.mjs`).

The WebView keeps the UI, consent flows and protocol client. The kernel and the
Crowd node get a real process boundary, native file-backed disks and a Node
runtime with JSPI/memory64 support, so the page no longer needs COOP/COEP or a
worker for the native path. Browsers keep the WebView path unchanged.

## 2. Architecture

```text
┌──────────────────────────── WebView (flaxia.app / tauri://localhost) ───────────────────────────┐
│  src/lib/native-compute.ts       NativeComputeBridge (platform: tauri | capacitor)              │
│    status() crowdStart() crowdStop() unkernelStart() unkernelRequest(line) unkernelStop()       │
│    onUnkernelLine(handler)                                                                       │
│  src/lib/crowd-native-host.ts    NativeCrowdController (consent + lifecycle)                     │
│  src/lib/theia/native-host.ts    bootNativeTheiaHost / resetNativeTheiaDisk                      │
└───────────────┬──────────────────────────────────────────────────────────────────────────────────┘
                │ Tauri invoke / event listen                 │ Capacitor plugin contract
┌───────────────▼─────────────────────────────┐  ┌────────────▼────────────────────────────────────┐
│ src-tauri/src/native_compute.rs             │  │ window.Capacitor.Plugins.FlaxiaCompute           │
│  native_compute_status                      │  │  status / crowdStart / crowdStop /                │
│  crowd_native_start / crowd_native_stop     │  │  unkernelStart / unkernelRequest / unkernelStop  │
│  unkernel_native_start / _request / _stop   │  │  addListener('unkernel', …)                       │
│  event: native-compute://unkernel           │  │  (no plugin shipped yet)                          │
└───────┬──────────────────────┬──────────────┘  └───────────────────────────────────────────────────┘
        │ spawn / stdin lines  │ spawn / stdin lines
┌───────▼───────────────┐  ┌───▼───────────────────────────────────────────────────────────────┐
│ flaxia-node-native    │  │ node packages/flaxia-theia/host/unkernel-host.mjs                  │
│ (Crowd native node)   │  │ unkernel/node — line JSON protocol over stdin/stdout               │
│ config: node.toml     │  │ data: FLAXIA_NATIVE_DATA_DIR (file-backed disk, image cache)       │
└───────────────────────┘  └────────────────────────────────────────────────────────────────────┘
```

### Tauri commands and events

`src-tauri/src/native_compute.rs` exposes six commands:

| Command | Arguments | Result |
| --- | --- | --- |
| `native_compute_status` | — | `{ crowd, unkernel }`, each `NativeHostStatus` |
| `crowd_native_start` | `{ config: { orchestratorUrl, siteId, participate, capabilities } }` | `{ running, pid }` |
| `crowd_native_stop` | — | `{ running, pid }` |
| `unkernel_native_start` | — | `NativeHostStatus` |
| `unkernel_native_request` | `{ line: string }` | `null` (writes one protocol line to stdin) |
| `unkernel_native_stop` | — | `NativeHostStatus` |

`NativeHostStatus` is `{ available, running, capabilities, version, detail }`
(`camelCase` on the wire). The only event channel is
`native-compute://unkernel`; its payload is the raw JSON line string emitted by
the host's stdout. The Rust thread emits `{"event":"host-eof"}` when stdout
closes. Crowd logs go to `<dataRoot>/crowd.log`; the kernel host log goes to
`<dataRoot>/unkernel.log` (there is no separate Crowd log event). The bridge
normalizes malformed status payloads to `available: false` and empty arrays.

`compute_dir()` resolves the staged host directory from
`FLAXIA_NATIVE_COMPUTE_DIR`, `app.path().resource_dir()/native-compute`, or
`app.localDataDir/native-compute`. Rust spawns fixed binaries only: the staged
`flaxia-node-native` or the staged `node` runtime with the fixed `host.mjs`
script. There is no shell command surface from the WebView.

### Line JSON protocol

The page and `unkernel-host.mjs` exchange one JSON object per line
(`src/lib/theia/host-protocol.ts`):

- Request: `{"id": 1, "method": "boot", "params": {…}}`
- Response: `{"id": 1, "result": {…}}` or
  `{"id": 1, "error": {"code": "unsupported", "message": "…", "support": {…}}}`
- Event: `{"event": "pty-output", "data": {…}}` (no `id`)

Methods: `boot`, `exec`, `spawn`, `pty-write`, `pty-resize`, `pty-close`,
`sync`, `stop`, `reset`, `status`, `shutdown`. Events: `progress` (`{stage, loaded?, total?,
…}`), `log` (string), `exited` (`{code}`), `pty-output` (`{ptyId, data}` where
`data` is base64), `pty-exit` (`{ptyId}`), `host-eof`. The client adapter maps
`host-eof` to a rejected pending request and closes ptys. `stop` flushes the
disk (`sync`) before stopping the kernel, and `shutdown` flushes gracefully
(then the process exits after the response is flushed); stdin close and
SIGTERM/SIGINT run the same flush path once.

Error codes returned by the host include `unsupported` (with a support report),
`already-running`, `locked` (another live process owns the pid lock file),
`running` (`reset` while a kernel is running), `invalid-image`, `not-running`,
`missing-account`, `method-not-found`. The client adapter rejects pending calls
with `host-eof` when the process ends unexpectedly and adds `code`/`support` to
Error objects.

### Capacitor plugin contract

Capacitor has no native compute plugin shipped yet. `src/lib/native-compute.ts`
resolves `window.Capacitor.Plugins.FlaxiaCompute` only on a native platform and
only when both `status()` and `crowdStart()` exist:

- `status()`
- `crowdStart(options)` / `crowdStop()`
- `unkernelStart()` / `unkernelRequest({ line })` / `unkernelStop()`
- `addListener('unkernel', handler)` returning a removable subscription

`unkernel` listener data may be a raw string line or `{ line }`. Without the
plugin, Capacitor keeps the WebView Crowd node blocked
(`canRunFlaxiaNode()` is false) and Theia falls back to the WebView path (or
reports unsupported if browser support fails).

### Fallback rules

- **Crowd, Tauri:** native `flaxia-node-native` only when a binary is explicitly
  staged via `FLAXIA_NODE_NATIVE_BIN` (or a local sibling `flaxia-crowd` release
  build); **shipped release builds do not bundle `flaxia-node-native` yet** —
  the release workflows do not stage it and the default sibling path does not
  exist in CI checkouts — so Tauri release builds fall back to the WebView
  `/native-crowd` node.
- **Crowd, Capacitor:** native plugin only; otherwise not runnable.
- **Theia:** native host when `unkernel.available` is true (bundled `node` and
  `unkernel/host.mjs` staged); otherwise the WebView `unkernel/web` path
  (browser or unstaged desktop build).

## 3. Native kernel host superpowers

- **File-backed data disk.** The native host creates a sparse native disk file
  from the kernel's bundled template via `createImageFromKwsparse` at
  `<dataDir>/accounts/<account>/<disk>.img` (not IndexedDB).
- **Cross-window lock.** `<dataDir>/accounts/<account>/<disk>.lock` stores the
  owner pid with exclusive create; a live pid returns `locked`, a stale pid is
  reclaimed. `boot` acquires the lock before any distro download or data-disk
  work (a locked workspace creates/modifies no disk), and `reset` holds the same
  lock while deleting.
- **Data directory.** Defaults to `FLAXIA_NATIVE_DATA_DIR`; Tauri uses
  `app_local_data_dir/native-compute/theia`. `reset` removes the `.img` and
  `.kwsnap` files, refuses while the kernel is running/stopping (`running`), and
  refuses while another live process holds the lock (`locked`).
- **Distro image cache.** When `imageUrl` is an HTTP(S) URL, the host downloads
  it to `<dataDir>/images/<name>` (per-process `.part-<pid>` temp file and atomic
  rename; concurrent losers discard their temp when the final file appears,
  progress events). Only `https://` or loopback `http://` (`localhost`,
  `127.0.0.1`, `[::1]`, `::1`) are accepted; other schemes/hosts fail with
  `invalid-image`. An empty URL uses the kernel's bundled distro, and non-URL
  paths are passed through.
- **Wisp networking.** `wispServers` (`ws://`/`wss://` only) select the wisp net
  backend; `net.kind = 'net'`, backend `wisp`. The runtime requests the ticket
  before both WebView and native boot (native falls back to the absolute
  `https://flaxia.app/api/theia/wisp-ticket` endpoint through the native cookie
  jar), then appends `?ticket=…`.
- **`worker: false`.** The kernel runs directly in the native Node process (no
  Web Worker). `vsock` and `shm` are enabled, console is `120x30`, and Theia
  stays headless (no display surface, virtio-gpu, GL or Vulkan).
- **Readiness and cleanup.** `exec` returns `{exitCode, signal, stdout, stderr}`;
  the Theia runtime polls `sh -c true` until the guest answers. `stop` syncs
  then stops the kernel, emits the `exited` event, releases the lock and clears
  ptys; stdin close, SIGTERM/SIGINT, or the `shutdown` RPC flush (`sync` + `stop`
  with a timeout) and exit. The Rust host sends the `shutdown` line and closes
  stdin before waiting up to ~6 s (then kills the unkernel child), and sends
  SIGTERM to Crowd before waiting up to ~5 s (then kills it).

## 4. Staging

`npm run build:desktop` runs `node scripts/build-native-compute.mjs` after the
native web/Crowd builds. Staging refuses to run on Node < 26 (checked even when
`FLAXIA_NATIVE_COMPUTE_SKIP_NODE=1`). The script cleans everything except
`.gitkeep` in the output directory and stages:

- `unkernel/host.mjs` (copy of `packages/flaxia-theia/host/unkernel-host.mjs`)
- `unkernel/node_modules/unkernel/{package.json,dist/,LICENSE*,THIRD-PARTY.md}`
  (missing `THIRD-PARTY.md` fails staging)
- `node` (the current runtime, unless `FLAXIA_NATIVE_COMPUTE_SKIP_NODE=1`; the
  staged executable path is checked before copying)
- `flaxia-node-native` from `FLAXIA_NODE_NATIVE_BIN`, else sibling
  `../flaxia-crowd/packages/node-native/target/release/flaxia-node-native`
  (optional; when absent it warns and the Tauri build falls back to the WebView
  node). Release workflows do not stage this binary, so shipped release builds
  do not bundle `flaxia-node-native` yet.
- `manifest.json`: `{ node, unkernel: { version }, crowd: { version,
  capabilities: ['image-process'], source } | null }`

The bundled Node runtime (>= 26) is the only Node the host uses: Rust never
falls back to `PATH`; `NativeHostStatus.unkernel.available` requires both
`unkernel/host.mjs` and the bundled `node` executable. `unkernel_native_start`
fails with "The bundled Node 26 runtime is not staged; run build:desktop" when
missing.

Environment overrides: `FLAXIA_NATIVE_COMPUTE_OUT` (default
`src-tauri/native-compute`), `FLAXIA_NODE_NATIVE_BIN`,
`FLAXIA_NODE_NATIVE_VERSION`, `FLAXIA_NATIVE_COMPUTE_SKIP_NODE`. Tauri bundles
`native-compute/` as a resource (`src-tauri/tauri.conf.base.json`) so it lands
under `$RESOURCES/native-compute`; `src-tauri/.gitignore` ignores staged files
except `.gitkeep`.

## 5. Security limits

- Host request lines are limited to 64 KiB (`MAX_HOST_LINE_BYTES = 65_536`),
  non-empty, and may not contain `\n` or `\r`.
- The WebView cannot run arbitrary shell commands: Tauri starts fixed programs
  and only forwards line-protocol JSON to stdin. The Theia host runs fixed
  methods; guest commands go through the unkernel guest, and the Theia tool
  path uses the guest `user` account.
- Crowd config is generated as TOML with validation: orchestrator URL must be
  `https://` (plain `http://` only for loopback `localhost`/`127.0.0.1`/`[::1]`),
  no credentials, query or fragment; site id is 1–128 characters without control
  characters; values escape backslashes/quotes and reject control characters.
- Host processes run with the desktop user's privileges; no elevation is used.
- Distro images must be HTTPS or loopback HTTP; Wisp servers must be `ws(s)://`.
- Capabilities are never fabricated: the native Crowd node advertises only
  `image-process` today. There is no Light Inference (`runLocalAiInference`,
  `isAiModelPreloaded`, `preloadAiModel`) on the native host; callers fall back
  to coordinator routing.
- The native kernel is headless only — there is no display surface, frame
  capture or evdev input.

## 6. Verification

```sh
node --test --experimental-strip-types \
  tests/native-compute.test.ts \
  tests/native-crowd-host.test.ts \
  tests/native-compute-build.test.ts \
  tests/theia-native-host.test.ts

# Rust host supervision tests (std-only module)
rustc --edition 2021 --test src-tauri/src/native_compute/host.rs

# Manual smoke: staged build boots Theia and Crowd on desktop
npm run build:desktop
# launch the desktop app, open /theia, run a command, then reset the disk and
# toggle Crowd consent in Settings
```

The Node suites cover command/event mapping, consent/lifecycle, staging and
manifest output, adapter normalization, and a full `unkernel-host.mjs` process
test (boot, duplicate boot, exec, pty stream, running reset refusal, stop with
`exited`, disk reset, lock cleanup).
