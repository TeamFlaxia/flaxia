import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(import.meta.dirname, '..');

function truthy(value) {
  return value === '1' || String(value ?? '').toLowerCase() === 'true';
}

function platformBinaryName(platform, base) {
  return platform === 'win32' ? `${base}.exe` : base;
}

export function stageNativeCompute(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const log = options.log ?? ((line) => console.log(line));
  const warn = options.warn ?? ((line) => console.error(line));
  const root = options.root ?? repoRoot;
  const nodeExecutable = options.nodeExecutable ?? process.execPath;

  const nodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '', 10);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 26) {
    throw new Error(`Node 26 or newer is required to stage the native kernel host (found v${process.versions.node})`);
  }

  const outDir =
    options.outDir ??
    (env.FLAXIA_NATIVE_COMPUTE_OUT
      ? resolve(root, env.FLAXIA_NATIVE_COMPUTE_OUT)
      : resolve(root, 'src-tauri/native-compute'));

  mkdirSync(outDir, { recursive: true });
  for (const entry of readdirSync(outDir)) {
    if (entry === '.gitkeep') continue;
    rmSync(join(outDir, entry), { recursive: true, force: true });
  }

  const hostSource = resolve(root, 'packages/flaxia-theia/host/unkernel-host.mjs');
  if (!existsSync(hostSource)) {
    throw new Error(`Native unkernel host script is missing: ${hostSource}`);
  }
  const unkernelOut = join(outDir, 'unkernel');
  mkdirSync(unkernelOut, { recursive: true });
  cpSync(hostSource, join(unkernelOut, 'host.mjs'));

  const unkernelSource = resolve(root, 'node_modules/unkernel');
  const unkernelPackagePath = join(unkernelSource, 'package.json');
  const unkernelDist = join(unkernelSource, 'dist');
  const unkernelThirdParty = join(unkernelSource, 'THIRD-PARTY.md');
  if (!existsSync(unkernelPackagePath) || !existsSync(unkernelDist)) {
    throw new Error(`unkernel package is missing from node_modules: ${unkernelSource}`);
  }
  if (!existsSync(unkernelThirdParty) || !statSync(unkernelThirdParty).isFile()) {
    throw new Error(`unkernel THIRD-PARTY.md is missing from node_modules: ${unkernelThirdParty}`);
  }
  const unkernelPackage = JSON.parse(readFileSync(unkernelPackagePath, 'utf8'));
  const unkernelVersion = typeof unkernelPackage.version === 'string' ? unkernelPackage.version : null;
  const unkernelDest = join(unkernelOut, 'node_modules/unkernel');
  mkdirSync(unkernelDest, { recursive: true });
  cpSync(unkernelPackagePath, join(unkernelDest, 'package.json'));
  cpSync(unkernelDist, join(unkernelDest, 'dist'), { recursive: true });
  cpSync(unkernelThirdParty, join(unkernelDest, 'THIRD-PARTY.md'));
  for (const entry of readdirSync(unkernelSource)) {
    if (!entry.startsWith('LICENSE')) continue;
    const licensePath = join(unkernelSource, entry);
    if (statSync(licensePath).isFile()) cpSync(licensePath, join(unkernelDest, entry));
  }

  const skipNode = truthy(env.FLAXIA_NATIVE_COMPUTE_SKIP_NODE);
  if (skipNode) {
    log('Skipped staging Node runtime (FLAXIA_NATIVE_COMPUTE_SKIP_NODE)');
  } else {
    if (!existsSync(nodeExecutable)) {
      throw new Error(`Node runtime executable is missing: ${nodeExecutable}`);
    }
    const nodeName = platform === 'win32' ? 'node.exe' : 'node';
    const nodeDestination = join(outDir, nodeName);
    cpSync(nodeExecutable, nodeDestination, { dereference: true });
    try {
      chmodSync(nodeDestination, 0o755);
    } catch {
      // Windows does not support POSIX mode bits.
    }
    log(`Staged Node runtime: ${nodeName} (${process.version})`);
  }

  const crowdName = platformBinaryName(platform, 'flaxia-node-native');
  const configuredCrowd = env.FLAXIA_NODE_NATIVE_BIN;
  const crowdSource = configuredCrowd
    ? resolve(root, configuredCrowd)
    : resolve(root, '../flaxia-crowd/packages/node-native/target/release', crowdName);
  let crowdManifest = null;
  if (existsSync(crowdSource) && statSync(crowdSource).isFile()) {
    const crowdDestination = join(outDir, crowdName);
    cpSync(crowdSource, crowdDestination, { dereference: true });
    try {
      chmodSync(crowdDestination, 0o755);
    } catch {
      // Windows does not support POSIX mode bits.
    }
    crowdManifest = {
      version: env.FLAXIA_NODE_NATIVE_VERSION ?? null,
      capabilities: ['image-process'],
      source: 'flaxia-node-native',
    };
    log(`Staged Crowd native node: ${crowdName} (${crowdSource})`);
  } else {
    warn(`Crowd native node not staged (${crowdSource}); falling back to the WebView node`);
  }

  const manifest = {
    node: process.version,
    unkernel: { version: unkernelVersion },
    crowd: crowdManifest,
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  log(`Native compute staged in ${outDir}`);
  log(`Node runtime >= 26 verified at staging time (found v${process.versions.node})`);
  log(`unkernel host staged (unkernel ${unkernelVersion ?? 'unknown'})`);
  log(`Crowd native node: ${crowdManifest ? crowdManifest.source : 'not staged'}`);
  if (!crowdManifest) {
    log(
      'Release builds do not bundle flaxia-node-native yet; native Crowd is enabled only when FLAXIA_NODE_NATIVE_BIN or a local sibling flaxia-crowd release build is staged',
    );
  }
  return manifest;
}

function main() {
  try {
    stageNativeCompute();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
