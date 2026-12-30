import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig, devices } from "@playwright/test";

import { e2eDatabase } from "./support/e2e-database.mjs";
import { FONT_CATALOGUE_ORIGIN } from "./support/font-catalogue-server.mjs";
import { interceptUsageData } from "./support/usage-strays.mjs";
import { EVERY_DIALECT } from "./tests/support/every-dialect";
import { E2E_NEXTLY_SECRET } from "./tests/support/preview-links";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NEXTLY_ROOT = path.resolve(HERE, "..");

/**
 * Not 3000. A contributor almost always has the playground running there
 * already, and pointing the suite at it would run destructive tests against
 * the database they are working in. 3001 is taken often enough to matter too.
 */
const PORT = Number(process.env.E2E_PORT) || 3100;

// Every process of the run loads the ingest preload, with one file for the
// run to record each usage-data request in, refused: the suite's server
// through `webServer.env`, the workers and what they start through this
// process's own environment. The run's teardown judges the file
// (`support/usage-strays.mjs`).
const USAGE_STRAYS = interceptUsageData();

/**
 * `localhost`, not `127.0.0.1`, and the difference is not cosmetic: the
 * playground's dev auto-login issues no session for `127.0.0.1`, so the admin
 * renders an empty shell forever and every test times out looking for a screen
 * that is waiting to know who you are. `localhost` is also what a contributor
 * types, so the suite exercises the same origin they do.
 */
const BASE_URL = `http://localhost:${PORT}`;

/**
 * The suite's own database, never the one `pnpm dev:app` uses.
 *
 * A shell `DATABASE_URL` wins over the playground's `.env`, so the server can
 * be pointed at a throwaway database. That is what makes a test allowed to
 * delete things: there is nothing here anyone wanted. A file on SQLite, the
 * default; on PostgreSQL or MySQL (`E2E_DB_DIALECT`), a database the run drops
 * and creates on the server `E2E_DB_SERVER_URL` names
 * (`support/e2e-database.mjs`).
 */
const E2E_DATABASE = e2eDatabase({ port: PORT });

/**
 * On PostgreSQL and MySQL the suite runs only the specs tagged
 * `EVERY_DIALECT`: the document-lock specs, whose answers come from the
 * database's lease rows. The rest runs on SQLite alone. A spec tagged later
 * runs on every dialect with nothing else to change.
 */
const EVERY_DIALECT_ONLY = E2E_DATABASE.dialect !== "sqlite";

/**
 * Which server the suite runs against. `dev` (the default) is `pnpm dev:app`:
 * what a contributor runs, compiling each route on its first request.
 * `production` is the same playground built with `next build` and served by
 * `next start`, with the same database, secrets and e2e fixtures. It runs the
 * same specs about four times as fast, so CI runs the suite there, and runs the
 * specs below on `dev` by themselves (`E2E_DEV_SPECS_ONLY=1`).
 */
const SERVER = process.env.E2E_SERVER === "production" ? "production" : "dev";

/**
 * The specs that need the dev server, each for a reason a production build
 * removes rather than a difference to paper over:
 *
 * - `setup-*`: first-run setup's origin rules for loopback names hold in
 *   development only, and `next dev` is what serves those names a page.
 * - `component-map-dev`: a development server refusing a stale component map.
 * - The Schema Builder specs (`schema-builder*`, so a new one joins them): a
 *   production build turns the builder off unless the app opts in, and
 *   refuses its writes with `BUILDER_DISABLED`. The production refusal itself
 *   is `tests/production/builder-guard.spec.ts`, which runs there.
 * - `widget-preview`: the widget check's page draws from a read only a
 *   development server serves; a production build answers that read, and the
 *   admin's old preview address, as not found
 *   (`tests/production/widget-preview.spec.ts`).
 * - `removed-from-code-singles-list`: the Singles list it reads is the Schema
 *   Builder's, which a production build turns off.
 * - `builder-field-gates`, `builder-runtime-collection`,
 *   `builder-opens-first-runtime`, `builder-nested-field`,
 *   `builder-repeater-row`, `release-add-documents`, `template-addresses`,
 *   `builder-design-card-address`, `builder-entry-content-rich-text`,
 *   `builders-panel`, `entry-form-widths`, `missing-fields-page`: each makes
 *   its collection through the Schema Builder's own calls.
 * - `user-fields`: the user fields page lives under Builders, with the Schema
 *   Builder, and saves through its calls.
 * - `builder-access`: it reads the page a reader is shown at a builder address
 *   they may not open, which needs the builder on; a production build turns it
 *   off and sends every reader to the dashboard first.
 * - `builder-fonts` and `builder-fonts-network`: their stand-in font
 *   catalogue is plain http on localhost, which only a development server may
 *   reach; a production server rightly refuses it.
 * - `admin-frame-renders`: it counts renders from React's own timings
 *   (`actualStartTime`), which a development build keeps and a production
 *   build drops, so there every count reads zero.
 * - `admin-hydration`: React reports invalid nesting in a development build
 *   only. The spec also watches the document itself, which holds anywhere.
 * - `builder-publish-requests`: it counts the engine's whole-document survey
 *   by the function's name, which a production build minifies away.
 * - `schema-changes`: the page lives under Builders, and the spec makes the
 *   changes it reads through the Schema Builder's own calls.
 */
const DEV_SPECS = [
  "**/setup-*.spec.ts",
  "**/component-map-dev.spec.ts",
  "**/widget-preview.spec.ts",
  "**/schema-builder*.spec.ts",
  "**/schema-leaving-translation.spec.ts",
  "**/builder-field-gates.spec.ts",
  "**/builder-runtime-collection.spec.ts",
  "**/builder-opens-first-runtime.spec.ts",
  "**/builder-nested-field.spec.ts",
  "**/builder-repeater-row.spec.ts",
  "**/release-add-documents.spec.ts",
  "**/template-addresses.spec.ts",
  "**/builder-design-card-address.spec.ts",
  "**/builder-entry-content-rich-text.spec.ts",
  "**/builders-panel.spec.ts",
  "**/entry-form-widths.spec.ts",
  "**/missing-fields-page.spec.ts",
  "**/user-fields.spec.ts",
  "**/builder-access.spec.ts",
  "**/builder-canvas-embed.spec.ts",
  "**/removed-from-code-singles-list.spec.ts",
  "**/builder-fonts.spec.ts",
  "**/builder-fonts-network.spec.ts",
  "**/admin-frame-renders.spec.ts",
  "**/admin-hydration.spec.ts",
  "**/builder-publish-requests.spec.ts",
  "**/schema-changes.spec.ts",
];

/** Only the dev specs, for the run beside a production one. */
const DEV_SPECS_ONLY =
  SERVER === "dev" && process.env.E2E_DEV_SPECS_ONLY === "1";

/**
 * The dev specs in three runs, one after another, each on a `next dev` of its
 * own (`E2E_DEV_SPECS_PART`), so that no one server serves them all.
 *
 * A development server keeps memory a production server frees: the
 * development build of React's server renderer records every async operation
 * the server performs, and those records stay held. Measured on this suite's
 * server, a Schema Builder save (a collection made, its fields applied, the
 * collection deleted) kept about 11 MB of heap, and one server running every
 * dev spec ended holding 5.5 GB after a full collection. On a 16 GB CI runner
 * that one server reached 80% of its 8 GB heap, where `next dev` restarts
 * itself and the specs running at that moment fail, or the runner ran out of
 * memory when a spec started a second `next dev` beside it.
 *
 * - `own-server`: the specs that start a `next dev` of their own beside the
 *   suite's, on a suite server that has served nothing before them.
 * - `schema-builder`: the Schema Builder's specs from `g` on by name, its
 *   whole-builder spec and the other schema-change specs, which together
 *   keep nearly half of that memory.
 * - `rest`: every dev spec the two above leave, the Schema Builder's specs
 *   before `g` included. It is read as what they leave rather than listed, so
 *   a new dev spec runs here unless its name puts it in one of them, and no
 *   dev spec is in no part.
 *
 * Measured the same way, split like this, the three servers held at most
 * 4.1, 3.7 and 2.6 GB, and the specs that start a second `next dev` met a
 * suite server holding 2.6 GB rather than 5.4.
 *
 * Unset, a run of the dev specs takes all of them on one server, as a
 * contributor runs them.
 */
const DEV_SPECS_OWN_SERVER = [
  "**/component-map-dev.spec.ts",
  "**/setup-*.spec.ts",
];
const DEV_SPECS_SCHEMA_BUILDER = [
  "**/schema-builder-[g-z]*.spec.ts",
  "**/schema-builder.spec.ts",
  "**/schema-changes.spec.ts",
  "**/schema-leaving-translation.spec.ts",
];

type DevSpecsPart = "all" | "own-server" | "schema-builder" | "rest";

const DEV_SPECS_PART = devSpecsPart(process.env.E2E_DEV_SPECS_PART);

function devSpecsPart(value: string | undefined): DevSpecsPart {
  if (value === undefined || value === "") return "all";
  if (
    value !== "own-server" &&
    value !== "schema-builder" &&
    value !== "rest"
  ) {
    // A misspelt part would otherwise run every dev spec in each step that
    // set it, three times over, and report as if the split held.
    throw new Error(
      `E2E_DEV_SPECS_PART is "${value}"; expected "own-server", "schema-builder" or "rest"`
    );
  }
  // A part is of the dev specs' run: anywhere else it would select nothing
  // it names.
  if (!DEV_SPECS_ONLY) {
    throw new Error(
      `E2E_DEV_SPECS_PART is "${value}", but only a run of the dev specs (E2E_DEV_SPECS_ONLY=1, on the dev server) has parts`
    );
  }
  return value;
}

/** The files the dev specs' run takes, by its part. */
const DEV_SPECS_MATCH: string[] = {
  all: DEV_SPECS,
  "own-server": DEV_SPECS_OWN_SERVER,
  "schema-builder": DEV_SPECS_SCHEMA_BUILDER,
  rest: DEV_SPECS,
}[DEV_SPECS_PART];

/** What the `rest` part leaves to the other two. */
const DEV_SPECS_LEFT_TO_OTHER_PARTS =
  DEV_SPECS_PART === "rest"
    ? [...DEV_SPECS_OWN_SERVER, ...DEV_SPECS_SCHEMA_BUILDER]
    : [];

/**
 * The specs of a site that draws its header and footer in code
 * (`siteHeaderFooter: "code"`). One server answers a whole run, so they run
 * by themselves, against a playground started in that mode
 * (`E2E_HEADER_FOOTER_IN_CODE_ONLY=1`), and every other run leaves them out.
 */
const HEADER_FOOTER_IN_CODE_SPECS = ["**/*-header-footer-in-code.spec.ts"];

/** Only the specs of a site that draws its header and footer in code. */
const HEADER_FOOTER_IN_CODE_ONLY =
  process.env.E2E_HEADER_FOOTER_IN_CODE_ONLY === "1";

/**
 * The specs of a site whose languages are kept in Settings rather than
 * declared in its configuration, which locks them. One server answers a whole
 * run, so they run by themselves, against a playground started with no
 * languages declared (`E2E_LANGUAGES_UNLOCKED_ONLY=1`), and every other run
 * leaves them out.
 */
const LANGUAGES_UNLOCKED_SPECS = ["**/*-languages-unlocked.spec.ts"];

/** Only the specs of a site whose languages are kept in Settings. */
const LANGUAGES_UNLOCKED_ONLY = process.env.E2E_LANGUAGES_UNLOCKED_ONLY === "1";

/**
 * The specs of a site holding a collection whose every blocks field is folded
 * into a named group inside a repeater, which no usage count can reach: on
 * such a site every count is a floor, and a shared style can never be
 * removed. One server answers a whole run, so they run by themselves, against
 * a playground started with that collection (`E2E_FOLDED_BLOCKS_ONLY=1`), and
 * every other run leaves them out, its counts whole.
 */
const FOLDED_BLOCKS_SPECS = ["**/*-folded-blocks.spec.ts"];

/** Only the specs of a site holding the folded collection. */
const FOLDED_BLOCKS_ONLY = process.env.E2E_FOLDED_BLOCKS_ONLY === "1";

/**
 * The specs of a site where AI is turned off (`E2E_AI_SITE=turned-off`), and
 * of one with no AI package installed (`E2E_AI_SITE=no-package`). Each is a
 * site of its own, so each runs by itself, and every other run leaves both
 * out, its site having the package and AI on.
 */
const AI_SITE_SPECS = {
  "turned-off": ["**/*-ai-turned-off.spec.ts"],
  "no-package": ["**/*-without-ai-package.spec.ts"],
};

/** What each such site's server is started with. */
const AI_SITE_ENV = {
  "turned-off": { NEXTLY_AI: "off" },
  "no-package": { NEXTLY_E2E_NO_AI_PACKAGE: "1" },
};

/** The one of them this run is for, if any. */
const AI_SITE = aiSiteOf(process.env.E2E_AI_SITE);

function aiSiteOf(value: string | undefined) {
  if (value === undefined || value === "") return undefined;
  if (value === "turned-off" || value === "no-package") return value;
  // A misspelt value would otherwise run the whole suite and report as if
  // the site it named had been tested.
  throw new Error(
    `E2E_AI_SITE is "${value}"; expected "turned-off" or "no-package"`
  );
}

/**
 * The spec of the site default's first fill: the first header or footer an
 * author publishes takes the starter's place in the default, once per site.
 * Every other run spends that fill as it starts (`global-setup`), so no
 * spec's seeded header changes the default another reads; this one runs by
 * itself (`E2E_FIRST_FILL_ONLY=1`), on a site where the fill is still to come.
 */
const FIRST_FILL_SPECS = ["**/builder-first-header-fills-default.spec.ts"];

/** Only the spec of the site default's first fill. */
const FIRST_FILL_ONLY = process.env.E2E_FIRST_FILL_ONLY === "1";

/**
 * The page builder's specs (`builder-*`, so a new one joins them). They are
 * about two fifths of the suite's tests and most of its time, since each one
 * opens the editor, so CI runs them apart from the rest, and shards each
 * half by itself (`--shard`). Playwright cuts a run into shards as
 * consecutive runs of files by test count, and these files sit together in
 * the suite's order, so sharding the whole suite at once would give one
 * shard most of the editor's tests and take twice as long as another.
 */
const PAGE_BUILDER_SPECS = ["**/builder-*.spec.ts"];

/**
 * `E2E_PAGE_BUILDER_SPECS`: `only` runs the page builder's specs and nothing
 * else, `without` runs everything else; unset, a run takes both. A
 * production run of each covers the suite once between them.
 */
const PAGE_BUILDER_SELECTION = pageBuilderSelection(
  process.env.E2E_PAGE_BUILDER_SPECS
);

function pageBuilderSelection(value: string | undefined) {
  if (value === undefined || value === "") return "both";
  if (value === "only" || value === "without") return value;
  // A misspelt value would otherwise run the whole suite in each leg that
  // set it, twice the work, and report as if the split held.
  throw new Error(
    `E2E_PAGE_BUILDER_SPECS is "${value}"; expected "only" or "without"`
  );
}

// `only` sets `testMatch`, which a mode run beside it sets too, and only one
// of the two can apply: say so rather than run the wrong specs.
if (
  PAGE_BUILDER_SELECTION === "only" &&
  (DEV_SPECS_ONLY ||
    HEADER_FOOTER_IN_CODE_ONLY ||
    LANGUAGES_UNLOCKED_ONLY ||
    FOLDED_BLOCKS_ONLY ||
    AI_SITE !== undefined ||
    FIRST_FILL_ONLY)
) {
  throw new Error(
    "E2E_PAGE_BUILDER_SPECS=only cannot be combined with a run of one mode's specs"
  );
}

/**
 * Where a run writes its results and report. The dev specs' run has its own,
 * since Playwright empties its results folder as it starts, and a shared one
 * would lose the production run's traces and screenshots beside it. A run on
 * PostgreSQL or MySQL has its own as well, named by its dialect.
 */
const RUN_OUTPUT = DEV_SPECS_ONLY
  ? // Each part of the dev specs its own, as each runs beside the others.
    DEV_SPECS_PART === "all"
    ? "dev-specs"
    : `dev-specs-${DEV_SPECS_PART}`
  : HEADER_FOOTER_IN_CODE_ONLY
    ? "header-footer-in-code"
    : LANGUAGES_UNLOCKED_ONLY
      ? "languages-unlocked"
      : FOLDED_BLOCKS_ONLY
        ? "folded-blocks"
        : AI_SITE !== undefined
          ? `ai-${AI_SITE}`
          : FIRST_FILL_ONLY
            ? "first-fill"
            : EVERY_DIALECT_ONLY
              ? E2E_DATABASE.dialect
              : "suite";

/**
 * The commands that start each server, after the database is emptied.
 *
 * The dev server applies the schema to the empty database on boot. A
 * production server does not, so the seed and the plugin install run first, as
 * the production suite's config does. `E2E_PRODUCTION_PREBUILT=1` skips the
 * build, for a caller that built once and runs the suite several times on it.
 *
 * `next start` closes a connection idle for five seconds, Node's default, and
 * a spec's request context keeps its connections open to reuse them: a request
 * sent on one the server was closing at that moment read ECONNRESET, as a spec
 * that waits five seconds for a scheduled moment does. The server keeps idle
 * connections for longer than any spec waits between requests.
 */
const START = {
  dev: ["pnpm dev:app"],
  production: [
    "pnpm --filter playground exec tsx scripts/seed.ts",
    "pnpm --filter playground exec nextly plugins install --all",
    ...(process.env.E2E_PRODUCTION_PREBUILT === "1"
      ? []
      : ["pnpm --filter playground exec next build"]),
    "pnpm --filter playground exec next start --keepAliveTimeout 120000",
  ],
}[SERVER];

export default defineConfig({
  testDir: "./tests",
  /*
   * `tests/production` belongs to the OTHER config and must not run here.
   *
   * Those specs drive a production build: they sign in through the real form
   * and assert what a visitor is served. This config runs `pnpm dev:app`, where
   * `admin.devAutoLogin` puts the browser on the dashboard already signed in —
   * so the sign-in form never renders and the spec fails waiting for an input
   * that a production build would have shown it.
   *
   * The default `testDir` walks subdirectories, so a spec placed under `tests/`
   * is picked up by this config whether or not it was written for it. Excluding
   * by path is what keeps "which server does this suite need" a property of the
   * directory rather than something each spec has to survive.
   */
  testIgnore: [
    "**/production/**",
    ...(SERVER === "production" ? DEV_SPECS : []),
    ...(HEADER_FOOTER_IN_CODE_ONLY ? [] : HEADER_FOOTER_IN_CODE_SPECS),
    ...(LANGUAGES_UNLOCKED_ONLY ? [] : LANGUAGES_UNLOCKED_SPECS),
    ...(FOLDED_BLOCKS_ONLY ? [] : FOLDED_BLOCKS_SPECS),
    ...(AI_SITE === undefined ? Object.values(AI_SITE_SPECS).flat() : []),
    ...(FIRST_FILL_ONLY ? [] : FIRST_FILL_SPECS),
    ...(PAGE_BUILDER_SELECTION === "without" ? PAGE_BUILDER_SPECS : []),
    ...DEV_SPECS_LEFT_TO_OTHER_PARTS,
  ],
  ...(PAGE_BUILDER_SELECTION === "only"
    ? { testMatch: PAGE_BUILDER_SPECS }
    : {}),
  ...(DEV_SPECS_ONLY ? { testMatch: DEV_SPECS_MATCH } : {}),
  ...(HEADER_FOOTER_IN_CODE_ONLY
    ? { testMatch: HEADER_FOOTER_IN_CODE_SPECS }
    : {}),
  ...(LANGUAGES_UNLOCKED_ONLY ? { testMatch: LANGUAGES_UNLOCKED_SPECS } : {}),
  ...(FOLDED_BLOCKS_ONLY ? { testMatch: FOLDED_BLOCKS_SPECS } : {}),
  ...(AI_SITE === undefined ? {} : { testMatch: AI_SITE_SPECS[AI_SITE] }),
  ...(FIRST_FILL_ONLY ? { testMatch: FIRST_FILL_SPECS } : {}),
  ...(EVERY_DIALECT_ONLY ? { grep: new RegExp(EVERY_DIALECT) } : {}),
  outputDir: `./.playwright/results/${RUN_OUTPUT}`,

  // A failing assertion in a shared admin is usually a real failure, so the
  // suite is not retried into passing locally. CI retries once, for the
  // genuinely slow-machine flakes, and records a trace when it does.
  retries: process.env.CI ? 1 : 0,
  // A run whose server broke fails every remaining test the same way, each one
  // waiting out its timeout twice: past this many failures the rest of the
  // report adds nothing but minutes on a runner. A green run still needs every
  // test, so this only shortens a run that has already failed.
  maxFailures: process.env.CI ? 25 : 0,
  // Two workers on a production server and one on `dev`. Measured on the CI
  // runner: a second worker made each test about a quarter slower on a
  // production server and finished the run a third sooner, while on `dev`,
  // where compiling routes already takes the runner's CPU, each test took
  // about twice as long for little gain. Every worker shares the one server and
  // the one database, so a spec that writes shared state, or reads it as a
  // whole, takes that state's named lock (`tests/support/locks.ts`), and files
  // holding the same lock never overlap. Each file signs in as an account of
  // its own (`tests/support/test`). `fullyParallel: false` keeps each file's
  // tests in order on one worker.
  workers: SERVER === "production" ? 2 : 1,
  // A retry runs ALONE, after everything else, rather than beside another
  // file. A test that fails only next to another one then passes on its
  // retry and is reported flaky, which names the coupling, instead of failing
  // twice for a reason that is not its own.
  retryStrategy: "isolated",
  forbidOnly: !!process.env.CI,
  fullyParallel: false,

  // `flaky-reporter` records which tests passed only on a RETRY. It emits no
  // annotation: the `github` reporter beside it already reports a flaky test,
  // and two annotations for one event at different severities read worse than
  // one. This adds the job-summary section and the count, so the SET is
  // answerable across runs — the retry is Playwright's own, so `run_attempt`
  // stays 1 and nothing at the workflow level distinguishes it.
  reporter: process.env.CI
    ? [
        // Each test's verdict and time as it ends, in the job's log: a job its
        // timeout stops uploads no report, and this log is then the only record
        // of which test it was in and how long each before it took.
        ["list"],
        ["github"],
        ["./flaky-reporter.ts"],
        [
          "html",
          { outputFolder: `./.playwright/report/${RUN_OUTPUT}`, open: "never" },
        ],
      ]
    : [
        ["list"],
        [
          "html",
          { outputFolder: `./.playwright/report/${RUN_OUTPUT}`, open: "never" },
        ],
      ],

  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off",
  },

  projects: [
    {
      name: "chromium",
      // Each file's session comes from `tests/support/test`, which signs in
      // an account of its own for it.
      use: devices["Desktop Chrome"],
    },
  ],

  webServer: {
    // The reset runs here rather than in globalSetup because globalSetup runs
    // *after* the server is up, by which point the file it would delete is
    // open. The dev server, not a production build: it is what a contributor
    // runs, and it applies the schema to the empty database on boot, which is
    // how the throwaway file becomes usable without a separate push step.
    command: ["node e2e/scripts/reset-e2e-db.mjs", ...START].join(" && "),
    cwd: NEXTLY_ROOT,
    url: `${BASE_URL}/api/health`,
    // Generous: a cold Next.js dev boot compiles the admin on first request,
    // and CI machines are slower than the laptop this was written on. A
    // production server that builds first needs the build's time as well.
    timeout:
      SERVER === "production" && process.env.E2E_PRODUCTION_PREBUILT !== "1"
        ? 15 * 60 * 1000
        : 240 * 1000,
    // Never reuse: a server already on this port is running against a
    // database this suite has not emptied, and the whole safety story is that
    // it has.
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      // Usage data from the suite's server is recorded and refused, never
      // sent (`USAGE_STRAYS`).
      NEXTLY_TEST_USAGE_STRAYS: USAGE_STRAYS.file,
      NODE_OPTIONS: USAGE_STRAYS.nodeOptions,
      // A known signing secret, so share-preview-links.spec.ts can sign a link
      // as an earlier version minted it. It wins over the playground's `.env`.
      NEXTLY_SECRET: E2E_NEXTLY_SECRET,
      DB_DIALECT: E2E_DATABASE.dialect,
      DATABASE_URL: E2E_DATABASE.url,
      // Its own build directory. A separate port is not enough on its own:
      // two `next dev` processes on one app fight over `.next`, and the
      // second dies before it serves anything. With this, the suite runs
      // while a contributor's dev server keeps going on 3000.
      NEXT_DIST_DIR: SERVER === "production" ? ".next-e2e-start" : ".next-e2e",
      // A production server's environment, said outright. Its seed runs
      // outside production mode and `next start` inside it, so with nothing
      // set the seed stamps the database `local` and the server, starting
      // `production` on it, is held: it would send no email and show the held
      // banner on every page. The dev server's `next dev` agrees with the
      // seed's stamp already.
      ...(SERVER === "production" ? { NEXTLY_ENV: "production" } : {}),
      // Turns on the playground's brand colors, which admin-branding.spec.ts
      // asserts against. They are off by default so a contributor's admin
      // keeps the monochrome identity a default install has.
      NEXTLY_E2E_BRANDING: "1",
      // A site that draws its header and footer in code, for the run of its
      // own specs only (`E2E_HEADER_FOOTER_IN_CODE_ONLY`).
      ...(HEADER_FOOTER_IN_CODE_ONLY
        ? { NEXTLY_E2E_SITE_HEADER_FOOTER: "code" }
        : {}),
      // A site that declares no languages, so Settings keeps them, for the run
      // of its own specs only (`E2E_LANGUAGES_UNLOCKED_ONLY`).
      ...(LANGUAGES_UNLOCKED_ONLY ? { NEXTLY_E2E_LANGUAGES: "settings" } : {}),
      // A site holding the collection whose blocks fields are all folded
      // away, for the run of its own specs only (`E2E_FOLDED_BLOCKS_ONLY`).
      ...(FOLDED_BLOCKS_ONLY ? { NEXTLY_E2E_FOLDED_BLOCKS: "1" } : {}),
      // A site with AI turned off, or with no AI package, for the runs of
      // their own specs only (`E2E_AI_SITE`).
      ...(AI_SITE === undefined ? {} : AI_SITE_ENV[AI_SITE]),
      // Turns off Next.js's development indicator, whose button a development
      // server injects into the canvas's frame too: a tab stop inside the
      // canvas that a production build never draws, which the keyboard specs
      // walking in and out of the frame would otherwise meet.
      NEXTLY_E2E_DEV_INDICATORS: "0",
      // Registers the playground's test fixtures: the style fixture
      // (plugin-admin-styling.spec.ts, plugin-page-routing.spec.ts), the
      // block fixture's "Test fixture: …" blocks (plugin-blocks.spec.ts,
      // plugin-block-frame-environment.spec.ts), the widget-kit fixture's
      // dashboard widgets (the dashboard and widget-kit specs) and the
      // contributions fixture (plugin-contributions.spec.ts and the specs that
      // read its pieces). Off by default so no test double appears in a
      // contributor's plugins list, Add panel or dashboard.
      NEXTLY_E2E_STYLE_FIXTURE: "1",
      // Leaves the query devtools out of the dev server's admin: their floating icon sits over
      // the bottom-right corner, where a toast's Undo is drawn, and takes the click a phone-width
      // spec makes there. A production build never draws them.
      NEXT_PUBLIC_NEXTLY_QUERY_DEVTOOLS: "off",
      // The first-party plugins the playground registers only when named
      // (`apps/playground/nextly.config.ts`): the SEO plugin, as it ships, for
      // dashboard-seo-issues.spec.ts, seo-tab.spec.ts, seo-overview.spec.ts,
      // seo-problems.spec.ts and seo-redirects.spec.ts.
      // It extends a collection of its own there,
      // so no other spec meets its fields.
      NEXTLY_PLAYGROUND_PLUGINS: "seo",
      // Registers the slow-card fixture, which dashboard-slow-card.spec.ts
      // delays. Its card answers at once until that spec asks otherwise, so the
      // other dashboard specs see an ordinary card.
      NEXTLY_E2E_SLOW_WIDGET: "1",
      // Registers the widget check's page, where widget-preview.spec.ts draws
      // every widget from its preview cases and checks each state's
      // accessibility. A test page, so off in a contributor's dev server and
      // in the admin every site ships.
      NEXTLY_E2E_WIDGET_CHECK: "1",
      // The builder-shell harness route, gated the same way and for the same
      // reason: a dev-only route under `src/app/` is otherwise reachable in
      // `pnpm dev:app` and indistinguishable from product.
      NEXTLY_E2E_SHELL_HARNESS: "1",
      // The canvas harness route. Separate from the shell's because the two
      // harnesses are deliberately different: the shell's slots are inert
      // markers, and this one mounts the real canvas so a pointer can drive it.
      NEXTLY_E2E_CANVAS_HARNESS: "1",
      // The render-retry harness route, gated the same way: its render fails on
      // an id's first load, for the test of an error boundary's retry().
      NEXTLY_E2E_RETRY_HARNESS: "1",
      // The site page that links to the admin, gated the same way: it stands
      // in for a site's own header link, for the test of what a hidden admin
      // leaves behind.
      NEXTLY_E2E_SITE_HARNESS: "1",
      // The running app never rewrites generated files. The fixtures above add
      // components the committed component map was not generated with, and
      // `next dev` would otherwise write the map again, leaving the checkout
      // changed after every run.
      NEXTLY_GENERATED_FILES_WRITE: "0",
      // `next start` refuses to boot without the app's own address, which the
      // dev server never needed.
      NEXT_PUBLIC_APP_URL: BASE_URL,
      // Points the page builder's font catalogue at the stand-in global setup
      // starts, so adding a font never reaches the real catalogue.
      NEXTLY_E2E_FONT_CATALOGUE: FONT_CATALOGUE_ORIGIN,
      // Ten times the product's REST limits (`apps/playground/src/e2e-rate-limit.ts`). The
      // workers share one address and seed pages, styles and fonts between steps far faster
      // than a person writes, and at the defaults a refused seed fails a spec far from its
      // cause. The limiter still runs; admin-request-budget.spec.ts holds pages to the defaults.
      NEXTLY_E2E_RATE_LIMIT: "1",
    },
  },

  globalSetup: "./global-setup.ts",
});
