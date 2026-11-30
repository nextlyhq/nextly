/**
 * Media's two times, measured on a production build of the playground: how
 * long after the click the library's first screen is fully drawn,
 *
 * - on a revisit: back to Media from the dashboard in the same tab, with its
 *   code, data and pictures already in the browser (target: 150 ms);
 * - on a first click: Media clicked from the dashboard in a new tab, with the
 *   network at 80 ms of latency and 10 Mbps down, and the pictures in the
 *   browser's cache from an earlier visit (target: 550 ms).
 *
 * "Fully drawn" is every one of the first screen's items (`FIRST_SCREEN`)
 * showing its picture at full opacity, read in the page on every frame from
 * the click's own timestamp. Local SQLite, 1440×900 at a pixel density of 1,
 * the grid, `--items` images (300 by default) uploaded through the admin, and
 * the median of `--runs` runs (5). The times are recorded, never judged: they
 * move from machine to machine, and what every pull request is held to is the
 * speed check's counts (`measure.mjs`).
 *
 *   node e2e/admin-speed/media-timing.mjs [--build] [--items 300] [--runs 5]
 *                                         [--json out.json]
 *
 * `--build` makes the production build first, into a folder of its own
 * (`DIST_DIR`); without it, the last build there is served.
 *
 * @module admin-speed/media-timing
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { chromium } from "@playwright/test";

import {
  FIRST_SCREEN,
  MEDIA_LINK,
  DASHBOARD_LINK,
  ROOT_PREFIX,
  firstScreenDrawn,
  mediaDrawn,
  railLink,
  removeUploadsSince,
  uploadMediaFixture,
  uploadedFiles,
} from "./media.mjs";
import {
  PLAYGROUND,
  ROOT,
  flag,
  openForm,
  option,
  playgroundEnv,
  portOpen,
  prepare,
  run,
  signIn,
  sleep,
  startServer,
  widgetCell,
} from "./playground.mjs";

// A port of its own, never the speed check's or the production suite's: a
// server of another run listening there would answer this one's browser.
const PORT = Number(process.env.MEDIA_TIMING_PORT || 3105);
const BASE = `http://localhost:${PORT}`;
const DIST_DIR = ".next-media-timing";
const DB_FILE = path.join(PLAYGROUND, "data", "media-timing.db");
const DB_URL = "file:./data/media-timing.db";
/** The slow network of the first click: latency, and 10 Mbps down in bytes. */
const LATENCY_MS = 80;
const DOWNLOAD_BYTES_PER_S = 10_000_000 / 8;
/** The two targets, reported beside each median. */
const TARGETS = { revisitMs: 150, firstClickMs: 550 };
/** How long the screen is left to settle before each click. */
const SETTLE_MS = 1000;

/** The file in the build folder naming the commit it was built from. */
const BUILT_FROM = "built-from-commit";

/** The view both times are taken in, as the toolbar names it. */
const GRID_VIEW = "Grid view";

const ITEMS = Number(option("items") ?? 300);
const RUNS = Number(option("runs") ?? 5);

/**
 * Run in the page before a click: resolves with the milliseconds from the
 * click to the first frame in which `drawn(args)` holds. The click's own
 * timestamp is on the page's clock, so nothing of the harness is counted.
 */
function drawnAfterClick(drawn, args) {
  return new Promise((resolve, reject) => {
    let clickedAt;
    addEventListener("click", event => (clickedAt = event.timeStamp), {
      capture: true,
      once: true,
    });
    const until = performance.now() + 60_000;
    const frame = () => {
      if (clickedAt !== undefined && drawn(args))
        return resolve(Math.round(performance.now() - clickedAt));
      if (performance.now() > until)
        return reject(new Error("Media was not drawn within a minute"));
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

/**
 * Clicks `link` and returns how long Media took to be fully drawn in the
 * grid. A time that is not a number fails the run rather than joining it:
 * the measurement lives on the page, so a click that loaded a new document
 * instead of moving within the admin loses it.
 */
async function timeClick(page, link) {
  const args = JSON.stringify({
    count: FIRST_SCREEN,
    contains: ROOT_PREFIX,
    view: GRID_VIEW,
  });
  // Started before the click and kept on the page, which a client-side
  // navigation keeps; `void` so this call does not wait for it.
  const measure = String(drawnAfterClick);
  const drawn = String(firstScreenDrawn);
  await page.evaluate(
    `void (globalThis.__mediaDrawnMs = (${measure})(${drawn}, ${args}))`
  );
  await link.click();
  const ms = await page.evaluate("globalThis.__mediaDrawnMs");
  if (!Number.isFinite(ms))
    throw new Error(
      `Media's time was lost (${String(ms)}): the click loaded a new page instead of moving within the admin`
    );
  return ms;
}

/**
 * HEAD, marked `-dirty` when the working tree differs from it, since a
 * build of uncommitted changes is not the commit's.
 */
function builtFrom() {
  const git = args =>
    execFileSync("git", args, { cwd: ROOT }).toString().trim();
  const head = git(["rev-parse", "HEAD"]);
  return git(["status", "--porcelain", "--untracked-files=no"])
    ? `${head}-dirty`
    : head;
}

/** The commit the served build names, or why it names none. */
function servedCommit() {
  const file = path.join(PLAYGROUND, DIST_DIR, BUILT_FROM);
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").trim()
    : "unknown: this build names no commit; run with --build";
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function removeDatabase() {
  for (const suffix of ["", "-shm", "-wal"])
    fs.rmSync(DB_FILE + suffix, { force: true });
}

async function main() {
  if (await portOpen(PORT))
    throw new Error(
      `port ${PORT} is already in use; stop what listens there, or set MEDIA_TIMING_PORT to a free one`
    );
  removeDatabase();
  const env = playgroundEnv("sqlite", DB_URL, {
    port: PORT,
    distDir: DIST_DIR,
  });
  const productionEnv = { ...env, NODE_ENV: "production" };
  const uploadsBefore = uploadedFiles();
  let server;
  let browser;
  // Everything after the database is made sits inside `try`, so a failed
  // seed or build still removes it.
  try {
    prepare(env);
    if (flag("build")) {
      run("pnpm --filter playground exec next build", env);
      // The commit the build was made from, so a later run without
      // `--build` reports what it serves, not whatever is checked out.
      fs.writeFileSync(
        path.join(PLAYGROUND, DIST_DIR, BUILT_FROM),
        builtFrom()
      );
    } else if (!fs.existsSync(path.join(PLAYGROUND, DIST_DIR)))
      throw new Error(
        `no build in apps/playground/${DIST_DIR}; run with --build`
      );
    server = await startServer(productionEnv);
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    const setup = await context.newPage();
    await openForm(setup, BASE);
    await signIn(setup);
    await setup.goto(`${BASE}/admin/media`, { timeout: 120_000 });
    console.log(`[media-timing] uploading ${ITEMS} images`);
    await uploadMediaFixture(setup, { root: ITEMS, inFolder: 0, tag: PORT });
    await setup.close();
    // Then a restart, as a deploy makes, so the pictures are served as an
    // older library's are: from the files `public/` held at the start.
    await server.stop();
    server = await startServer(productionEnv);
    await (await fetch(`${BASE}/admin`)).arrayBuffer();
    // The grid, picked in the toolbar as a person picks it; every visit
    // below also puts the first screen's pictures in the browser's cache.
    const setupAgain = await context.newPage();
    await setupAgain.goto(`${BASE}/admin/media`, { timeout: 120_000 });
    await setupAgain
      .getByRole("button", { name: GRID_VIEW, exact: true })
      .click();
    await mediaDrawn(setupAgain, ROOT_PREFIX, GRID_VIEW);
    await setupAgain.close();

    const revisitMs = [];
    for (let i = 0; i < RUNS; i++) {
      const page = await context.newPage();
      await page.goto(`${BASE}/admin/media`, { timeout: 120_000 });
      await mediaDrawn(page, ROOT_PREFIX, GRID_VIEW);
      await railLink(page, DASHBOARD_LINK).click();
      await widgetCell(page).waitFor({ timeout: 120_000 });
      await sleep(SETTLE_MS);
      revisitMs.push(await timeClick(page, railLink(page, MEDIA_LINK)));
      await page.close();
    }

    const firstClickMs = [];
    for (let i = 0; i < RUNS; i++) {
      const page = await context.newPage();
      await page.goto(`${BASE}/admin`, { timeout: 120_000 });
      await widgetCell(page).waitFor({ timeout: 120_000 });
      await sleep(SETTLE_MS);
      // Only latency and download speed are slowed: a click uploads next
      // to nothing.
      const cdp = await context.newCDPSession(page);
      await cdp.send("Network.enable");
      await cdp.send("Network.emulateNetworkConditions", {
        offline: false,
        latency: LATENCY_MS,
        downloadThroughput: DOWNLOAD_BYTES_PER_S,
        uploadThroughput: -1,
      });
      firstClickMs.push(await timeClick(page, railLink(page, MEDIA_LINK)));
      await page.close();
    }

    const cpus = os.cpus();
    const result = {
      commit: servedCommit(),
      machine: {
        cpu: cpus[0]?.model,
        cores: cpus.length,
        memoryGb: Math.round(os.totalmem() / 2 ** 30),
        platform: `${os.platform()} ${os.release()}`,
        node: process.version,
        browser: `Chromium ${browser.version()}`,
      },
      items: ITEMS,
      revisit: {
        medianMs: median(revisitMs),
        targetMs: TARGETS.revisitMs,
        runsMs: revisitMs,
      },
      firstClick: {
        medianMs: median(firstClickMs),
        targetMs: TARGETS.firstClickMs,
        runsMs: firstClickMs,
        network: { latencyMs: LATENCY_MS, downloadMbps: 10 },
      },
    };
    console.log(JSON.stringify(result, null, 2));
    const json = option("json");
    if (json) fs.writeFileSync(json, `${JSON.stringify(result, null, 2)}\n`);
  } finally {
    await browser?.close();
    await server?.stop();
    removeUploadsSince(uploadsBefore, PORT);
    removeDatabase();
  }
}

await main();
