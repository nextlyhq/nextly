#!/usr/bin/env node

/**
 * Whether an app with Cache Components on builds and serves when it loads
 * `nextly` as an installed, server-external package.
 *
 * Next.js writes its Cache Components setting into code it bundles, as
 * `process.env.__NEXT_CACHE_COMPONENTS`, and nowhere else. An installed
 * `nextly` is a server-external package, so Next.js never compiles it and the
 * setting never reaches it: Nextly knows it only from what the app tells it,
 * through its cached-read module (`registerCachedRead`) and its
 * `instrumentation.ts` (`createRegister`). A Nextly that asked its own
 * `process.env` instead read the clock while a page prerendered, which Cache
 * Components refuses, so `next build` failed on the first published page and
 * a page first built on request answered 500.
 *
 * The playground cannot show it: it maps `nextly` to its source, so Next.js
 * bundles it and inlines the setting. This app installs the packed tarballs,
 * as a user's app installs them from npm, and is checked with a real
 * `next build` and `next start`.
 *
 * The app reads no database: the release bound is the read that took the
 * clock, and it is what the page asks for. Its routes:
 * - `/`, built ahead by `next build`;
 * - `/later`, first built on request, as a page published after the build is;
 * - `/missing`, a path no page holds, which answers 404.
 *
 * Usage, from the repository root:
 *   node scripts/installed-cache-components-app.mjs --packages
 *       print the package directories to build and pack, one per line
 *   node scripts/installed-cache-components-app.mjs <app-dir> <pack-dir>
 *       write the app, installing the tarballs `pnpm pack` left in <pack-dir>
 *   node scripts/installed-cache-components-app.mjs --verify <app-dir>
 *       serve the app's `next build` output and request each route
 *
 * @module scripts/installed-cache-components-app
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  tarballName,
  workspaceManifests,
} from "./adapter-vercel-trace-app.mjs";
import { isCliEntry } from "./cli-entry.mjs";
import { markTestProject } from "./usage-data-test-project.mjs";

/** The package under test. */
const NEXTLY = "nextly";

/** The lifetime the page asks for, which it must be given back unchanged. */
export const CALLER_LIFETIME = 600;

/**
 * What Next.js prints when a prerender reads the clock or uncached data too
 * early: the failure this app exists to catch, in a build log or a server's.
 */
export const PRERENDER_REFUSALS = [
  "unstable value",
  "uncached or runtime data",
];

/**
 * The packages named in `roots` and every workspace package they depend on,
 * directly or through another: what an install outside the workspace cannot
 * resolve, and so must come from a pack, each once, in the order a walk from
 * each root in turn reaches it. Peers are left out.
 *
 * @param {ReturnType<typeof workspaceManifests>} manifests
 * @param {readonly string[]} roots
 */
export function workspaceClosure(manifests, roots) {
  const byName = new Map(manifests.map(m => [m.name, m]));
  const found = new Map();
  const visit = name => {
    if (found.has(name)) return;
    const manifest = byName.get(name);
    if (!manifest) {
      throw new Error(`${name} is not a package of this workspace.`);
    }
    found.set(name, manifest);
    for (const [dep, spec] of Object.entries(manifest.dependencies ?? {})) {
      if (spec.startsWith("workspace:")) visit(dep);
    }
  };
  for (const root of roots) visit(root);
  return [...found.values()];
}

/**
 * `nextly` and every workspace package it depends on, directly or through
 * another (`workspaceClosure`). The app installs no adapter, so no peer.
 *
 * @param {ReturnType<typeof workspaceManifests>} manifests
 */
export function packagesToPack(manifests) {
  return workspaceClosure(manifests, [NEXTLY]);
}

/** The app's files, by path: small enough to read here whole. */
export function appFiles() {
  return {
    // Cache Components on, as `create-nextly-app` sets it, and `nextly`
    // external, as every app that installs it has it.
    "next.config.mjs": `export default ${JSON.stringify(
      { cacheComponents: true, serverExternalPackages: [NEXTLY] },
      null,
      2
    )};\n`,
    // The template's cached-read module, loaded by the root layout on every
    // route, during \`next build\` too: what tells Nextly the setting.
    "app/cached-read.js": [
      'import { cacheLife, cacheTag } from "next/cache";',
      'import { registerCachedRead, runRegisteredRead } from "nextly/runtime";',
      "",
      "export async function cachedRead(key, tags, revalidate) {",
      '  "use cache";',
      "  cacheTag(...tags);",
      "  cacheLife({ revalidate: revalidate === false ? Infinity : revalidate });",
      "  return runRegisteredRead(key);",
      "}",
      "",
      "registerCachedRead(cachedRead, process.env.__NEXT_CACHE_COMPONENTS);",
      "",
    ].join("\n"),
    "app/layout.jsx": [
      'import "./cached-read.js";',
      "",
      "export default function Layout({ children }) {",
      "  return <html><body>{children}</body></html>;",
      "}",
      "",
    ].join("\n"),
    // A public content route in miniature: `/` built ahead, `/later` built
    // on its first request, anything else not found. Each asks Nextly for its
    // lifetime first, as the content routes do before they read.
    "app/[[...slug]]/page.jsx": [
      'import { notFound } from "next/navigation";',
      'import { releaseBoundedRevalidate } from "nextly/runtime";',
      "",
      "export function generateStaticParams() {",
      "  return [{ slug: [] }];",
      "}",
      "",
      "// The page may wait for its content, as a content route's does.",
      "export const instant = false;",
      "",
      "export default async function Page({ params }) {",
      "  const { slug = [] } = await params;",
      `  const lifetime = await releaseBoundedRevalidate(${CALLER_LIFETIME});`,
      '  if (slug.length > 0 && slug.join("/") !== "later") notFound();',
      '  return <p id="lifetime">{String(lifetime)}</p>;',
      "}",
      "",
    ].join("\n"),
  };
}

function writeApp(root, appDir, packDir) {
  const packed = packagesToPack(workspaceManifests(root));
  const tarball = manifest => {
    const path = resolve(packDir, tarballName(manifest));
    if (!existsSync(path)) {
      throw new Error(`${path} is missing: pack ${manifest.dir} first.`);
    }
    return `file:${path}`;
  };
  // Majors pinned, as the other build smokes pin them: a Next.js or React
  // major cannot turn this red for a reason unrelated to Nextly.
  const dependencies = {
    next: "^16",
    react: "^19",
    "react-dom": "^19",
    [NEXTLY]: tarball(packed[0]),
  };
  mkdirSync(appDir, { recursive: true });
  writeFileSync(
    join(appDir, "package.json"),
    `${JSON.stringify({ name: "installed-cache-components-app", private: true, dependencies }, null, 2)}\n`
  );
  // nextly's workspace dependencies come from this commit's packs, not from
  // the registry; pnpm reads overrides from this file. The app opens no
  // database, so no native build has to run, and one skipped is not an error.
  const overrides = packed.slice(1).map(m => `  "${m.name}": "${tarball(m)}"`);
  writeFileSync(
    join(appDir, "pnpm-workspace.yaml"),
    `strictDepBuilds: false\n${overrides.length > 0 ? `overrides:\n${overrides.join("\n")}\n` : ""}`
  );
  for (const [path, content] of Object.entries(appFiles())) {
    mkdirSync(dirname(join(appDir, path)), { recursive: true });
    writeFileSync(join(appDir, path), content);
  }
  console.log(`wrote ${appDir} for ${packed.map(m => m.name).join(", ")}`);
}

/** A port nothing listens on. */
async function freePort() {
  const server = createServer();
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address();
  await new Promise(closed => server.close(() => closed()));
  return port;
}

/** What is wrong with one route's answer, or undefined. */
export function answerFailure(path, status, body) {
  if (path === "/missing") {
    return status === 404 ? undefined : `${path} answered ${status}, not 404.`;
  }
  if (status !== 200) return `${path} answered ${status}, not 200.`;
  // The control: a page that answered without Nextly's lifetime did not
  // reach the read this checks.
  if (!body.includes(`<p id="lifetime">${CALLER_LIFETIME}</p>`)) {
    return `${path} did not show the lifetime it asked for (${CALLER_LIFETIME}).`;
  }
  return undefined;
}

/** The prerender refusals in a log, one per line found. */
export function refusalsIn(log) {
  return log
    .split("\n")
    .filter(line => PRERENDER_REFUSALS.some(refusal => line.includes(refusal)));
}

/** Waits until the server answers at `origin`, or throws with its output. */
async function untilAnswering(origin, server, output) {
  for (let tries = 0; tries < 120; tries += 1) {
    if (server.exitCode !== null || server.signalCode !== null) break;
    try {
      await (await fetch(`${origin}/`)).arrayBuffer();
      return;
    } catch {
      await new Promise(wait => setTimeout(wait, 500));
    }
  }
  throw new Error(`next start did not answer:\n${output()}`);
}

/** Requests each route, and returns what is wrong with their answers. */
async function routeFailures(origin) {
  const failures = [];
  for (const path of ["/", "/later", "/missing"]) {
    const answer = await fetch(`${origin}${path}`);
    const body = await answer.text();
    console.log(`${path} ${answer.status}`);
    const failure = answerFailure(path, answer.status, body);
    if (failure) failures.push(failure);
  }
  return failures;
}

/** Stops the server, whether or not it is still running. */
async function stop(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise(done => server.once("exit", done));
  server.kill("SIGTERM");
  await exited;
}

async function verify(appDir) {
  if (!existsSync(join(appDir, ".next", "BUILD_ID"))) {
    throw new Error(`no build in ${appDir}: run \`next build\` there first.`);
  }
  // The installed app runs a packed `nextly`: its usage data, and every
  // child's, goes to the test project, never production.
  markTestProject();
  const port = await freePort();
  const next = join(appDir, "node_modules", "next", "dist", "bin", "next");
  const server = spawn(
    process.execPath,
    [next, "start", "-p", String(port), "-H", "127.0.0.1"],
    { cwd: appDir, stdio: ["ignore", "pipe", "pipe"] }
  );
  let log = "";
  server.stdout.on("data", chunk => (log += chunk));
  server.stderr.on("data", chunk => (log += chunk));
  const origin = `http://127.0.0.1:${port}`;
  let failures;
  try {
    await untilAnswering(origin, server, () => log);
    failures = await routeFailures(origin);
  } finally {
    await stop(server);
  }
  const refusals = refusalsIn(log);
  if (refusals.length > 0) {
    failures.push(
      `the server reported a prerender refusal:\n${refusals.join("\n")}`
    );
  }
  if (failures.length > 0) {
    console.error(`${failures.join("\n")}\n\nserver output:\n${log}`);
    process.exit(1);
  }
  console.log("every route answered as expected, with no prerender refusal.");
}

if (isCliEntry(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const [first, second] = process.argv.slice(2);
  if (first === "--packages") {
    for (const m of packagesToPack(workspaceManifests(root))) {
      console.log(join("packages", m.dir));
    }
  } else if (first === "--verify" && second) {
    await verify(resolve(second));
  } else if (first && second && !first.startsWith("--")) {
    writeApp(root, resolve(first), resolve(second));
  } else {
    console.error(
      "Usage: node scripts/installed-cache-components-app.mjs --packages | <app-dir> <pack-dir> | --verify <app-dir>"
    );
    process.exit(1);
  }
}
