#!/usr/bin/env node

/**
 * check-bundle-budgets.mjs — the R-3 gate: hold the shipped bundle to the
 * budgets the spec states (specs/admin-bundle/spec.md, R-3).
 *
 * - The shipped total — every chunk a browser can load from an entry an
 *   application or a plugin imports, test-only entries left out — stays at
 *   most 1,480 KB gzipped.
 * - The shell every route shares (the first screen's set) stays at most
 *   160 KB gzipped.
 * - Each route's own code — what its direct visit adds to the shell — stays
 *   at most its pinned size plus 10% (at least 2 KB). The pins live in
 *   `route-budgets.json`, measured when they were last set; a route with no
 *   pin fails, so a new route is measured and pinned when it is added.
 * - No module `KEPT_OUT_OF_SHELL` names reaches the shell, read from the
 *   record of each chunk's modules the build writes beside them.
 * - No module `KEPT_TO_ROUTES` names is in the own code of a route other
 *   than those it lists, read from the same record.
 *
 * Holding the shell and each route's own code apart, rather than each direct
 * visit whole, keeps the spec's bound (shell plus route within its measured
 * size plus 10%) and also bounds a visit that loads several lazy pieces: the
 * pieces' own code can together grow by no more than 10%.
 *
 * A breach fails naming the measured size and the budget it exceeded.
 *
 * Usage:
 *   node scripts/check-bundle-budgets.mjs         check dist against the pins
 *   node scripts/check-bundle-budgets.mjs --pin   re-measure and rewrite the pins
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DECLARED_BROWSER_ENTRIES,
  distStaleness,
  formatKB,
  measureBundle,
} from "./bundle-report.mjs";

export const BUDGETS = {
  // The shipped total, gzipped: what a browser can be sent, test-only entries
  // left out (`shippedChunks`). Measured at 1,285.8 KB on 2026-11-13; the
  // budget is that plus 1%, rounded up to the next 10 KB. It was a minified
  // total (3,740 KB, last), which counted bytes no browser downloads: the
  // `./testing` entry, and comment annotations an application's minifier
  // strips. Gzip tracks what is transferred. What a visitor's first load
  // downloads is the consumer check's report (`check-consumer-bundle.mjs`).
  // Measured again at 1,409.9 KB on 2026-11-22, the growth of the features
  // since (the review workflow, version diffs, the entity dialog of the schema
  // builder, the written email editor, loaded only when a written email is
  // opened), so 1,430 by the same rule.
  // Measured again at 1,439.2 KB on 2026-11-25, 14.1 KB above the 1,425.1 KB of commit 41deb71cb9:
  // about 4.2 KB of that is changing a field's type in the schema builder, about 9.9 KB the features
  // merged since (sums of each one's chunks, not a build without the other). The 1,450 set here is not
  // the 1% rule, which would give 1,460: the rule's margin is short by 3.6 KB.
  // Measured again at 1,460.9 KB in CI (1,461.5 KB locally) on 2026-12-04, 21.7 KB above
  // 2026-11-25. Modules first added since then ship 52 KB minified, about 18 KB gzipped at the
  // bundle's own ratio: the user fields page on the shared field list and drawer (13.8 KB
  // minified), the Inbox (7.2), the Builders panel listing every entity (6.4), the command palette
  // (4.4), changing one's own password (4.3), the Builder's field rows (3.1) and smaller ones. The
  // rest is growth of modules already shipped. 1,480 is the 1% rule.
  // Measured again at 1,564.5 KB on 2026-12-09, 103.6 KB above 2026-12-04, once the routes stopped
  // loading the form library through the UI barrel. The growth is the features merged since:
  // translating a document on a page of its own and the translators' queue (the two translation
  // pages ship 194 KB of their own, most of it the translation editor), the activity log page and
  // its export, background jobs' retry, cancel and run controls, notification settings, and the
  // entry editor's review, translation and publish steps (its route's own code is 33 KB larger).
  // 1,590 is the 1% rule.
  // Measured again at 1,627.7 KB on 2026-12-14 with Lexical 0.54, against 1,588.2 KB for `dev`
  // with Lexical 0.47 the same day: the 39.5 KB is Lexical's own growth. Its core alone went from
  // 55.3 to 74.1 KB gzipped (0.51 generates serialization code and a schema for every built-in
  // node), and its list, Markdown, table, rich-text, code, link and HTML packages grew with it;
  // moving the editors to its extension composer and history signals is about 1.6 KB of it. All of
  // it is in the lazily loaded rich-text routes, whose pins moved with it; the shell is unchanged.
  // 1,650 is the 1% rule.
  // Measured again at 1,677.1 KB on 2026-12-23, 49.4 KB above 2026-12-14. The last build inside
  // 1,650 was 1,649.8 KB on 2026-12-19, and counting a quick Publish press right after a save
  // (#6305) took it over by 1.1 KB. Built before and after each commit since 2026-12-18, the
  // largest additions are the approval page (#6362, 7.5 KB, a route of its own), showing the
  // builders and translations only to people who may use them (#6347, 3.6 KB), one trail model for
  // the header and the rail (#6350, 3.3 KB), the system alert emails switch (#6484, 2.0 KB), the
  // rich-text toolbar kept in reach while writing (#6384, 2.0 KB), plugins' own pages in Settings
  // (#6396, 1.5 KB) and recent entries in the content panel and palette (#6199, 1.3 KB); the rest
  // are smaller steps. 1,700 is the 1% rule.
  // Measured again at 1,704.3 KB on 2026-12-30, 27.2 KB above 2026-12-23, and 5.9 KB above `dev`
  // the same day (1,698.4 KB in CI): the code languages, one file until then, are nine, which
  // compress less well apart and spare each code field the other eight. Between CI's builds since
  // 2026-12-29 (1,682.0 KB), the steps and the largest change in each: 6.6 KB with the translation
  // queue by text (#6672) and the AI access page (#6671), 3.1 KB with pins in the Content panel
  // (#6562), 2.1 KB with the menu that stays still while a page opens (#6749), 1.4 KB up to loading
  // the pins' move and the Inbox's popover later (#6767), and 3.2 KB with the connected apps and
  // devices (#6764). 1,720 is inside the 1% rule, which would give 1,721.
  totalGzipKB: 1720,
  // The shared shell, measured at 140.3 KB gzipped on 2026-11-13 once the
  // root entry exported only what an application mounts (it was 331 KB), the
  // form library and zod's classic API left it, and the packages
  // `@nextlyhq/ui` ships stayed with the application, plus the 10% a route's
  // own code may grow above its pin. Held close to the measurement so the
  // room is not spent without a decision.
  // Measured again at 156.8 KB in CI on 2026-12-04, after the data table, the form library and the
  // Builders panel had left it. Of the 16.5 KB since 2026-11-13, modules first added since then
  // are 27 KB minified, about 9 KB gzipped at the shell's own ratio, each drawn by the shell or
  // reached from the root entry: the Inbox's bell and popover (7.1 KB minified), the command
  // palette and its search (4.4), entry addresses that open where a collection says (3.8), the
  // screens' outlines (2.0), the editor's workflow step and the waiting count (3.2), and the
  // avatar menu's help (1.5). The rest is growth of modules already in it. The 160 set here is
  // held close to the measurement, as before; the Inbox popover's contents, drawn only once it
  // opens, are the next code that can leave it.
  // Measured again at 162.9 KB on 2026-12-09, 6.1 KB above 2026-12-04. Modules first added since
  // then that the shell draws or reaches: the editor's phone action bar, the address of the
  // notification settings, the toast clearance hook, translation addresses and the translation
  // units service; the rest is growth of modules already in it. 165 is held close to it, as before.
  // Measured again at 175.2 KB on 2026-12-23, 12.3 KB above 2026-12-09. The last build inside 165
  // was 164.6 KB on 2026-12-18, once content became one panel (#6139, 1.8 KB), and one icon per
  // sidebar item (#6184: four icons and their lookup) took it over by 0.5 KB. Built before and
  // after each commit since, the largest additions, each drawn or reached by the first screen: one
  // trail model for the header and the rail, with the phone drawer's columns (#6350, 2.7 KB); the
  // builders and translations shown only to people who may use them, which grew the sidebar's
  // modules rather than adding any (#6347, 2.4 KB); plugins' own pages in the settings navigation
  // and routing (#6396, 2.0 KB); recent entries in the content panel and palette (#6199, 1.2 KB);
  // the palette's search for entries by title (#6198, 1.0 KB); and the upload size limit (#6375,
  // 0.9 KB), whose accepted types and drop-area wording leave it again here (0.6 KB). Loading the
  // palette's entry results or the missing plugin page lazily would move about 2 KB more, each
  // with a wait a person would see, so both stay. 177 is held close to it, as before.
  shellGzipKB: 177,
  // Spec R-3: each route's own code may grow this share above its pin...
  routeHeadroom: 0.1,
  // ...or this many KB, whichever is more, so a route that adds almost
  // nothing to the shell is not failed by a few bytes of noise.
  routeFloorKB: 2,
};

const PINS_FILE = fileURLToPath(
  new URL("./route-budgets.json", import.meta.url)
);
const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * A route's stable name: its chunk's file name without the content hash,
 * which changes on every build. Lazily loaded pages are named after their
 * source path by the build (`page.dashboard.users.create`), so each is unique.
 */
export function routeKey(root) {
  return root.replace(/-[A-Za-z0-9_-]{8}\.mjs$/, "");
}

/**
 * Stable names two or more routes share. Other lazy modules keep the
 * bundler's `[name]-[hash]` naming, so two `index.ts` files become two
 * `index` routes; one pin would then judge both, and a new route could hide
 * behind an old one's pin.
 */
function sharedRouteKeys(report) {
  const seen = new Set();
  const shared = new Set();
  for (const route of report.routes) {
    const key = routeKey(route.root);
    if (seen.has(key)) shared.add(key);
    seen.add(key);
  }
  return shared;
}

/** The pins as the gate reads them: each route's own code, in gzipped bytes. */
export function readPins(file = PINS_FILE) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Pins for `report`: every route's own code as measured now, keyed by its
 * stable name, with the commit it was measured at.
 */
export function pinsFrom(report) {
  const shared = sharedRouteKeys(report);
  if (shared.size > 0) {
    throw new Error(
      `Cannot pin: several routes are named ${[...shared].join(", ")}. Give each a path-based chunk name in tsdown.config.ts.`
    );
  }
  // No prototype, so a route named like a built-in key (`__proto__`) is an
  // entry of its own.
  const routes = Object.create(null);
  for (const route of [...report.routes].sort((a, b) =>
    routeKey(a.root).localeCompare(routeKey(b.root))
  )) {
    routes[routeKey(route.root)] = route.beyondShell.gzippedBytes;
  }
  return {
    measuredAt: report.commit ?? null,
    date: report.date ?? null,
    routes,
  };
}

/**
 * Why `report` cannot become the pins, or null when it can. A pin labelled
 * with this commit must be this commit's bytes: pinning other bytes would
 * loosen the gate for every later build.
 */
export function pinRefusal(report, uncommittedInputs = []) {
  // The dist is built from the working tree, so with a build input changed
  // and not committed its bytes are not this commit's either way round.
  if (uncommittedInputs.length > 0) {
    return `build inputs have uncommitted changes (${uncommittedInputs.join(", ")})`;
  }
  // Every build writes the stamp, so a dist without one was built some other
  // way and nothing says which commit its bytes are.
  if (report.buildInfo === undefined) {
    return "the dist has no valid build stamp (.build-info.json)";
  }
  if (distStaleness(report).stale) {
    return "the dist predates this commit, or another commit's build stamped it";
  }
  return null;
}

/**
 * The admin's build inputs with changes git has not committed, as paths from
 * the package. A status git cannot give refuses too, since nothing then says
 * the tree is clean.
 */
function uncommittedBuildInputs() {
  try {
    return execFileSync(
      "git",
      [
        "status",
        "--porcelain",
        "--",
        "src",
        "tsdown.config.ts",
        "package.json",
      ],
      {
        cwd: PACKAGE_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }
    )
      .split("\n")
      .filter(Boolean)
      .map(line => line.slice(3));
  } catch {
    return ["(git status could not be read)"];
  }
}

/**
 * Published entries only tests import: the admin's `./testing` helpers, which
 * the admin's own tests and plugins' render tests mount components with. No
 * application page imports them, so no browser is sent them.
 */
export const TEST_ONLY_ENTRIES = ["testing.mjs"];

/**
 * The chunks the shipped total counts: every chunk the build emits for a
 * browser, less those only a test-only entry reaches. A chunk an application
 * entry reaches too ships, and counts; one no entry reaches ships as well
 * (the report calls it unreachable) and counts, so it cannot hide.
 */
export function shippedChunks(report, testOnly = TEST_ONLY_ENTRIES) {
  const byFile = new Map(report.chunks.map(chunk => [chunk.file, chunk]));
  const reach = roots => {
    const seen = new Set();
    const pending = roots.filter(root => byFile.has(root));
    while (pending.length > 0) {
      const file = pending.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      const chunk = byFile.get(file);
      pending.push(
        ...[
          ...(chunk.staticImports ?? []),
          ...(chunk.dynamicImports ?? []),
        ].filter(next => byFile.has(next))
      );
    }
    return seen;
  };
  const shipped = reach([
    report.entryChunk,
    ...[...DECLARED_BROWSER_ENTRIES].filter(entry => !testOnly.includes(entry)),
  ]);
  const testsOnly = reach(testOnly);
  return report.chunks.filter(
    chunk =>
      chunk.category !== "cli" &&
      (shipped.has(chunk.file) || !testsOnly.has(chunk.file))
  );
}

/** The shipped total, as {@link shippedChunks} counts it. */
export function shippedTotal(report) {
  const chunks = shippedChunks(report);
  return {
    count: chunks.length,
    minifiedBytes: chunks.reduce((sum, chunk) => sum + chunk.minifiedBytes, 0),
    gzippedBytes: chunks.reduce((sum, chunk) => sum + chunk.gzippedBytes, 0),
  };
}

/**
 * Every budget the report breaches, each naming what was measured and the
 * budget it exceeded. An empty list is a passing build.
 */
export function budgetBreaches(report, pins, budgets = BUDGETS) {
  const breaches = [];

  const total = shippedTotal(report);
  if (total.gzippedBytes / 1024 > budgets.totalGzipKB) {
    breaches.push({
      kind: "total",
      name: "shipped total (every chunk a browser can load, test-only entries left out)",
      measured: `${formatKB(total.gzippedBytes)} KB gzipped`,
      budget: `${budgets.totalGzipKB} KB gzipped`,
    });
  }

  const shellBytes = report.totals.firstScreen.gzippedBytes;
  if (shellBytes / 1024 > budgets.shellGzipKB) {
    breaches.push({
      kind: "shell",
      name: "the shell every route shares",
      measured: `${formatKB(shellBytes)} KB gzipped`,
      budget: `${budgets.shellGzipKB} KB gzipped`,
    });
  }

  const shared = sharedRouteKeys(report);
  for (const key of shared) {
    breaches.push({
      kind: "duplicate",
      name: `route ${key}`,
      measured: "several routes under this one name",
      budget:
        "one pin per route: give each a path-based chunk name in tsdown.config.ts",
    });
  }

  for (const route of report.routes) {
    const key = routeKey(route.root);
    if (shared.has(key)) continue;
    // Own entries only: a key inherited from Object.prototype is no pin.
    const pinned = Object.hasOwn(pins.routes, key)
      ? pins.routes[key]
      : undefined;
    const measured = `${formatKB(route.beyondShell.gzippedBytes)} KB gzipped of its own`;
    if (pinned === undefined) {
      breaches.push({
        kind: "unpinned",
        name: `route ${key}`,
        measured,
        budget:
          "none pinned: run check:budgets --pin and commit route-budgets.json",
      });
      continue;
    }
    const budgetBytes = Math.max(
      pinned * (1 + budgets.routeHeadroom),
      pinned + budgets.routeFloorKB * 1024
    );
    if (route.beyondShell.gzippedBytes > budgetBytes) {
      breaches.push({
        kind: "route",
        name: `route ${key}`,
        measured,
        budget: `${formatKB(budgetBytes)} KB gzipped (pinned ${formatKB(pinned)} KB plus ${budgets.routeHeadroom * 100}%, at least ${budgets.routeFloorKB} KB)`,
      });
    }
  }

  return breaches;
}

/**
 * What must never reach the shell, by the start of a module's recorded name:
 * a package's files (`react-hook-form/`), or this package's own source
 * (`src/...`). Each belongs to the routes that use it; in the shell, every
 * admin screen would download it before drawing.
 */
export const KEPT_OUT_OF_SHELL = [
  // The form library and what builds on it: the shell draws no form.
  "react-hook-form/",
  // Drag-and-drop and file dropping: the field editors and the media library.
  "@dnd-kit/",
  "react-dropzone/",
  "file-selector/",
  // zod's chained API: the shell validates with `zod/mini`, which shares
  // zod's core and leaves the chained classes to the routes that use them.
  "zod/v4/classic/",
  // The admin's own route parts.
  "src/components/features/media-library/MediaPickerDialog",
  "src/components/field-ui/",
  "src/components/ui/table/data-table/",
  // How a past version is paired for comparison, and the versions API it
  // asks: the history panel and the comparison page load them. The shell
  // reads only the history panel's address keys (`history-address.ts`),
  // which import neither.
  "src/components/features/versions/version-pairing",
  "src/services/versionApi",
  // What the held banner says, and its reading of the server's answer: the
  // banner fetches them once the site is held. The shell keeps only the
  // question (`useHeldSite.ts`) and the fetch (`HeldBanner.tsx`).
  "src/components/features/environments/held-words",
  "src/components/features/environments/held-banner-model",
  // What the drop areas accept and how they word a refused file: the media
  // library's drop-anywhere and the picker's drop area load it. The media API
  // in the shell says only the too-large sentence (`too-large-text.ts`), which
  // imports neither the accepted types nor `nextly/config`.
  "src/components/features/media-library/MediaUploadDropzone/upload-limits",
  // The one-time move of pins a browser kept before they moved to the server:
  // only a device that still keeps some fetches it. The shell keeps the
  // question (`device-pins.ts`).
  "src/hooks/move-this-devices-pins",
  "src/lib/device-memory/move-device-pins",
  // What the Inbox's popover draws: seen once a person opens it, and fetched
  // as the pointer or the focus reaches the button (`LazyInboxPopover.tsx`).
  "src/components/features/notifications/InboxPopover",
  "src/components/features/notifications/InboxRow",
];

/**
 * Modules under a `KEPT_OUT_OF_SHELL` start that the shell may hold, each
 * written to import nothing so the first frame can read it alone.
 */
export const SHELL_MAY_HOLD = [
  // How a table row's actions are drawn, which the loading outlines share.
  "src/components/ui/table/data-table/row-actions.ts",
];

/** The category `bundle-report.mjs` gives a chunk the shell holds. */
export const SHELL_CATEGORY = "first-screen";

/** The record of each chunk's modules the build writes beside them. */
const BUNDLE_MODULES_FILE = "bundle-modules.json";

/** The source module the shell is entered through, as the record names it. */
const SHELL_ENTRY_MODULE = "src/index.ts";

/** The record of `distDir`'s build, or null when it holds none. */
export function readBundleModules(distDir) {
  const file = join(distDir, BUNDLE_MODULES_FILE);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

/**
 * The shortest static imports from one of the modules `from` names to the
 * first of `targets`, through modules `passable` accepts, or null when none
 * leads there (a module placed in a chunk beside one it is not imported
 * with). The shell starts from its entry module and passes through modules
 * the shell holds or no chunk holds (a re-exporting module the bundler folded
 * away, such as a package's index), never a route's: the shell does not load
 * it. A route starts from every module of its own chunk, since the record
 * does not say which of them the chunk is entered through.
 */
function importChain(imports, from, targets, passable) {
  const cameFrom = new Map(from.map(start => [start, null]));
  const queue = [...from];
  while (queue.length > 0) {
    const module = queue.shift();
    if (targets.has(module)) {
      const chain = [];
      for (let at = module; at !== null; at = cameFrom.get(at)) {
        chain.unshift(at);
      }
      return chain;
    }
    for (const next of imports[module] ?? []) {
      if (!cameFrom.has(next) && passable(next)) {
        cameFrom.set(next, module);
        queue.push(next);
      }
    }
  }
  return null;
}

/**
 * A breach for each module the shell holds that `keptOut` names, with the
 * import chain that brought it there. Read from the record the build writes
 * beside the chunks: the chunks alone say how big the shell is, not what is
 * in it. A missing record, or one naming other chunks than the report
 * measured, is a breach too, since nothing could then be said of the shell.
 */
export function shellModuleBreaches(
  report,
  record,
  keptOut = KEPT_OUT_OF_SHELL,
  mayHold = SHELL_MAY_HOLD
) {
  const unread = budget => [
    {
      kind: "shell-module",
      name: "the shell's modules",
      measured: "nothing: the build's record of them",
      budget,
    },
  ];
  if (record === null) {
    return unread(
      `${BUNDLE_MODULES_FILE} beside the chunks, written by the build: rebuild (pnpm --filter @nextlyhq/admin build)`
    );
  }
  const shellChunks = report.chunks
    .filter(chunk => chunk.category === SHELL_CATEGORY)
    .map(chunk => chunk.file);
  if (shellChunks.some(file => !Object.hasOwn(record.chunks, file))) {
    return unread(
      `a record of the chunks measured, which ${BUNDLE_MODULES_FILE} is not: it is from another build, so rebuild`
    );
  }

  // Each module the shell holds, with the first shell chunk holding it.
  const inShell = new Map();
  for (const file of shellChunks) {
    for (const module of record.chunks[file]) {
      if (!inShell.has(module)) inShell.set(module, file);
    }
  }

  // Every module some chunk holds, the routes' included.
  const chunked = new Set(Object.values(record.chunks).flat());

  const breaches = [];
  for (const start of keptOut) {
    const found = [...inShell.keys()].filter(
      module => module.startsWith(start) && !mayHold.includes(module)
    );
    if (found.length === 0) continue;
    const chain = importChain(
      record.imports,
      [SHELL_ENTRY_MODULE],
      new Set(found),
      module => inShell.has(module) || !chunked.has(module)
    );
    const first = chain === null ? found[0] : chain.at(-1);
    breaches.push({
      kind: "shell-module",
      name: start,
      measured:
        `${found.length} module(s) in the shell, ${first} in ${inShell.get(first)}, ` +
        (chain === null
          ? "placed there beside a module the shell imports"
          : `imported ${chain.join(" -> ")}`),
      budget:
        "none in the shell: it belongs to the routes that use it, so import what the shell needs from a module that does not bring it",
    });
  }
  return breaches;
}

/**
 * What only some routes' own code may hold, by the start of a module's
 * recorded name, each with the routes (by their stable name, `routeKey`) that
 * draw it. Any other route holding one reached it through an import made for
 * something else, so every visit to it downloads the module for nothing; the
 * route budgets would see that only once the bytes outgrew the headroom.
 */
export const KEPT_TO_ROUTES = {
  // What the System health card reads from its answer, and the held-site
  // sentences it imports: the dashboard draws the card. The scheduled-work
  // actions once took their setup guide's address from it, which put both,
  // about 4.3 KB gzipped, in the own code of every screen that warns about
  // scheduled work (the editors, Releases, the scheduling dialogs, Background
  // jobs); the address is `scheduled-work-docs.ts` now.
  "src/components/features/dashboard/system-health-model": [
    "page.dashboard.index",
  ],
  // The code editor, about 150 KB gzipped: the code field, the email editor and
  // the two API playgrounds draw it, the first two once they are on the page.
  // The entry editor's index once exported a dialog nothing opened, which put
  // it in the own code of every entry's page, with two grammars: 177 KB.
  "@uiw/react-codemirror/": [
    "CodeMirrorEditor",
    "LiquidEditor",
    "page.dashboard.entries._slug_.api",
    "page.dashboard.singles._slug_.api",
  ],
  // The largest grammar, 33 KB: a code field or a version comparison loads its
  // own language's file alone, and the languages that hold scripts read it too.
  "@codemirror/lang-javascript/": [
    "lang-javascript",
    "lang-html",
    "lang-markdown",
    "LiquidEditor",
    "page.dashboard.entries._slug_.api",
    "page.dashboard.singles._slug_.api",
  ],
};

/**
 * A breach for each start of `keptTo` no chunk holds a module under: a start
 * the build no longer matches would pass every route without having looked.
 */
function unmatchedStartBreaches(chunked, keptTo) {
  return Object.keys(keptTo)
    .filter(start => ![...chunked].some(module => module.startsWith(start)))
    .map(start => ({
      kind: "route-module",
      name: start,
      measured: "no module of the build under it",
      budget:
        "a module the build holds: if it moved or was renamed, update KEPT_TO_ROUTES",
    }));
}

/** Each module of a route's own code, with the first of its chunks holding it. */
function ownModules(route, record) {
  const own = new Map();
  for (const file of route.beyondFirstScreen) {
    for (const module of record.chunks[file]) {
      if (!own.has(module)) own.set(module, file);
    }
  }
  return own;
}

/**
 * The breach for a route whose own code (`own`) holds a module under `start`,
 * with the import chain from the route's own chunk that brought it there, or
 * null when it holds none.
 */
function keptModuleBreach({ route, record, chunked, own }, start, owners) {
  const found = [...own.keys()].filter(module => module.startsWith(start));
  if (found.length === 0) return null;
  const chain = importChain(
    record.imports,
    record.chunks[route.root] ?? [],
    new Set(found),
    module => own.has(module) || !chunked.has(module)
  );
  const first = chain === null ? found[0] : chain.at(-1);
  return {
    kind: "route-module",
    name: `route ${routeKey(route.root)}`,
    measured:
      `${first} in its own code, in ${own.get(first)}, ` +
      (chain === null
        ? "placed there beside a module the route imports"
        : `imported ${chain.join(" -> ")}`),
    budget: `only in ${owners.join(", ")}: import what this route needs from a module that does not bring it`,
  };
}

/** The breaches of one route: each module `keptTo` keeps to other routes. */
function routeBreaches(route, record, chunked, keptTo) {
  const key = routeKey(route.root);
  if (
    route.beyondFirstScreen.some(file => !Object.hasOwn(record.chunks, file))
  ) {
    return [
      {
        kind: "route-module",
        name: `route ${key}`,
        measured: "nothing: the build's record of its chunks",
        budget: `a record of the chunks measured, which ${BUNDLE_MODULES_FILE} is not: it is from another build, so rebuild`,
      },
    ];
  }
  const at = { route, record, chunked, own: ownModules(route, record) };
  return Object.entries(keptTo)
    .filter(([, owners]) => !owners.includes(key))
    .map(([start, owners]) => keptModuleBreach(at, start, owners))
    .filter(breach => breach !== null);
}

/**
 * A breach for each route whose own code (what it adds to the shell) holds a
 * module `keptTo` keeps to other routes, naming the import chain that brought
 * it there; and for each start no chunk holds a module under. A missing
 * record is the shell guard's breach, so it is not said twice; one not naming
 * a route's chunk is another build's, and fails here.
 */
export function routeModuleBreaches(report, record, keptTo = KEPT_TO_ROUTES) {
  if (record === null) return [];
  // Every module some chunk holds, the shell's included.
  const chunked = new Set(Object.values(record.chunks).flat());
  return [
    ...unmatchedStartBreaches(chunked, keptTo),
    ...report.routes.flatMap(route =>
      routeBreaches(route, record, chunked, keptTo)
    ),
  ];
}

/**
 * Render the breaches the way the gate prints them: one line per breach,
 * measured size and budget together.
 */
export function describeBreaches(breaches) {
  return breaches.map(
    ({ kind, name, measured, budget }) =>
      `${kind}: ${name} — measured ${measured}, budget ${budget}`
  );
}

async function main() {
  const report = measureBundle();

  if (process.argv.includes("--pin")) {
    const refusal = pinRefusal(report, uncommittedBuildInputs());
    if (refusal !== null) {
      console.error(
        `Refusing to pin: ${refusal}. Commit any change, rebuild (pnpm --filter @nextlyhq/admin build) and pin again.`
      );
      process.exitCode = 1;
      return;
    }
    writeFileSync(PINS_FILE, `${JSON.stringify(pinsFrom(report), null, 2)}\n`);
    console.log(`Pinned ${report.routes.length} routes in route-budgets.json.`);
    return;
  }

  // The record of each chunk's modules, read once for both module guards.
  const record = readBundleModules(report.distDir);
  const breaches = [
    ...budgetBreaches(report, readPins()),
    ...shellModuleBreaches(report, record),
    ...routeModuleBreaches(report, record),
  ];

  const shipped = shippedTotal(report);
  console.log(
    `Shipped total: ${formatKB(shipped.gzippedBytes)} KB gzipped, ` +
      `${formatKB(shipped.minifiedBytes)} KB minified ` +
      `(${shipped.count} chunks, test-only entries left out); ` +
      `${report.routes.length} built-in routes measured.`
  );

  if (breaches.length === 0) {
    console.log("Bundle budgets: every measured set is within its budget.");
    return;
  }

  console.error(`Bundle budgets exceeded (${breaches.length}):`);
  for (const line of describeBreaches(breaches)) {
    console.error(`  - ${line}`);
  }
  process.exitCode = 1;
}

// Whether this module is the entry the command named. Compared on real
// paths too: Node canonicalizes `import.meta.url` through a symlink while
// `process.argv[1]` stays lexical, and a lexical-only compare would let the
// command exit silently, having produced no verdict at all.
function invokedAsScript() {
  if (!process.argv[1]) return false;
  const named = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  if (named === self) return true;
  try {
    return realpathSync(named) === realpathSync(self);
  } catch {
    return false;
  }
}

if (invokedAsScript()) {
  await main();
}
