#!/usr/bin/env node

/**
 * Whether a first-party plugin is still known as Nextly's own in a standalone
 * deployment.
 *
 * A plugin's email to the site's owners may speak as Nextly only when the
 * plugin is a package of Nextly's own (`isVerifiedNextlyPackage`). A Next.js
 * build bundles the plugin's code into its server chunks, so where that code
 * came from cannot be read there, and core decides from the installed
 * package's `package.json`, found from the app's folder. A standalone
 * deployment (`output: "standalone"`, and every serverless one built the same
 * way) holds only the files the build traced. A bundled package's
 * `package.json` is not among them unless the app's config adds it, so a real
 * first-party plugin lost its label there and its emails named "a plugin".
 *
 * Nothing smaller shows it. Every unit test, `next start` over a whole
 * `node_modules`, and the playground, whose plugins are workspace links, find
 * the file. This app installs the packed tarballs, wraps its config in
 * `withNextly` as a user's app does, builds standalone, copies the deployment
 * away from the app's `node_modules`, starts its `server.js` there, and asks
 * one route for the verdict:
 * - `@nextlyhq/plugin-ai`, defined by its own bundled code, must be verified;
 * - a `@nextlyhq/` name nothing installs must not be, the control that a
 *   deployment answering yes to every name passes nothing.
 *
 * Usage, from the repository root:
 *   node scripts/standalone-first-party-plugin-app.mjs --packages
 *       print the package directories to build and pack, one per line
 *   node scripts/standalone-first-party-plugin-app.mjs <app-dir> <pack-dir>
 *       write the app, installing the tarballs `pnpm pack` left in <pack-dir>
 *   node scripts/standalone-first-party-plugin-app.mjs --verify <app-dir>
 *       copy the app's standalone build away, serve it and ask the route
 *
 * @module scripts/standalone-first-party-plugin-app
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  tarballName,
  workspaceManifests,
} from "./adapter-vercel-trace-app.mjs";
import { isCliEntry } from "./cli-entry.mjs";
import { workspaceClosure } from "./installed-cache-components-app.mjs";
import { markTestProject } from "./usage-data-test-project.mjs";

/** The first-party plugin under test: it declares a plugin and emails the owners. */
export const PLUGIN = "@nextlyhq/plugin-ai";

/** A name in the scope that nothing installs: never verified. */
export const UNBACKED = "@nextlyhq/plugin-not-installed";

/** The route that answers the verdict. */
export const VERDICT_ROUTE = "/api/plugin-verdict";

/** The packages the app installs, and every workspace package they reach. */
const ROOTS = ["nextly", "@nextlyhq/plugin-sdk", PLUGIN];

/**
 * What the app needs packed: `nextly`, the plugin SDK and the plugin, and
 * every workspace package they depend on (`workspaceClosure`).
 *
 * @param {ReturnType<typeof workspaceManifests>} manifests
 */
export function packagesToPack(manifests) {
  return workspaceClosure(manifests, ROOTS);
}

/** The app's files, by path: small enough to read here whole. */
export function appFiles() {
  return {
    // As a user's app is configured: wrapped in `withNextly`, which owns the
    // server externals and the traced files a deployment needs, and built
    // standalone, so the deployment holds only what the build traced.
    "next.config.mjs": [
      'import { withNextly } from "nextly/next";',
      "",
      "export default withNextly({",
      '  output: "standalone",',
      "  // As Nextly asks every app to set them.",
      "  cacheComponents: true,",
      "  partialPrefetching: true,",
      "});",
      "",
    ].join("\n"),
    "app/layout.jsx": [
      "export default function Layout({ children }) {",
      "  return <html><body>{children}</body></html>;",
      "}",
      "",
    ].join("\n"),
    // The plugin is imported here, so the build bundles it and its own code
    // calls `definePlugin` from a server chunk, as on a deployed site. Asked
    // from the folder the deployment runs in, as core asks it.
    "app/api/plugin-verdict/route.js": [
      `import { ai } from "${PLUGIN}";`,
      'import { connection } from "next/server";',
      'import { isVerifiedNextlyPackage } from "nextly/testing";',
      "",
      "// Answered on each request, in the deployment, never once at build time",
      "// in the app's folder, where every installed file is on disk.",
      "export async function GET() {",
      "  await connection();",
      "  const plugin = ai();",
      "  return Response.json({",
      "    name: plugin.name,",
      "    verified: isVerifiedNextlyPackage(plugin.name, process.cwd(), plugin),",
      `    unbacked: isVerifiedNextlyPackage(${JSON.stringify(UNBACKED)}, process.cwd()),`,
      "  });",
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
  const roots = packed.filter(manifest => ROOTS.includes(manifest.name));
  // Majors pinned, as the other build smokes pin them: a Next.js or React
  // major cannot turn this red for a reason unrelated to Nextly.
  const dependencies = {
    next: "^16",
    react: "^19",
    "react-dom": "^19",
    ...Object.fromEntries(roots.map(m => [m.name, tarball(m)])),
  };
  mkdirSync(appDir, { recursive: true });
  writeFileSync(
    join(appDir, "package.json"),
    `${JSON.stringify({ name: "standalone-first-party-plugin-app", private: true, dependencies }, null, 2)}\n`
  );
  // Their workspace dependencies come from this commit's packs, not from the
  // registry; pnpm reads overrides from this file. The app opens no
  // database, so no native build has to run, and one skipped is not an error.
  const overrides = packed
    .filter(manifest => !ROOTS.includes(manifest.name))
    .map(m => `  "${m.name}": "${tarball(m)}"`);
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

/** What is wrong with the route's answer, or undefined. */
export function answerFailure(status, body) {
  if (status !== 200) return `${VERDICT_ROUTE} answered ${status}, not 200.`;
  let verdict;
  try {
    verdict = JSON.parse(body);
  } catch {
    return `${VERDICT_ROUTE} answered no JSON: ${body.slice(0, 200)}`;
  }
  const failures = [];
  // The route reached the plugin's own definition, not some other name.
  if (verdict?.name !== PLUGIN) {
    failures.push(
      `the route asked about ${JSON.stringify(verdict?.name)}, not ${PLUGIN}.`
    );
  }
  if (verdict?.verified !== true) {
    failures.push(
      `${PLUGIN} was not known as Nextly's own in the standalone deployment: its emails to the owners would name "a plugin".`
    );
  }
  // The control: a deployment that verified every name would pass the line above.
  if (verdict?.unbacked !== false) {
    failures.push(`${UNBACKED}, which nothing installs, was not refused.`);
  }
  return failures.length > 0 ? failures.join("\n") : undefined;
}

/** A port nothing listens on. */
async function freePort() {
  const server = createServer();
  await new Promise(ready => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address();
  await new Promise(closed => server.close(() => closed()));
  return port;
}

/** Waits until the server answers the route, or throws with its output. */
async function untilAnswering(url, server, output) {
  for (let tries = 0; tries < 120; tries += 1) {
    if (server.exitCode !== null || server.signalCode !== null) break;
    try {
      return await fetch(url);
    } catch {
      await new Promise(wait => setTimeout(wait, 500));
    }
  }
  throw new Error(`the standalone server did not answer:\n${output()}`);
}

/** Stops the server, whether or not it is still running. */
async function stop(server) {
  if (server.exitCode !== null || server.signalCode !== null) return;
  const exited = new Promise(done => server.once("exit", done));
  server.kill("SIGTERM");
  await exited;
}

async function verify(appDir) {
  const standalone = join(appDir, ".next", "standalone");
  if (!existsSync(join(standalone, "server.js"))) {
    throw new Error(
      `no standalone build in ${appDir}: run \`next build\` there first.`
    );
  }
  // A folder beside the app, never inside it: from inside, Node would walk up
  // into the app's whole node_modules and find what the build did not trace.
  const deployment = `${resolve(appDir)}-deployment`;
  rmSync(deployment, { recursive: true, force: true });
  cpSync(standalone, deployment, { recursive: true, verbatimSymlinks: true });
  markTestProject();
  const port = await freePort();
  const server = spawn(process.execPath, ["server.js"], {
    cwd: deployment,
    env: { ...process.env, PORT: String(port), HOSTNAME: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  server.stdout.on("data", chunk => (log += chunk));
  server.stderr.on("data", chunk => (log += chunk));
  let failure;
  try {
    const answer = await untilAnswering(
      `http://127.0.0.1:${port}${VERDICT_ROUTE}`,
      server,
      () => log
    );
    const body = await answer.text();
    console.log(`${VERDICT_ROUTE} ${answer.status} ${body}`);
    failure = answerFailure(answer.status, body);
  } finally {
    await stop(server);
  }
  if (failure) {
    console.error(`${failure}\n\nserver output:\n${log}`);
    process.exit(1);
  }
  console.log(
    `${PLUGIN} is known as Nextly's own in the standalone deployment, and a name nothing installs is not.`
  );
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
      "Usage: node scripts/standalone-first-party-plugin-app.mjs --packages | <app-dir> <pack-dir> | --verify <app-dir>"
    );
    process.exit(1);
  }
}
