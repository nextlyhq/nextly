/**
 * The admin speed check: how many statements a production start sends, and
 * how many admin requests, rounds and statements each main screen costs, on
 * every dialect, compared with the numbers pinned in `pins.json`.
 *
 * Each run starts the playground's production build cold, with `preload.mjs`
 * loaded into the server so every statement it sends is logged (and held, for
 * the delayed start, as a far-away database would). The start is every
 * statement until the database falls quiet, the work it leaves running after
 * Nextly says it has started included. A browser then opens the sign-in
 * screen, signs in, and opens the dashboard, a collection list and an entry's
 * edit page, each in a fresh tab; then Media in the grid, in the list and
 * inside a folder, each also counting the pictures it downloads (`media.mjs`).
 *
 *   node e2e/admin-speed/measure.mjs [--build] [--dialects sqlite,postgresql,mysql]
 *                                    [--update-pins] [--json out.json]
 *
 * A count above its pin fails, naming it. So does one below its pin: a change
 * that makes the admin cheaper lowers the pin in the same pull request
 * (`--update-pins` writes the measured values). Statement counts move by a few
 * between runs (polling and background work), so they are compared with a
 * slack of `STATEMENT_SLACK`; requests are compared exactly and rounds with a
 * slack of one, since a round is judged from timing.
 *
 * Two comparisons run on PostgreSQL alone, start only: the same start with
 * every round trip delayed by `DELAY_MS`, and with `EXTRA_COLLECTIONS` more
 * collections. Each is pinned as growth over the plain start; a start that
 * does a fixed amount of work grows by nothing, and that pin can only fall.
 * The delayed start also fails when the admin page's first byte, asked for as
 * the server listens, takes longer than `FIRST_BYTE_LIMIT_MS`.
 *
 * PostgreSQL and MySQL need `E2E_DB_SERVER_URL_POSTGRESQL` and
 * `E2E_DB_SERVER_URL_MYSQL` (a server address with no database), or the
 * defaults of `../support/e2e-database.mjs`; each run creates and drops a
 * database of its own there.
 *
 * @module admin-speed/measure
 */
import fs from "node:fs";
import path from "node:path";

import { chromium } from "@playwright/test";

import { e2eDatabase } from "../support/e2e-database.mjs";
import {
  dropServerDatabase,
  recreateServerDatabase,
} from "../support/server-database.mjs";
import { sharedCacheMayKeep } from "../support/shared-cache.mjs";

import {
  DASHBOARD_LINK,
  FIRST_SCREEN,
  FOLDER_NAME,
  FOLDER_PREFIX,
  MEDIA_LINK,
  ROOT_PREFIX,
  firstScreenPictures,
  mediaDrawn,
  railLink,
  removeUploadsSince,
  uploadMediaFixture,
  uploadedFiles,
  watchPictures,
} from "./media.mjs";
import {
  PLAYGROUND,
  ROOT,
  flag,
  openForm as openFormAt,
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

const PINS_FILE = path.join(ROOT, "e2e", "admin-speed", "pins.json");
const DIST_DIR = ".next-admin-speed";
// A port of its own, never the production suite's (`E2E_PROD_PORT`): a server
// of another run already listening there would answer this check's browser
// while its statements came from this run's server.
const PORT = Number(process.env.ADMIN_SPEED_PORT || 3103);
const BASE = `http://localhost:${PORT}`;

/**
 * How far a start's or a screen's statements may move from their pin. Every
 * screen load pays the reads on a timer (`TIMED_READS`); what still moves
 * between runs of one commit is the start's, and background work (a job
 * poll, a webhook drain) landing inside a load or not.
 */
const STATEMENT_SLACK = 0.05;
/** The least a growth pin allows either way, as two starts differ by a few. */
const GROWTH_SLACK_MIN = 5;
const ROUND_SLACK = 1;
const DELAY_MS = 100;
/**
 * How soon, at most, the admin page's first byte may arrive after the server
 * listens, on the delayed start: a start that holds the page takes about
 * 104 s. The tighter judgement is against the server's own first answer,
 * below, as that answer alone takes seconds on a busy machine.
 */
const FIRST_BYTE_LIMIT_MS = 10_000;
/**
 * How much later than the server's first answer to any page the admin page's
 * first byte may come. The page is prebuilt, so it adds no wait of its own;
 * what remains is the server answering its first request at all, which on a
 * busy machine takes seconds whatever the page.
 */
const FIRST_BYTE_OVER_SERVER_MS = 1000;
const EXTRA_COLLECTIONS = 45;
/** Every browser's window: the size the admin's speed is judged at. */
const VIEWPORT = { width: 1440, height: 900 };
/**
 * How many images Media's fixture puts in the library's root: more than one
 * page of it, so the screen pages as a real library does. The folder holds
 * one first screen's worth.
 */
const MEDIA_ROOT_ITEMS = 36;
/**
 * How far a screen's picture bytes may move from their pin, either way. The
 * same images are uploaded on every run, but the server's resizing may round
 * a few bytes differently on another machine's processor.
 */
const BYTES_SLACK = 0.02;
const QUIET_MS = 1500;
/** How long an open request is waited for once nothing else happens. */
const OPEN_WAIT_MS = 10_000;
/** How many times each screen is loaded; see `steady`. */
const SAMPLES = 5;
/** How long the database must be quiet before a start counts as finished. */
const START_QUIET_MS = 4000;

/**
 * The reads the server makes at most once per interval rather than once per
 * request, each named by the source constant that sets its interval: the
 * stored schema version, the general settings row, the expiry of each cache
 * tag served, the session's standing and a collection's registry row. A load
 * that starts within one of these intervals of the last read skips it, so
 * whether a load paid it depended on how fast the machine ran the loads
 * before it: they ran about two seconds apart, right at the two-second
 * intervals. Read from the source, so a changed interval cannot leave the
 * wait behind.
 *
 * Reads kept for thirty seconds or more (permissions, a companion table's
 * readiness, pending release transitions) are not waited out: five loads span
 * less than that, so such a read lands in one load at most, and the fewest
 * any load took leaves it out.
 */
const TIMED_READS = [
  [
    "packages/nextly/src/domains/schema/stored-schema-seq.ts",
    "SCHEMA_VERSION_READ_INTERVAL_MS",
  ],
  [
    "packages/nextly/src/services/general-settings/general-settings-service.ts",
    "GENERAL_SETTINGS_READ_INTERVAL_MS",
  ],
  ["packages/nextly/src/runtime/cache/tag-expiry-view.ts", "TAG_LOOKUP_TTL_MS"],
  [
    "packages/nextly/src/auth/session/session-standing.ts",
    "SESSION_STANDING_TTL_MS",
  ],
  [
    "packages/nextly/src/domains/dynamic-collections/services/collection-row-cache.ts",
    "COLLECTION_ROW_LIFETIME_MS",
  ],
];
/** How far past the longest interval a load starts, so timer jitter cannot put it just inside. */
const TIMED_READ_MARGIN_MS = 250;

/** A numeric `export const` of a source file; throws when it is not there. */
function sourceConstant(file, name) {
  const text = fs.readFileSync(path.join(ROOT, file), "utf8");
  const match = text.match(new RegExp(`export const ${name} = ([0-9_]+);`));
  if (!match) throw new Error(`${name} is no longer a number in ${file}`);
  return Number(match[1].replaceAll("_", ""));
}

/**
 * How long each counted load waits, after everything before it has fallen
 * quiet, so it pays every timed read: the same reads on every load and every
 * machine, rather than whichever intervals happened to have run out.
 */
const TIMED_READ_WAIT_MS =
  Math.max(...TIMED_READS.map(([file, name]) => sourceConstant(file, name))) +
  TIMED_READ_MARGIN_MS;

const DIALECTS = (option("dialects") ?? "sqlite,postgresql,mysql").split(",");

/** The database a run of `dialect` uses, made empty, and the env that points at it. */
async function freshDatabase(dialect, extra, key = PORT) {
  if (dialect === "sqlite") {
    const file = path.join(PLAYGROUND, "data", "admin-speed.db");
    for (const suffix of ["", "-shm", "-wal"])
      fs.rmSync(file + suffix, { force: true });
    return { database: null, url: "file:./data/admin-speed.db" };
  }
  const serverUrl = process.env[`E2E_DB_SERVER_URL_${dialect.toUpperCase()}`];
  const database = e2eDatabase({
    // Names the database: the server's port, or a key of its own for a
    // database kept beside another, as the start-only measurements' are.
    port: key,
    env: {
      E2E_DB_DIALECT: dialect,
      ...(serverUrl ? { E2E_DB_SERVER_URL: serverUrl } : {}),
    },
  });
  await recreateServerDatabase(database);
  return { database, url: database.url, extra };
}

/** The environment of a run on this check's port and build. */
function serverEnv(dialect, url, options = {}) {
  return playgroundEnv(dialect, url, {
    port: PORT,
    distDir: DIST_DIR,
    ...options,
  });
}

function readLog(file) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

/**
 * A start: asks for the admin page as soon as the server listens, then waits
 * until no statement has been sent for `START_QUIET_MS`. Returns the
 * statements sent until then and when the page's first byte arrived.
 */
async function startOf(server, log) {
  const firstByte = fetch(`${BASE}/admin`).then(async response => {
    const at = Date.now() - server.listening;
    if (response.status >= 500) {
      throw new Error(
        `the admin answered ${response.status}:\n${server.output().slice(-2000)}`
      );
    }
    await response.arrayBuffer();
    return at;
  });
  // A file the server sends as it is, asked for at the same moment: what the
  // server takes to answer anything at all once it listens, which the admin
  // page's first byte is read against. A file, not a page, so nothing of the
  // app's layouts is rendered for it.
  const anyPage = fetch(`${BASE}/next.svg`).then(async response => {
    const at = Date.now() - server.listening;
    await response.arrayBuffer();
    return at;
  });
  const firstByteMs = await firstByte;
  const anyPageFirstByteMs = await anyPage;
  const until = Date.now() + 900_000;
  let count = -1;
  let since = Date.now();
  for (;;) {
    const now = readLog(log).length;
    if (now !== count) {
      count = now;
      since = Date.now();
    } else if (Date.now() - since >= START_QUIET_MS) break;
    if (Date.now() > until) throw new Error("the start never fell quiet");
    await sleep(200);
  }
  return {
    statements: count,
    firstByteMs,
    anyPageFirstByteMs,
    seconds: Number(((since - server.started) / 1000).toFixed(1)),
  };
}

/**
 * The admin page as a visitor with no session is sent it, twice, once the
 * start has fallen quiet and the page has settled: whether both are the same bytes, whether its headers
 * let a shared cache keep it, and how many statements were sent while it was
 * served. A prebuilt page is the same for everyone and reads nothing.
 */
async function pageServed(log) {
  // Once after the start, to let the page settle: the copy the build wrote
  // describes the database the build saw, and is refreshed in the background
  // the first time it is served after a write. Two visitors are compared after.
  await (await fetch(`${BASE}/admin`)).arrayBuffer();
  await sleep(1500);
  const before = readLog(log).length;
  const first = await fetch(`${BASE}/admin`);
  const second = await fetch(`${BASE}/admin`);
  const [a, b] = [await first.text(), await second.text()];
  // Long enough for anything the page set off to reach the database.
  await sleep(1000);
  return {
    sameBytes: a === b,
    keepable: sharedCacheMayKeep(first.headers.get("cache-control")),
    statements: readLog(log).length - before,
  };
}

/** The longest chain of admin requests in which each began after an earlier one ended. */
function roundsOf(requests) {
  const sorted = [...requests].sort((a, b) => a.start - b.start);
  const depth = new Map();
  for (const request of sorted) {
    let d = 1;
    for (const before of sorted) {
      if (
        before !== request &&
        before.end !== undefined &&
        before.end <= request.start
      ) {
        d = Math.max(d, (depth.get(before) ?? 1) + 1);
      }
    }
    depth.set(request, d);
  }
  return Math.max(0, ...depth.values());
}

/** Watches one page's admin requests until none has started for `QUIET_MS`. */
function watch(page) {
  const requests = [];
  let lastStart = Date.now();
  page.on("request", request => {
    // A new document in the tab (a redirect to the sign-in page, say) ends
    // the old one's requests, which then never report an answer.
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      const now = Date.now();
      for (const r of requests) if (r.end === undefined) r.end = now;
    }
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith("/admin/api/") || pathname.endsWith("/dev-reload"))
      return;
    // A picture is not an API request, even when the admin draws it through
    // its own media route (`/admin/api/media/file/...`): Media's pictures are
    // counted, and pinned, as pictures (`watchPictures`). Each one's address
    // carries its upload's own name, so as a request kind it would differ on
    // every run and could never be pinned.
    if (request.resourceType() === "image") return;
    const entry = {
      method: request.method(),
      path: pathname,
      start: Date.now(),
    };
    request.__speed = entry;
    requests.push(entry);
    lastStart = entry.start;
  });
  let lastEnd = Date.now();
  const end = request => {
    if (!request.__speed) return;
    request.__speed.end = Date.now();
    lastEnd = request.__speed.end;
  };
  page.on("requestfinished", end);
  page.on("requestfailed", end);
  // A response whose body the admin never reads (a superseded query) fires
  // neither event above, so its arrival counts as the answer too.
  page.on("response", response => end(response.request()));
  const open = () => requests.some(r => r.end === undefined);
  return {
    requests,
    // Done once every admin request has answered and none has started or
    // answered for `QUIET_MS`. A slow request is waited for, up to
    // `OPEN_WAIT_MS` with nothing else happening; one still open then is
    // marked as never answered (a request of a page the tab has since
    // replaced reports no end at all) and judged by `compare`. A load that
    // keeps starting requests for a minute fails outright.
    async quiet() {
      const until = Date.now() + 60_000;
      for (;;) {
        const idle = Date.now() - Math.max(lastStart, lastEnd);
        if (!open() && idle >= QUIET_MS) break;
        if (open() && idle >= OPEN_WAIT_MS) {
          for (const r of requests)
            if (r.end === undefined)
              Object.assign(r, { end: Date.now(), unanswered: true });
          break;
        }
        if (Date.now() > until)
          throw new Error(
            `a load of ${page.url()} kept sending requests for a minute`
          );
        await sleep(100);
      }
      return Date.now();
    },
  };
}

/**
 * One load: runs `load` on a new page, after `before` where given, until no
 * request has started for `QUIET_MS`, and counts what it cost. With
 * `pictures`, it also counts the pictures the load downloaded, and `after`
 * then runs on the same page, returning more picture counts.
 */
async function sample(
  context,
  log,
  load,
  { before, pictures: counted, after }
) {
  const page = await context.newPage();
  const watcher = watch(page);
  const pictures = counted ? await watchPictures(page) : undefined;
  if (before) {
    // What comes before the counted moment (opening the form, typing) is
    // left out: its requests are dropped once it has fallen quiet.
    await before(page);
    await watcher.quiet();
    await pictures?.settled();
    watcher.requests.length = 0;
    pictures?.reset();
  }
  // Every timed read's interval has run out, so this load pays each of them.
  await sleep(TIMED_READ_WAIT_MS);
  const from = Date.now();
  const kept = await load(page);
  const to = await watcher.quiet();
  // The load's own requests, before anything `after` sends on the same page.
  const requests = [...watcher.requests];
  // The first screen's own pictures, as drawn, then everything the load
  // fetched, then what `after` counts.
  const shown = pictures && (await firstScreenPictures(page));
  const all = pictures && (await pictures.settled());
  const first = pictures?.costOf(shown);
  const drawn = pictures && {
    firstScreenRequests: first.requests,
    firstScreenBytes: first.bytes,
    requests: all.requests,
    bytes: all.bytes,
    ...(after ? await after(page, pictures) : {}),
  };
  await page.close();
  // How long after the load began the startup request was sent: the admin
  // sends it as early as it can, so a later start is a slower screen even
  // when no count moves. Reported, never pinned, as it is a time.
  const startup = requests.find(r => r.path.endsWith("/admin/api/startup"));
  return {
    kept,
    startupStartsMs: startup === undefined ? null : startup.start - from,
    requests: requests.length,
    rounds: roundsOf(requests),
    statements: readLog(log).filter(s => s.t >= from && s.t <= to).length,
    kinds: requests.map(r => `${r.method} ${kindOf(r.path)}`),
    unanswered: requests
      .filter(r => r.unanswered)
      .map(r => `${r.method} ${kindOf(r.path)}`),
    pictures: drawn,
  };
}

/**
 * A request's kind: its method and path, with ids made generic, since every
 * run seeds its own rows and an entry's id differs from run to run.
 */
function kindOf(pathname) {
  return pathname
    .split("/")
    .map(part =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        part
      ) || /^\d+$/.test(part)
        ? ":id"
        : part
    )
    .join("/");
}

/** How many of each kind of request a load sent. */
function tally(kinds) {
  const counts = {};
  for (const kind of kinds) counts[kind] = (counts[kind] ?? 0) + 1;
  return counts;
}

/**
 * The same load `SAMPLES` times. Some requests are sent more often in some
 * loads than others: one sent twice when two parts of a screen race to ask
 * for it, or one a timer fires near the end of a load. So each kind of
 * request counts the fewest times any load sent it, and a kind some loads
 * did not send at all is kept apart as occasional. A request the admin always
 * sends is in every load, so a new one is caught by its kind, and one more of
 * a kind by its number. Rounds and statements are likewise the fewest any load
 * took: a slow answer can add a round to one load, and an extra copy of a
 * request sends its own statements, but a real new step is in every load.
 */
async function steady(context, log, load, { fresh, ...options } = {}) {
  const samples = [];
  for (let i = 0; i < SAMPLES; i++) {
    const own = fresh ? await fresh() : context;
    samples.push(await sample(own, log, load, options));
    if (fresh) await own.close();
  }
  const tallies = samples.map(x => tally(x.kinds));
  const kinds = {};
  const occasional = [];
  for (const kind of new Set(tallies.flatMap(t => Object.keys(t)))) {
    const fewest = Math.min(...tallies.map(t => t[kind] ?? 0));
    if (fewest > 0) kinds[kind] = fewest;
    else occasional.push(kind);
  }
  const fewestStatements = Math.min(...samples.map(x => x.statements));
  return {
    kept: samples[0].kept,
    startupStartsMs: median(samples.map(x => x.startupStartsMs)),
    mostStatements: Math.max(...samples.map(x => x.statements)),
    eachStatements: samples.map(x => x.statements),
    result: {
      requests: Object.values(kinds).reduce((a, b) => a + b, 0),
      rounds: Math.min(...samples.map(x => x.rounds)),
      statements: fewestStatements,
      kinds,
      occasional: occasional.sort(),
      unanswered: [...new Set(samples.flatMap(x => x.unanswered))].sort(),
      // Each picture count is the fewest any load took, as requests are.
      ...(samples[0].pictures && {
        pictures: Object.fromEntries(
          Object.keys(samples[0].pictures).map(key => [
            key,
            Math.min(...samples.map(x => x.pictures[key])),
          ])
        ),
      }),
    },
  };
}

/** The middle of the times measured, or null when none was. */
function median(values) {
  const known = values.filter(v => v !== null).sort((a, b) => a - b);
  if (known.length === 0) return null;
  const mid = Math.floor(known.length / 2);
  return known.length % 2 === 1
    ? known[mid]
    : Math.round((known[mid - 1] + known[mid]) / 2);
}

/** A full measurement of one dialect: the start and every screen. */
async function measureDialect(dialect, dir) {
  const { database, url } = await freshDatabase(dialect);
  // What the playground's uploads folder held, so Media's fixture leaves
  // nothing of its own behind.
  const uploadsBefore = uploadedFiles();
  const log = path.join(dir, `${dialect}.statements.jsonl`);
  fs.rmSync(log, { force: true });
  // Everything acquired is released in `finally`, whichever step failed.
  let browser;
  let server;
  // `timings` sits beside `screens`, not in it, so `--update-pins` never
  // writes a time, or the most statements a load took, into the pins.
  const out = { start: {}, screens: {}, timings: {} };
  const keep = (name, measured) => {
    out.timings[name] = {
      startupStartsMs: measured.startupStartsMs,
      mostStatements: measured.mostStatements,
      eachStatements: measured.eachStatements,
    };
    return measured.result;
  };
  try {
    prepare(serverEnv(dialect, url));
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: VIEWPORT });
    server = await startServer(
      serverEnv(dialect, url, { log, production: true })
    );
    // The start, alone: the admin page is asked for the moment the server
    // listens, which begins a start that only a request begins, and the start
    // is every statement until the database has been quiet for a while, the
    // work it leaves running after Nextly says it has started included.
    const started = await startOf(server, log);
    out.firstByteMs = started.firstByteMs;
    out.anyPageFirstByteMs = started.anyPageFirstByteMs;
    out.start.statements = started.statements;
    // Once the start has fallen quiet: how the page itself is served.
    out.page = await pageServed(log);

    const fresh = () => browser.newContext({ viewport: VIEWPORT });
    const openForm = page => openFormAt(page, BASE);
    // Each screen's wait names something only that screen draws once its data
    // is in. The sign-in form has a `main` and a textbox of its own, and the
    // signed-in frame paints its outline before the server answers, so a bare
    // `main` or the first textbox matches a screen that has not loaded, or
    // the sign-in form drawn in its place. Signed in: the rail's column says
    // the server has confirmed the session (`signIn`).

    // The sign-in screen, signed out, on the started server.
    out.screens.login = keep(
      "login",
      await steady(context, log, openForm, { fresh })
    );

    // Signing in through the real form, counted from the click.
    out.screens.signin = keep(
      "signin",
      await steady(context, log, signIn, {
        fresh,
        before: openForm,
      })
    );

    // The signed-in browser whose fresh tabs open the remaining screens.
    const first = await context.newPage();
    await openForm(first);
    await signIn(first);
    await first.close();

    // The dashboard: a widget's cell, which its outline does not draw
    // (`widgetCell`). The list: a row's way in, a link the entries table draws for each row
    // and not over its outline rows.
    const entryLink = p =>
      p
        .getByRole("table", { name: "Entries table" })
        .locator("a[data-row-entry]")
        .first();
    // The edit page: the entry's own Title field.
    const titleBox = p =>
      p.getByRole("main").getByRole("textbox", { name: /^title/i });
    out.screens.dashboard = keep(
      "dashboard",
      await steady(
        context,
        log,
        async page => {
          await page.goto(`${BASE}/admin`, { timeout: 120_000 });
          await widgetCell(page).waitFor({ timeout: 120_000 });
        },
        {}
      )
    );
    const list = await steady(
      context,
      log,
      async page => {
        await page.goto(`${BASE}/admin/collections/posts`, {
          timeout: 120_000,
        });
        await entryLink(page).waitFor({ timeout: 120_000 });
        return entryLink(page).getAttribute("href");
      },
      {}
    );
    out.screens.list = keep("list", list);
    const href = list.kept;
    out.screens.edit = keep(
      "edit",
      await steady(
        context,
        log,
        async page => {
          await page.goto(new URL(href, BASE).toString(), { timeout: 120_000 });
          await titleBox(page).waitFor({ timeout: 120_000 });
        },
        {}
      )
    );

    // Media, last: its fixture's uploads would otherwise land in the
    // screens above, which the dashboard's widgets read.
    const setup = await context.newPage();
    await setup.goto(`${BASE}/admin/media`, { timeout: 120_000 });
    await uploadMediaFixture(setup, {
      root: MEDIA_ROOT_ITEMS,
      inFolder: FIRST_SCREEN,
      tag: PORT,
    });
    await setup.close();
    // Then a restart, as a deploy makes: a production server serves the
    // files `public/` held when it started as they are, and those uploaded
    // since through Nextly's own route. A library's pictures are mostly
    // older than the server, so they are counted as served after one.
    await server.stop();
    server = await startServer(
      serverEnv(dialect, url, { log, production: true })
    );
    await startOf(server, log);
    Object.assign(out.screens, await mediaScreens(browser, context, log, keep));
  } finally {
    await browser?.close();
    await server?.stop();
    removeUploadsSince(uploadsBefore, PORT);
    if (database) await dropServerDatabase(database).catch(() => {});
  }
  return out;
}

/**
 * Media, each load in a fresh browser holding only the session and the
 * stored choices, so nothing is cached: in the grid, inside a folder (from
 * the grid, counted from the click on the folder) and in the list. Each also
 * counts the pictures it downloaded, and the grid and the list then count the
 * pictures a normal reload and a revisit in the same tab (to the dashboard
 * and back through the rail) ask the server for.
 */
async function mediaScreens(browser, context, log, keep) {
  // The view picked in the toolbar, as a person picks it, wherever the
  // admin keeps that choice; the fresh browsers start from what it kept.
  // Its tab is closed before any load is counted: an open admin tab polls,
  // and its statements would land in the counted loads'.
  const chooseView = async name => {
    const setup = await context.newPage();
    await setup.goto(`${BASE}/admin/media`, { timeout: 120_000 });
    await setup.getByRole("button", { name, exact: true }).click();
    await mediaDrawn(setup, ROOT_PREFIX, name);
    await setup.close();
    const storageState = await context.storageState();
    return () => browser.newContext({ viewport: VIEWPORT, storageState });
  };
  // Each load waits for the view chosen: the grid and the list download
  // the same pictures, so the other view would otherwise pass unnoticed.
  const openMedia = view => async page => {
    await page.goto(`${BASE}/admin/media`, { timeout: 120_000 });
    await mediaDrawn(page, ROOT_PREFIX, view);
  };
  const reloadAndRevisit = view => async (page, pictures) => {
    pictures.reset();
    await page.reload({ timeout: 120_000 });
    await mediaDrawn(page, ROOT_PREFIX, view);
    const reload = await pictures.settled();
    await railLink(page, DASHBOARD_LINK).click();
    await widgetCell(page).waitFor({ timeout: 120_000 });
    await pictures.settled();
    pictures.reset();
    await railLink(page, MEDIA_LINK).click();
    await mediaDrawn(page, ROOT_PREFIX, view);
    const revisit = await pictures.settled();
    return {
      reloadRequests: reload.requests,
      revisitRequests: revisit.requests,
    };
  };
  const screens = {};
  const grid = await chooseView("Grid view");
  screens.mediaGrid = keep(
    "mediaGrid",
    await steady(context, log, openMedia("Grid view"), {
      fresh: grid,
      pictures: true,
      after: reloadAndRevisit("Grid view"),
    })
  );
  screens.mediaFolder = keep(
    "mediaFolder",
    await steady(
      context,
      log,
      async page => {
        await page
          .getByRole("main")
          .getByRole("button", { name: new RegExp(`^${FOLDER_NAME}`) })
          .first()
          .click();
        await mediaDrawn(page, FOLDER_PREFIX, "Grid view");
      },
      { fresh: grid, before: openMedia("Grid view"), pictures: true }
    )
  );
  screens.mediaList = keep(
    "mediaList",
    await steady(context, log, openMedia("List view"), {
      fresh: await chooseView("List view"),
      pictures: true,
      after: reloadAndRevisit("List view"),
    })
  );
  return screens;
}

/**
 * A database for a start-only measurement, migrated, seeded and with the
 * plugins installed, kept under its own `key` so it can be made before the
 * build and stand beside the build's own.
 */
async function preparedDatabase(dialect, { key, extra = 0 }) {
  const { database, url } = await freshDatabase(dialect, extra, key);
  // Dropped at the end of the run too, so one made before the build is not
  // left behind when a later step fails before its measurement drops it.
  if (database) madeDatabases.push(database);
  prepare(serverEnv(dialect, url, { extra }));
  return { database, url };
}

/** Every database a start-only measurement made, dropped when the run ends. */
const madeDatabases = [];

/**
 * The start alone: its statements, with a delay or extra collections. Served
 * from `prepared` when given, a database made before the build, as a deploy
 * migrates its database and then builds and starts: a database seeded after
 * the build has changed every page that reads it, which the build's copies
 * then no longer stand for.
 */
async function measureStart(
  dialect,
  dir,
  { delay = 0, extra = 0, label, prepared }
) {
  const { database, url } =
    prepared ?? (await preparedDatabase(dialect, { key: PORT, extra }));
  const log = path.join(dir, `${dialect}.${label}.statements.jsonl`);
  fs.rmSync(log, { force: true });
  let server;
  try {
    server = await startServer(
      serverEnv(dialect, url, { delay, extra, log, production: true })
    );
    return await startOf(server, log);
  } finally {
    await server?.stop();
    if (database) await dropServerDatabase(database).catch(() => {});
  }
}

/**
 * A count against its pin: over by more than `above` fails, and under by more
 * than `below` asks for the pin to be lowered.
 */
function checkCount(name, value, pin, { above, below }) {
  if (pin === undefined)
    return [`${name}: ${value}, and nothing is pinned for it`];
  if (value > pin + above)
    return [`${name}: ${value}, above its pin of ${pin}`];
  if (value < pin - below)
    return [
      `${name}: ${value}, below its pin of ${pin}; lower the pin (--update-pins)`,
    ];
  return [];
}

/** The allowance of a statement count: a share of its pin, either way. */
function slackOf(pin, share = STATEMENT_SLACK) {
  const slack = pin === undefined ? 0 : Math.ceil(pin * share);
  return { above: slack, below: slack };
}

/**
 * A screen's requests, kind by kind. `racy` holds the kinds this screen is
 * known to send a varying number of times (two parts of it racing to ask for
 * the same thing, or a timer near the end of a load): their number may move,
 * and they may come and go between every load and only some.
 */
function kindProblems(label, values, pin, racy) {
  const problems = [];
  for (const [kind, count] of Object.entries(values.kinds)) {
    const pinned = pin.kinds?.[kind];
    if (pinned === undefined) {
      // A kind once sent only by some loads that every load now sends is a
      // new steady request, unless it is one this screen races on.
      if (!racy.has(kind))
        problems.push(
          `${label}: a new request, ${kind}, sent ${count} time(s) in every load`
        );
    } else if (!racy.has(kind) && count > pinned) {
      problems.push(
        `${label}: ${kind} sent ${count} times in every load, above its pin of ${pinned}`
      );
    } else if (!racy.has(kind) && count < pinned) {
      problems.push(
        `${label}: ${kind} sent ${count} time(s), below its pin of ${pinned}; lower the pin (--update-pins)`
      );
    }
  }
  // A request that never answered is a hang, unless it is one this screen
  // races on and the tab replaced the page that sent it.
  for (const kind of values.unanswered ?? []) {
    if (!racy.has(kind))
      problems.push(
        `${label}: ${kind} never answered within ${OPEN_WAIT_MS / 1000} s`
      );
  }
  // Still sent in some loads is not gone; only a kind no load sent is.
  for (const kind of Object.keys(pin.kinds ?? {})) {
    if (values.kinds[kind] === undefined && !values.occasional.includes(kind))
      problems.push(
        `${label}: ${kind} is no longer sent; lower the pin (--update-pins)`
      );
  }
  return problems;
}

/** One screen against its pin: its requests, rounds and statements. */
function screenProblems(label, values, pin, racy) {
  if (!pin) return [`${label}: nothing is pinned for it`];
  return [
    ...kindProblems(label, values, pin, racy),
    // A round is judged from when requests answered, so one more or fewer
    // can be the machine rather than the change.
    ...checkCount(`${label} rounds`, values.rounds, pin.rounds, {
      above: ROUND_SLACK,
      below: ROUND_SLACK,
    }),
    ...checkCount(
      `${label} statements`,
      values.statements,
      pin.statements,
      slackOf(pin.statements)
    ),
    ...picturesProblems(label, values.pictures, pin.pictures),
  ];
}

/**
 * A screen's pictures against their pins, every number measured or pinned:
 * each count of picture requests exactly, as requests are, and each count of
 * bytes within `BYTES_SLACK`. A pinned number no longer measured fails, so a
 * count cannot stop being checked by being dropped.
 */
function picturesProblems(label, values, pin) {
  if (values === undefined && pin === undefined) return [];
  const names = new Set([
    ...Object.keys(values ?? {}),
    ...Object.keys(pin ?? {}),
  ]);
  return [...names].flatMap(name => {
    const value = values?.[name];
    if (value === undefined)
      return [`${label} pictures ${name}: pinned, but no longer counted`];
    return checkCount(
      `${label} pictures ${name}`,
      value,
      pin?.[name],
      /bytes$/i.test(name)
        ? slackOf(pin?.[name], BYTES_SLACK)
        : { above: 0, below: 0 }
    );
  });
}

/**
 * How much a delay or more collections add to the start. Growth may only
 * fall, and a start that does a fixed amount of work has none.
 */
function growthProblems(growth, pins) {
  return Object.entries(growth ?? {}).flatMap(([name, value]) => {
    const pin = pins.growth?.[name];
    // A few statements either way, or 5% of a large growth: bound by the
    // growth itself, so a small one cannot hide a new loop behind the size
    // of the whole start.
    const slack = Math.max(
      GROWTH_SLACK_MIN,
      Math.ceil(Math.abs(pin ?? 0) * STATEMENT_SLACK)
    );
    return checkCount(`growth ${name} (statements)`, value, pin, {
      above: slack,
      below: slack,
    });
  });
}

/** Every difference from the pins, as lines naming the number. */
function compare(measured, pins) {
  const racyOf = name => new Set(pins.racy?.[name] ?? []);
  const problems = [];
  for (const dialect of DIALECTS) {
    const m = measured[dialect];
    const p = pins[dialect] ?? {};
    problems.push(
      ...checkCount(
        `${dialect} start statements`,
        m.start.statements,
        p.start?.statements,
        slackOf(p.start?.statements)
      )
    );
    for (const [name, values] of Object.entries(m.screens))
      problems.push(
        ...screenProblems(
          `${dialect} ${name}`,
          values,
          p.screens?.[name],
          racyOf(name)
        )
      );
  }
  return [
    ...problems,
    ...DIALECTS.flatMap(dialect =>
      pageProblems(dialect, measured[dialect].page)
    ),
    ...growthProblems(measured.growth, pins),
    ...firstByteProblems(measured.delayed),
  ];
}

/** What is wrong with how the admin page was served, when anything is. */
function pageProblems(dialect, page) {
  if (page === undefined) return [];
  const problems = [];
  if (!page.sameBytes)
    problems.push(
      `${dialect} admin page: two visitors were sent different pages`
    );
  if (!page.keepable)
    problems.push(`${dialect} admin page: its headers forbid keeping it`);
  // `statements` is reported, not judged: the server's own background work
  // (the jobs poll, a timer) can land in the window, and a page served from
  // the build's files sends none of its own.
  return problems;
}

/**
 * The admin page's first byte on the delayed start: within a second of the
 * server's own first answer to a page that needs nothing (the admin page adds
 * no wait of its own), and never past the absolute limit, which a start that
 * holds the page would cross.
 */
function firstByteProblems(delayed) {
  if (delayed === undefined) return [];
  const problems = [];
  const overServer = delayed.firstByteMs - delayed.anyPageFirstByteMs;
  if (overServer > FIRST_BYTE_OVER_SERVER_MS)
    problems.push(
      `admin page first byte with ${DELAY_MS} ms per round trip: ${delayed.firstByteMs} ms, ${overServer} ms after the server's first answer to any page (limit ${FIRST_BYTE_OVER_SERVER_MS} ms)`
    );
  if (delayed.firstByteMs > FIRST_BYTE_LIMIT_MS)
    problems.push(
      `admin page first byte with ${DELAY_MS} ms per round trip: ${delayed.firstByteMs} ms, above its limit of ${FIRST_BYTE_LIMIT_MS} ms`
    );
  return problems;
}

async function main() {
  if (await portOpen(PORT)) {
    throw new Error(
      `port ${PORT} is already in use; stop what listens there, or set ADMIN_SPEED_PORT to a free one`
    );
  }
  const dir = path.join(ROOT, "e2e", ".playwright", "admin-speed");
  fs.mkdirSync(dir, { recursive: true });
  // The start-only measurements' databases are made before the build when
  // there is one, so the build's copies of the pages stand for them.
  const growth = DIALECTS.includes("postgresql") && !flag("no-growth");
  const prepared = {};
  if (growth && flag("build")) {
    prepared.delay = await preparedDatabase("postgresql", {
      key: PORT * 100 + 1,
    });
    prepared.extra = await preparedDatabase("postgresql", {
      key: PORT * 100 + 2,
      extra: EXTRA_COLLECTIONS,
    });
  }
  if (flag("build")) {
    // The build prerenders pages that read the database, so it is given a
    // seeded one, as the production browser suite seeds before it builds.
    // The playground stubs out the MySQL driver in a build made for any other
    // dialect, so one build serves all three only when it is made on MySQL.
    const buildDialect = DIALECTS.includes("mysql") ? "mysql" : DIALECTS[0];
    const { database, url } = await freshDatabase(buildDialect);
    const buildEnv = serverEnv(buildDialect, url);
    try {
      prepare(buildEnv);
      run("pnpm --filter playground exec next build", buildEnv);
    } finally {
      if (database) await dropServerDatabase(database).catch(() => {});
    }
  }

  const measured = {};
  for (const dialect of DIALECTS) {
    console.log(`\n[admin-speed] ${dialect}`);
    measured[dialect] = await measureDialect(dialect, dir);
    console.log(JSON.stringify(measured[dialect]));
  }
  if (growth) {
    const plain = measured.postgresql.start.statements;
    const delayed = await measureStart("postgresql", dir, {
      delay: DELAY_MS,
      label: "delay",
      prepared: prepared.delay,
    });
    const extra = await measureStart("postgresql", dir, {
      extra: EXTRA_COLLECTIONS,
      label: "extra",
      prepared: prepared.extra,
    });
    measured.growth = {
      [`withDelay${DELAY_MS}ms`]: delayed.statements - plain,
      [`with${EXTRA_COLLECTIONS}MoreCollections`]: extra.statements - plain,
    };
    measured.delayed = delayed;
    console.log(
      `[admin-speed] delay ${DELAY_MS} ms: ${JSON.stringify(delayed)}`
    );
    console.log(
      `[admin-speed] ${EXTRA_COLLECTIONS} more collections: ${JSON.stringify(extra)}`
    );
  }

  const json = option("json");
  if (json) fs.writeFileSync(json, `${JSON.stringify(measured, null, 2)}\n`);

  const pins = fs.existsSync(PINS_FILE)
    ? JSON.parse(fs.readFileSync(PINS_FILE, "utf8"))
    : {};
  if (flag("update-pins")) {
    const next = { ...pins };
    for (const dialect of DIALECTS)
      next[dialect] = {
        start: measured[dialect].start,
        screens: measured[dialect].screens,
      };
    if (measured.growth) next.growth = measured.growth;
    fs.writeFileSync(PINS_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log(
      `[admin-speed] pins written to ${path.relative(ROOT, PINS_FILE)}`
    );
    return;
  }
  const problems = compare(measured, pins);
  if (problems.length > 0) {
    console.error(
      `\n[admin-speed] ${problems.length} count(s) differ from their pins:\n- ${problems.join("\n- ")}`
    );
    process.exitCode = 1;
  } else {
    console.log("\n[admin-speed] every count is within its pin");
  }
}

try {
  await main();
} finally {
  // A database already dropped by its measurement is dropped again harmlessly.
  for (const database of madeDatabases)
    await dropServerDatabase(database).catch(() => {});
}
