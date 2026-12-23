#!/usr/bin/env node

/**
 * Whether a deployed function can load `@vercel/functions` from the database
 * adapters that attach their pool with it.
 *
 * The PostgreSQL and MySQL adapters import `@vercel/functions/db-connections`
 * at connect, on Vercel, to hand their pool to `attachDatabasePool`. It is an
 * optional peer, and the adapters are server external packages, so a deployed
 * function holds only the files the build TRACED from them. Turbopack, the
 * default `next build` bundler since Next.js 16, skips an import marked
 * `webpackIgnore` or `turbopackIgnore` when it traces an external, so an
 * adapter whose import carried those comments deployed without the package and
 * never attached its pool. `next start` over a whole `node_modules` and every
 * unit test pass either way, which is why this asks a real build instead.
 *
 * The app is NOT wrapped in `withNextly`, and adds nothing to
 * `outputFileTracingIncludes`: the property is that the adapter's own import is
 * traced, and an include copying the package would pass without it.
 *
 * The adapters are DERIVED, not listed: every published package that declares
 * `@vercel/functions` as a peer, so a new adapter that attaches its pool is
 * covered without an edit here.
 *
 * The peer is optional, so the other half matters as much: an app that has
 * not installed it must still build, and the adapter must still load in its
 * deployment, leaving the import to fail at connect into a warning. With
 * `--without-peer` the app is written and checked that way.
 *
 * Usage, from the repository root:
 *   node scripts/adapter-vercel-trace-app.mjs --packages
 *       print the package directories to build and pack, one per line
 *   node scripts/adapter-vercel-trace-app.mjs <app-dir> <pack-dir> [--without-peer]
 *       write the app, installing the tarballs `pnpm pack` left in <pack-dir>
 *   node scripts/adapter-vercel-trace-app.mjs --verify <app-dir> [--without-peer]
 *       check the output of `next build` in <app-dir>
 */
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { isCliEntry } from "./cli-entry.mjs";

/** The optional peer the adapters import at connect on Vercel. */
const PEER = "@vercel/functions";
/** The subpath they import: the pool attaching alone. */
const PEER_SUBPATH = `${PEER}/db-connections`;

/**
 * @typedef {{ dir: string, name: string, version: string,
 *   dependencies?: Record<string, string>,
 *   devDependencies?: Record<string, string>,
 *   peerDependencies?: Record<string, string>,
 *   private?: boolean }} Manifest
 */

/** @returns {Manifest[]} every package manifest in the workspace. */
export function workspaceManifests(root) {
  const packages = join(root, "packages");
  return readdirSync(packages).flatMap(dir => {
    const path = join(packages, dir, "package.json");
    if (!existsSync(path)) return [];
    return [{ ...JSON.parse(readFileSync(path, "utf8")), dir }];
  });
}

/**
 * The published packages that declare the peer: the ones whose import of it
 * has to survive tracing.
 *
 * @param {Manifest[]} manifests
 */
export function adaptersWithPeer(manifests) {
  return manifests.filter(
    m => m.private !== true && m.peerDependencies?.[PEER] !== undefined
  );
}

/**
 * The workspace packages an adapter depends on through `workspace:`, which an
 * install outside the workspace cannot resolve and so must come from a pack.
 *
 * @param {Manifest} adapter
 * @param {Manifest[]} manifests
 */
function workspaceDependencies(adapter, manifests) {
  return Object.entries(adapter.dependencies ?? {})
    .filter(([, spec]) => spec.startsWith("workspace:"))
    .map(([name]) => {
      const found = manifests.find(m => m.name === name);
      if (!found)
        throw new Error(
          `${adapter.name} depends on ${name}, which is not in the workspace`
        );
      return found;
    });
}

/**
 * The adapters and the workspace packages they need, deduplicated: what to
 * build and pack.
 *
 * @param {Manifest[]} manifests
 */
export function packagesToPack(manifests) {
  const adapters = adaptersWithPeer(manifests);
  if (adapters.length === 0) {
    // An empty set writes an app that imports nothing and passes, having
    // checked no adapter at all.
    throw new Error(
      `No published package declares ${PEER} as a peer, so there is nothing to check.`
    );
  }
  const all = new Map();
  for (const adapter of adapters) {
    all.set(adapter.name, adapter);
    for (const dep of workspaceDependencies(adapter, manifests))
      all.set(dep.name, dep);
  }
  return [...all.values()];
}

/** The file `pnpm pack` writes for a package: `@scope/name` → `scope-name-<version>.tgz`. */
export function tarballName(manifest) {
  return `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`;
}

/** The route an adapter is imported from, named after its package. */
export function routeOf(adapter) {
  return adapter.name.replace(/^@[^/]+\//, "");
}

/**
 * The peer's version to install: the one the adapters' own tests run against.
 * Every adapter must agree, or the app would test a combination none of them
 * was built with.
 *
 * @param {Manifest[]} adapters
 */
function peerVersion(adapters) {
  const versions = new Set(adapters.map(a => a.devDependencies?.[PEER]));
  if (versions.size !== 1 || versions.has(undefined)) {
    throw new Error(
      `The adapters must share one ${PEER} devDependency to install against; found ${[...versions].join(", ")}.`
    );
  }
  return [...versions][0];
}

function writeApp(root, appDir, packDir, withPeer) {
  const manifests = workspaceManifests(root);
  const packed = packagesToPack(manifests);
  const adapters = adaptersWithPeer(manifests);
  const tarball = manifest => {
    const path = resolve(packDir, tarballName(manifest));
    if (!existsSync(path))
      throw new Error(`${path} is missing: pack ${manifest.dir} first.`);
    return `file:${path}`;
  };

  mkdirSync(join(appDir, "app"), { recursive: true });
  // Majors pinned, as the other build smokes pin them: a Next.js or React
  // major cannot turn this red for a reason unrelated to the adapters.
  const dependencies = {
    next: "^16",
    react: "^19",
    "react-dom": "^19",
    ...(withPeer ? { [PEER]: peerVersion(adapters) } : {}),
    ...Object.fromEntries(adapters.map(a => [a.name, tarball(a)])),
  };
  writeFileSync(
    join(appDir, "package.json"),
    `${JSON.stringify({ name: "adapter-vercel-trace-app", private: true, dependencies }, null, 2)}\n`
  );
  // pnpm, as the deployments that showed the defect use, with each adapter in
  // its own store folder and the peer linked beside it. The adapters' workspace
  // dependencies come from this commit's packs, not from the registry; pnpm
  // reads overrides from this file, not from a `pnpm` block in package.json.
  const overrides = packed
    .filter(m => !adapters.includes(m))
    .map(m => `  "${m.name}": "${tarball(m)}"`);
  writeFileSync(
    join(appDir, "pnpm-workspace.yaml"),
    overrides.length > 0 ? `overrides:\n${overrides.join("\n")}\n` : ""
  );
  writeFileSync(
    join(appDir, "next.config.mjs"),
    `export default ${JSON.stringify(
      {
        output: "standalone",
        serverExternalPackages: adapters.map(a => a.name),
      },
      null,
      2
    )};\n`
  );
  writeFileSync(
    join(appDir, "app", "layout.jsx"),
    "export default function Layout({ children }) {\n  return <html><body>{children}</body></html>;\n}\n"
  );
  for (const adapter of adapters) {
    const dir = join(appDir, "app", routeOf(adapter));
    mkdirSync(dir, { recursive: true });
    // Rendered per request, so the build compiles and traces the route without
    // connecting to a database.
    writeFileSync(
      join(dir, "page.jsx"),
      `import * as adapter from ${JSON.stringify(adapter.name)};\n\n` +
        `export const dynamic = "force-dynamic";\n\n` +
        `export default function Page() {\n  return <p>{Object.keys(adapter).length}</p>;\n}\n`
    );
  }
  console.log(`wrote ${appDir} for ${adapters.map(a => a.name).join(", ")}`);
}

/** Whether `path` is inside `dir`, both as real paths. */
function isInside(path, dir) {
  const real = realpathSync(path);
  const base = realpathSync(dir);
  return real === base || real.startsWith(base + sep);
}

/**
 * The adapter's package directory in a deployment copy, found the way the
 * route's own import reaches it: from the route's traced files.
 */
function adapterDirIn(deployment, appDir, adapter) {
  const trace = join(
    appDir,
    ".next",
    "server",
    "app",
    routeOf(adapter),
    "page.js.nft.json"
  );
  if (!existsSync(trace)) {
    throw new Error(
      `${trace} is missing: the build did not trace the ${routeOf(adapter)} route.`
    );
  }
  const { files } = JSON.parse(readFileSync(trace, "utf8"));
  const suffix = `/node_modules/${adapter.name}/package.json`;
  const manifest = files.find(file => file.endsWith(suffix));
  // The fixture has to reach the mechanism: a route whose trace never took
  // in the adapter would check nothing below.
  if (!manifest)
    throw new Error(
      `The ${routeOf(adapter)} route's trace does not include ${adapter.name}.`
    );
  // Trace entries are relative to the route's compiled file; the standalone
  // copy keeps the same layout under its root.
  const inApp = relative(resolve(appDir), resolve(dirname(trace), manifest));
  if (inApp.startsWith("..") || isAbsolute(inApp)) {
    throw new Error(
      `${adapter.name} was traced from outside the app, at ${manifest}.`
    );
  }
  return dirname(join(deployment, inApp));
}

/**
 * Loads an adapter's ESM entry from the deployment copy: what a function's
 * first request does. The peer is imported only at connect, so this must
 * succeed whether or not the app installed it.
 */
async function loadAdapterIn(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = join(dir, manifest.exports["."].import);
  const loaded = await import(pathToFileURL(entry).href);
  return Object.keys(loaded).length;
}

/** Where the peer resolves from a directory, or undefined where it does not. */
function resolvePeerFrom(require) {
  try {
    return require.resolve(PEER_SUBPATH);
  } catch {
    return undefined;
  }
}

/**
 * The deployed adapter in an app that installed the peer: it resolves the
 * peer inside the deployment, and the peer exports `attachDatabasePool`.
 * Returns what is wrong, or undefined.
 */
function peerFailure(require, deployment) {
  const found = resolvePeerFrom(require);
  if (found === undefined)
    return `${PEER_SUBPATH} does not resolve from the deployed adapter.`;
  // The isolation control: a file resolved from outside the copy proves only
  // that the machine has it, not that the deployment does.
  if (!isInside(found, deployment))
    return `${PEER_SUBPATH} resolved to ${found}, outside the deployment copy.`;
  if (typeof require(found).attachDatabasePool !== "function")
    return `${PEER_SUBPATH} loaded, but has no attachDatabasePool.`;
  return undefined;
}

/**
 * The deployed adapter in an app that did not install the peer. The fixture's
 * control: an app meant to lack the peer that resolves it anyway would be
 * checking the installed case twice.
 */
function strayPeerFailure(require) {
  const stray = resolvePeerFrom(require);
  return stray === undefined
    ? undefined
    : `${PEER_SUBPATH} resolved to ${stray} in an app that was not to install it.`;
}

/** What is wrong with one deployed adapter, or undefined. */
async function adapterFailure(deployment, appDir, adapter, withPeer) {
  const dir = adapterDirIn(deployment, appDir, adapter);
  try {
    await loadAdapterIn(dir);
  } catch (error) {
    return `the deployed adapter does not load (${error.code ?? error.message}).`;
  }
  const require = createRequire(join(dir, "package.json"));
  return withPeer
    ? peerFailure(require, deployment)
    : strayPeerFailure(require);
}

async function verify(root, appDir, withPeer) {
  const standalone = join(appDir, ".next", "standalone");
  if (!existsSync(standalone))
    throw new Error(
      `${standalone} is missing: run \`next build\` in ${appDir} first.`
    );

  // A sibling of the app, not inside it: from inside, Node's resolution walks
  // up into the app's full node_modules and finds every package, traced or
  // not, as `next start` does.
  const deployment = `${resolve(appDir)}-deployment`;
  rmSync(deployment, { recursive: true, force: true });
  cpSync(standalone, deployment, { recursive: true, verbatimSymlinks: true });

  const failures = [];
  for (const adapter of adaptersWithPeer(workspaceManifests(root))) {
    const failure = await adapterFailure(deployment, appDir, adapter, withPeer);
    if (failure === undefined) {
      console.log(
        withPeer
          ? `${adapter.name}: loads, and ${PEER_SUBPATH} resolves inside the deployment and exports attachDatabasePool.`
          : `${adapter.name}: loads in the deployment of an app without ${PEER}, which it does not resolve.`
      );
    } else {
      failures.push(`${adapter.name}: ${failure}`);
    }
  }
  rmSync(deployment, { recursive: true, force: true });
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
}

if (isCliEntry(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const args = process.argv.slice(2);
  const withPeer = !args.includes("--without-peer");
  const [first, second] = args.filter(arg => arg !== "--without-peer");
  if (first === "--packages") {
    for (const m of packagesToPack(workspaceManifests(root)))
      console.log(join("packages", m.dir));
  } else if (first === "--verify" && second) {
    await verify(root, resolve(second), withPeer);
  } else if (first && second && !first.startsWith("--")) {
    writeApp(root, resolve(first), resolve(second), withPeer);
  } else {
    console.error(
      "Usage: node scripts/adapter-vercel-trace-app.mjs --packages | <app-dir> <pack-dir> [--without-peer] | --verify <app-dir> [--without-peer]"
    );
    process.exit(1);
  }
}
