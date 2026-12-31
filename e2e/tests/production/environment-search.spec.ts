import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type APIRequestContext } from "@playwright/test";

import { test } from "../support/visible";

import {
  pnpmInvocation,
  treeKillCommand,
} from "../../../scripts/pnpm-invocation.mjs";
import { NEXTLY_ROOT, productionServerEnv } from "../../production-server.mjs";
import { stop } from "../../support/playground-dev-server";

/**
 * What search engines are told, on the playground's production build, by the
 * environment the server is started in rather than the one it was built in:
 *
 * - the suite's own server, started as production, sends no `noindex`, serves
 *   the robots file's rules with its sitemap, and serves the sitemap;
 * - a second `next start` of the same build with `NEXTLY_ENV=staging` sends
 *   `X-Robots-Tag: noindex` on a page rendered for the request, on a page
 *   served from its prerendered store and on the robots file, whose rules are
 *   production's (so a crawler reaches the pages and reads their `noindex`)
 *   but name no sitemap, and answers `/sitemap.xml` not found. A robots file
 *   built ahead with the build's environment would name the sitemap.
 *
 * The staging server runs on the suite's database, which is stamped
 * production, so it starts held; held mode holds sends, not pages, so what it
 * serves is what a staging site serves. Its own port, found free when it
 * starts, so it can never be mistaken for another spec's server.
 *
 * @module tests/production/environment-search
 */

let server: ChildProcess | undefined;
let stagingUrl = "";
let logDir: string | undefined;
let logFile = "";
const serverLog = () => readFileSync(logFile, "utf8");

/** A port nothing listens on now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, () => {
      const address = probe.address();
      probe.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port"))
      );
    });
  });
}

/** Waits for the server to answer its health route, or fails with its log. */
async function waitForHealth(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise(done => setTimeout(done, 1000));
  }
  throw new Error(`server at ${url} did not start:\n${serverLog()}`);
}

/**
 * `path`, asked until Next.js says it served the page from its prerendered
 * store, so the header is read on exactly that answer.
 */
async function fromPrerenderedStore(
  request: APIRequestContext,
  url: string
): Promise<{ cache?: string; robots?: string }> {
  let served: { cache?: string; robots?: string } = {};
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const response = await request.get(url, { headers: { cookie: "" } });
    expect(response.status()).toBe(200);
    served = {
      cache: response.headers()["x-nextjs-cache"],
      robots: response.headers()["x-robots-tag"],
    };
    if (served.cache === "HIT") break;
  }
  return served;
}

test.beforeAll(async () => {
  const port = await freePort();
  stagingUrl = `http://localhost:${port}`;
  const env = {
    ...process.env,
    ...productionServerEnv(port),
    NEXTLY_ENV: "staging",
  };
  const starting = pnpmInvocation(
    ["--filter", "playground", "exec", "next", "start"],
    process.platform,
    env
  );
  logDir = mkdtempSync(join(tmpdir(), "nextly-environment-search-"));
  logFile = join(logDir, "server.log");
  const log = openSync(logFile, "a");
  try {
    server = spawn(starting.command, starting.args, {
      cwd: NEXTLY_ROOT,
      env,
      stdio: ["ignore", log, log],
      shell: starting.shell,
      // Its own process group on POSIX, so `stop` ends pnpm and the
      // `next start` under it together.
      detached: process.platform !== "win32",
    });
  } finally {
    // The server holds its own copy of the descriptor.
    closeSync(log);
  }
  await waitForHealth(stagingUrl, 120_000);
});

test.afterAll(async () => {
  if (server?.pid !== undefined) {
    // On Windows the handle is the shell the wrapper asked for, so the tree
    // kill reaches `next start` under it; on POSIX, its process group.
    const treeKill = treeKillCommand(server.pid, process.platform);
    if (treeKill === null) await stop(server);
    else spawnSync(treeKill.command, treeKill.args, { stdio: "ignore" });
  }
  if (logDir !== undefined) rmSync(logDir, { recursive: true, force: true });
});

test.describe("search on a production build, by the environment it starts in", () => {
  test("production sends no noindex, and serves its robots rules and sitemap", async ({
    request,
  }) => {
    const page = await request.get("/", { headers: { cookie: "" } });
    expect(page.status()).toBe(200);
    expect(page.headers()["x-robots-tag"]).toBeUndefined();

    const robots = await request.get("/robots.txt");
    expect(robots.status()).toBe(200);
    const rules = await robots.text();
    expect(rules).toContain("Disallow: /admin/");
    expect(rules).toMatch(/^Sitemap: .+\/sitemap\.xml$/m);
    expect(rules).not.toMatch(/^Disallow: \/$/m);

    const sitemap = await request.get("/sitemap.xml");
    expect(sitemap.status()).toBe(200);
    expect(await sitemap.text()).toContain("<urlset");
  });

  test("staging sends noindex on a page rendered for the request and on one from its prerendered store", async ({
    request,
  }) => {
    const page = await request.get(`${stagingUrl}/`, {
      headers: { cookie: "" },
    });
    expect(page.status()).toBe(200);
    expect(page.headers()["x-robots-tag"]).toBe("noindex");

    // `/site/welcome` is built ahead of time.
    const built = await fromPrerenderedStore(
      request,
      `${stagingUrl}/site/welcome`
    );
    expect(built.cache, "the page came from its prerendered store").toBe("HIT");
    expect(built.robots).toBe("noindex");
  });

  test("staging's robots file lets crawlers reach its pages and names no sitemap, and it serves none", async ({
    request,
  }) => {
    const robots = await request.get(`${stagingUrl}/robots.txt`);
    expect(robots.status()).toBe(200);
    expect(robots.headers()["x-robots-tag"]).toBe("noindex");
    const rules = await robots.text();
    expect(rules).toMatch(/^User-Agent: \*$/im);
    expect(rules).toContain("Disallow: /admin/");
    expect(rules).not.toMatch(/^Disallow: \/$/m);
    expect(rules).not.toMatch(/^Sitemap:/m);

    const sitemap = await request.get(`${stagingUrl}/sitemap.xml`);
    expect(sitemap.status()).toBe(404);
  });
});
