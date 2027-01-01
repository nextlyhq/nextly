/**
 * Holds nextly's unit suite to a module budget: how many modules its test
 * files load.
 *
 * A file that loads the service registry or a dialect's schema bundle loads
 * most of the package, more than a thousand modules, and every such file adds
 * that load to every run of the suite. The budget caps how many files are that
 * heavy and how many modules the heaviest tenth of files load on average, so
 * an import that puts the registry back under a widely used module fails CI
 * instead of slowing every run unnoticed.
 *
 * A mean over the heaviest tenth, not a percentile: the files' counts have a
 * gap between the files that reach the registry and those that do not, and a
 * percentile landing at the gap jumps across it when one file is added or
 * removed anywhere in the suite, or when another machine runs one file more,
 * failing an unrelated change in either direction. One file entering or
 * leaving the tenth moves the mean by a few modules.
 *
 * The counts come from this run: Vitest records the modules each file loaded
 * (`experimental.recordDependencies`) and writes the records before reporters
 * hear that the run ended, so this reads exactly what the files just loaded.
 * Only a run of the whole suite is judged. A selection such as the pre-push's
 * `--changed` runs the files a change touches, often the heaviest ones, and its
 * numbers say nothing about the suite; nor does a run told to select
 * projects, such as the shuffled-order job's `--project nextly`.
 *
 * A record lists the package's own modules: Vitest leaves out every path under
 * `node_modules`, which Node loads outside the module runner. So the count is
 * how much of nextly a test file reaches, which is what an import reaching the
 * registry changes. What a dependency costs to load is not measured here.
 *
 * Only the isolated project is judged. A file's record is the closure of its
 * imports over the worker's evaluated modules, and in the shared project
 * (`isolate: false`) those modules stay loaded from one file to the next,
 * along with every `import()` an earlier file's tests ran. A file there is
 * recorded with the registry whenever an earlier file in its worker loaded it
 * lazily, so its count depends on which files shared the worker: it changes
 * from run to run, and with the number of workers a machine runs. Measured on
 * the same code, the shared project's heavy files went from 40 to 39 and nine
 * files crossed the line, while the isolated project's records were identical.
 * The shared and whole-suite numbers are printed on every run, not judged.
 *
 * When the budget is exceeded, there are two readings, and they need different
 * fixes, so the message prints the evidence for both: the chain from each of
 * the heaviest files to the module that makes it heavy, and whether the set of
 * heavy files still matches the one pinned in `module-budget-heavy-files.json`.
 * - A new import pulling `di/register` or a dialect bundle into files that did
 *   not load it: new files in the set, or chains through the new import. Fix
 *   the import, by loading it lazily; do not raise the pin.
 * - The registry itself gaining modules (a new service): the same heavy files
 *   and chains, each loading more. Raise the pin in the same pull request to
 *   the measured value plus the same margin, and say so in its description.
 * Otherwise the pins only go down, and a run lighter than a pin by more than
 * twice its margin fails until the pin is lowered to the measured value plus
 * the margin. Twice, because a pin starts a margin above what was measured: at
 * once the margin, a suite one module lighter than that measurement would fail
 * for having improved.
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { Reporter, TestModule, Vitest } from "vitest/node";

/** A test file loading more modules than this is heavy. */
export const HEAVY_MODULES = 1_000;

/** The project whose files are judged, as `vitest.config.ts` names it. */
export const JUDGED_PROJECT = "nextly (isolated)";

/**
 * The judged project's pins, each a margin above what it measured when it was
 * set (62 heavy files, and a mean of 1,191 modules over the heaviest tenth,
 * over 597 files; CI's runs measured 61 and 1,190), and the heavy files of
 * that measurement. The heavy files' pin was raised when three tests that
 * load the service registry by design joined them (the boot refusal of an
 * unsupported framework and two migrate commands' tests): 65 measured, so 67
 * holds whether CI measures one fewer, as it has before. The tail mean's pin
 * was raised when the dashboard's pins joined the service registry (their
 * route and service) beside the logger's credential shapes: 1,228 measured,
 * the heavy files' chains unchanged, so 1,262 holds whether CI measures one
 * fewer. It came down to 1,257 when the suite measured 1,223 (the CLI's
 * upgrade and plugin-rollback tests now heavy, the boot refusal and the
 * seeding wait no longer), and to 1,255 when it measured 1,221, so it holds
 * whether CI measures one fewer. The heavy files' pin rose to 70 when the
 * suite measured 70: four tests that already sat just under the heavy line
 * (two migrate commands', the production guard of the dev server, the plugin
 * codegen) crossed it as their shared graph grew by two modules on chains
 * they already held, with no new edge to make lazy. Pinned at the measured
 * 70, it broke when the same chains grew again; at 74 measured it was 76: two
 * files of headroom, and still within the margin should CI measure one fewer.
 * It came down to 72 when five CLI tests that drive one command's core (the
 * two migrate commands', both of upgrade's and plugin rollback's) stopped
 * loading the command graph through `cli/program`: 69 measured.
 * The tail mean's pin rose to 1,291 when the service registry grew a few
 * modules with each of some twenty features: 1,258 measured with three more
 * files over the heavy line (the boot refusal, the visitor's cold boot and
 * the CLI's error shape). Those three now mock empty what their tests never
 * reach, which brings the heavy files back to the pinned list at 69, and the
 * tail measured 1,257 with the same heavy files and chains; 1,291 holds
 * whether CI measures one fewer.
 * Both rose again, to 85 and 1,383, when the graph every registry and dialect
 * bundle reaches grew by about ninety modules across a week of features: 82
 * and 1,348 measured, CI's run the same. Twenty-two files joined the list
 * and no product import on their chains is newer than the previous pin: most
 * sat just under the line on chains they already held, and the imports that
 * are newer are test files importing what they test.
 * The tail mean's pin rose to 1,420 when keeping a switched-off type's plugin
 * column added two modules to the schema pipeline every heavy file already
 * loads: 1,385 measured, the heavy files' chains unchanged and no new edge to
 * make lazy; one test that sat at the heavy line crossed it.
 * Both came down, to 61 and 1,332, when three imports stopped loading the
 * boot into files that never boot: the collection and Single dispatchers take
 * the session cache headers from the response helpers rather than the route
 * handler, the versions routes load the boot entry and the diff engine when a
 * request needs them, and a config reload loads the terminal's prompt at its
 * first question. 59 and 1,298 measured; both hold whether CI measures one
 * fewer.
 * They came down again, to 59 and 1,319, when six more imports stopped
 * loading what their files never run: a plugin's public-address helpers load
 * the listing of held addresses, and the public-address readers the boot
 * entry, when they are first called; the list dispatchers and the collection
 * read load the route handler's config store where they read it; the
 * collection dispatcher bumps the schema version in a module of its own
 * rather than in the route handler; and the CLI's fresh reset and first
 * administrator load the seeders when they seed. 56 and 1,284 measured. Four
 * request-path tests joined the heavy files by design: the request path now
 * starts Nextly through `getNextly`, so they load the boot.
 * Both rose to 65 and 1,357 when a week of features grew the graph that the
 * registry and the SQLite schema bundle reach: CI measured 63 and 1,357. The
 * one new edge with a large graph behind it, the collection service and
 * dispatcher loading the Builder save writer (the migration generator and
 * runner) at import, now loads it where a save runs, which took about thirty
 * modules off each file that boots: 63 and 1,323 measured. The rest is about
 * ten features' modules spread along chains the files already held (workflow
 * stage history, plugin events, received webhooks, public addresses), and it
 * took six files that sat just under the heavy line over it, with a seventh
 * that reaches the PostgreSQL bundle; both hold whether CI measures one fewer.
 * The tail mean's pin rose to 1,390 when a week of features filled the room
 * the last pin left. Two edges had brought the Builder save writer and the
 * busy-table runner back into every file that loads the registry: the Single
 * and field-group services and the Single and field-group dispatchers' save
 * helper imported the writer at import, and the collection sync and the first
 * start the runner. They now load each where a save runs or a statement is
 * sent, which took two Single dispatcher tests back under the heavy line and
 * the tail from 1,394 to 1,359 measured, the heavy files and their chains as
 * pinned. The rest, from the 1,323 the last pin was measured at, is features'
 * modules on chains every heavy file already held (the busy-table tries a
 * schema push runs in, the app's password digester, plugins' startup reads, a
 * field rewrite across versions, a Single read's column plan); 1,390 holds
 * whether CI measures a few fewer.
 * Both rose, to 107 and 1,520, after two weeks of features: CI measured 117
 * and 1,497 on the code before this pin, against 63 when the last one was
 * measured. Four edges had loaded large parts of the service graph into files
 * that never boot, and each now has a module of its own: a reload of the
 * dynamic tables registered the configuration's tables through
 * `di/register` (`di/register-config-tables`); the deletion of an entity's
 * shared rows read migration snapshots through the rollback's bookkeeping,
 * which loads the commands' services, about 195 modules into every
 * `migrate`, `migrate:check` and `migrate:create` test
 * (`migrate/migration-snapshot-file`); four services took
 * `affectedRowCount` through the auth service's re-export
 * (`shared/lib/affected-row-count`); and a configuration's resolution loaded
 * the plugin audit writer and its principals for the check of the audit
 * kinds a plugin declares (`audit/plugin-audit-kinds`). Thirteen files went
 * back under the heavy line: 104 and 1,485 measured. The rest is growth on
 * chains the files already held, through lazy imports at run time: 38 files
 * of widget declarations, content routes, previews and the CLI's error
 * registry crossed it with the graph the registry reaches, which grew by the
 * same 66 modules for each, so no file gained a new edge; two new tests boot
 * the registry by design (every command's configuration check, and a boot's
 * refusal of configuration problems); and the configuration reload's test
 * crossed it at 1,049. The tail mean's pin is the lower measurement plus its
 * margin, which also holds CI's.
 * The heavy files' pin rose to 112 when five files that sat just under the
 * line crossed it with no new edge: the widget layout and widget query routes'
 * tests, the CLI's `add` and `migrate` command tests, and the plugin schema
 * cache's test, at 1,004 to 1,038 modules. None of them loads the registry
 * or a dialect's schema bundle. Each gained 7 to 12 modules, all of them new
 * features' modules on chains the files already held: private files (the
 * collection's file fields, its checked uploads and downloads, and the audit
 * kinds they record), per-language moves and type changes, a demoted
 * collection's code, the settling of a left Builder save at migrate, and the
 * CLI's first line. CI and a local run both measured 109 and 1,508; the tail
 * mean's pin holds.
 * The heavy files' pin came down to 103 when six imports stopped loading what
 * their files never run, after features had taken the suite to 127 heavy files
 * and a tail mean of 1,558, over both pins. The readers of the route's stored
 * configuration (the builder's availability, the list and Single dispatchers,
 * the dashboard's readers, and the service registry publishing the plugins it
 * booted) take it from the route handler's config store
 * (`route-handler/handler-config`), not the route handler and its auth routes;
 * the list dispatchers take a plugin's entity slugs from a module of their own
 * (`plugins/plugin-entity-slugs`), not the admin metadata builder; a schema
 * read that shows a workflow takes its steps' actions from
 * `workflows/step-actions`, not the step-taking; the drop guard, an
 * extension's publish and the migrate commands take the core table names from
 * `schemas/core-table-names`, not every table's definition; the collection
 * metadata service loads the schema pipeline where a create or an update
 * applies a change; and the migrate commands lend their services where a write
 * runs. The widget declarations' tests and the list, Single and collection
 * dispatchers' went back under the heavy line: 100 and 1,503 measured. The
 * tail mean's pin holds at 1,520, its measurement within the margin.
 * The pins rose to 107 and 1,564 when CI measured 104 and 1,529 with no new
 * edge. Four files joined the heavy list. The AI tasks' refusal before
 * connecting boots the service registry on purpose, since what it proves is
 * that a boot refuses before any connection opens. The other three, the data
 * loss judgement's and the never-waits-for-input CLI tests and the Single
 * dispatcher's response shapes, hold the chains they held at the last pin:
 * through the migrate commands (`migrate`, `migrate-down`, `prune`, the zoned
 * dates' conversion and the Single metadata service's save) to the registry,
 * and through `schema-version` and `create-admin`'s database entry to the
 * dialects' tables. They crossed the line on modules those chains gained,
 * none of them an import of their own: each now loads 1,263 to 1,367.
 * The pins rose to 128 and 1,605 when CI measured 125 and 1,570 after about a
 * hundred merges, with no new edge. Twenty-one files joined the heavy list:
 * widget declarations, the list and collection dispatchers, the CLI's manifest
 * dry run, column repair and plugin rollback, the plugin context and the
 * notice kinds' route. None reaches the registry by a value import; each
 * reaches 21 to 41 more of the package's files than on main (893 to 914 for
 * the note declaration's test), and what entered is spread over a dozen
 * features' modules on chains the files already held: the audit log's kinds,
 * the translation pipeline and suggestions, notices and their settings, jobs,
 * releases, health, and media's hash backfill.
 * The tail mean rose to 1,642 when CI measured 1,607 with the restore write's
 * modules, which the collection and Single mutation services load: the
 * registry gained them, the heavy-file set is unchanged, and no new edge
 * reaches it.
 * The pins rose to 176 and 1,757 when the check could read Vitest 5's records
 * again and measured 173 and 1,722. It had read none since the Vitest update,
 * and the last suite it read was already over, at 137 and 1,646. Thirty files
 * crossed the line on modules spread over many features (the translation
 * pipeline, the schema pipeline, email, the Direct API's namespaces, trash,
 * versions, widgets), nine new ones are heavy, and one went back under. The two
 * boot apply tests stand in for the plugins' ready pass rather than load the
 * registry for it, and stay under the line.
 * The heavy-file pin rose to 181 when two runs on the same code measured 178
 * and a tail mean of 1,728, which the tail's pin holds within its margin. Five
 * files crossed the line, each now loading 1,001 to 1,003 modules: the auth
 * session's roles-read failure and row lock, the archive's rebuild on import,
 * the dashboard's summary widget sources and the attention widget's items.
 * Each already reached SQLite's tables through the dialect bundle at the last
 * pin, and none gained an import of its own: the bundle gained the recent
 * items table, and the two widget tests the recent items module too. CI had
 * already counted the first and third heavy at the last pin.
 * It rose to 182 when the one instance of several field groups
 * (`field-groups/one-instance.ts`), the text an earlier restore left
 * (`versions/left-over-text.ts`) and the refusal of a value that is no
 * instance (`shared/lib/not-an-instance.ts`), which the drafts and the shared
 * structures load, pushed one more file over the line: the user field-name
 * check. No new edge reaches the registry or a dialect bundle. Measured 180
 * heavy files at most, under its pin.
 * The heavy-file pin rose to 184 when two runs measured 181 before the rise
 * to 182 above, and a tail mean of 1,736, which the tail's pin holds within its
 * margin. Three files crossed the line, one of them the same field-name check:
 * the widget cards (1,008 modules), the notices' email timing parity (1,009)
 * and the user field-name check (1,001). None gained an import of its own;
 * each reaches the trash's modules on a chain it already held, and the trash
 * gained the modules that keep and restore what a cascade deletes with an
 * entry (8, 8 and 1 of those counts).
 * The pins rose to 207 and 1,804 when a run measured 204 heavy files and a
 * tail mean of 1,769. Twenty-three files crossed the line, none by an import
 * of its own: each already reached the service registry or a dialect bundle
 * and sat just under it, and the graph behind that reach gained 28 modules
 * between 0.0.2-alpha.105 and this pin. Thirteen are the migration snapshot
 * proof split into one module per area, the same code in more files; the
 * rest came a few at a time with the transaction bounds, the schema-change
 * notice and its catch-up, the AI key test, shell completion, the text an
 * earlier restore left, the one instance of several field groups, and the
 * unavailable error. Eight of the 23 are the DI and widget tests that reach
 * the trash, which gained what a cascade deletes. No one module explains the
 * rise, so no narrower import in the tests trims it.
 * The heavy-file pin rose to 217 when a run measured 214, its tail mean
 * 1,774 under the 1,804 pin. Ten files crossed the line, none by an import
 * of its own: each already reached the service registry and sat just under
 * it. Seven reach the direct API, whose AI namespace gained the AI settings
 * summary with `nextly ai setup` and `nextly ai status`; two reach the CLI
 * program, which gained those two commands; one also reaches the plugin
 * settings pages' validation through the config loader; and one gained no
 * static import at all and crossed on the dynamic ones. Each gained one to
 * four modules, so no narrower import in the tests trims it.
 * The pins rose to 230 and 1,843 when a run measured 227 heavy files and a
 * tail mean of 1,808, every pinned file still among them. Thirteen files
 * crossed the line, none by an import a narrower one would trim. Ten already
 * reached a dialect's schema bundle and sat just under the line: seven direct
 * API tests, the widgets' setup, the pending edit's visibility and the kept
 * entities' recorded shape, now at 1,005 to 1,465 modules. Each gained the
 * same eleven new modules on chains it already held: six are the collection
 * query service split into one module per area, the same code in more files;
 * the rest are the system alerts, their email setting and the stored switch
 * it changes, the pairing of a list's rows by their own ids, and the ids a
 * repeated instance keeps. Three are new tests that run what loads a dialect
 * bundle by design: `nextly mcp`'s install offer and its site door, which read
 * this database's environment through the dialect's tables, and a
 * request-begun start's bounds, which boots.
 * The pins rose to 235 and 1,892 when a run measured 233 heavy files and a
 * tail mean of 1,857, hours after CI had measured 230 and 1,852, every pinned
 * file still among them. One of the 233, the test of who may connect an AI
 * app, loaded the boot only to mock one function of it: it mocks that module
 * whole now and loads 433 modules in place of 1,387, which leaves 232. The
 * rest is growth: the service registry loads 50 modules more than at the last
 * pin, from about thirty small additions of one to three each, such as whose
 * key a request is judged by, the setting for AI apps, the stale marks of
 * cache tags, the index that goes with a removed plugin's column and the text
 * a pending change holds. Eight of the 50 are the field-level registry split
 * into one module per area, the same code in more files. The additions that
 * look largest by what they import were tried without their edge, and the
 * registry then loads one module fewer or none, so no lazy import trims it.
 * Five files joined the heavy ones: a new test that sends writes through the
 * REST route, three that run the whole command line, whose program gained 22
 * modules, and the production guard of the dev server, which has crossed the
 * line before.
 * The heavy-file pin fell to 231 when CI measured 228 on 1 January 2027, at
 * 30007913bb, and a tail mean of 1,872, under its pin. Ten files went back
 * under the line: each runs a listed command through the program, whose
 * runner now loads the code that works on a site only where a command does.
 * Six others crossed it: the three tests of the AI setup commands, two of
 * `migrate:check` and one of a run as the installation.
 * Each pin is the higher measurement plus its margin, at most the lower
 * measurement plus it, so it holds on both. A run that measures below a pin by
 * more than twice its margin fails, naming the pin to set; the list is
 * refreshed with them. The pins are edited by hand so that a
 * change to one is a line a reviewer reads; only the list has a command.
 */
export const BUDGET = { heavyFiles: 231, tailMeanModules: 1_892 };
const MARGIN = { heavyFiles: 3, tailMeanModules: 35 };
const PINNED_HEAVY_FILES = new URL(
  "./module-budget-heavy-files.json",
  import.meta.url
);
/** Set to 1 on a whole run to write that run's heavy files to the pinned list. */
const WRITE_HEAVY = "NEXTLY_MODULE_BUDGET_WRITE_HEAVY";

/** The modules a heavy file's load is explained by, relative to the package. */
const PULLS = [
  "src/di/register.ts",
  "src/schemas/_dialect-bundles/mysql.ts",
  "src/schemas/_dialect-bundles/postgres.ts",
  "src/schemas/_dialect-bundles/sqlite.ts",
];

/** How many files are named when the budget is exceeded. */
const NAMED = 10;

export interface Measured {
  files: number;
  heavyFiles: number;
  tailMeanModules: number;
}

/**
 * The mean module count of the heaviest tenth of `sorted` (ascending), at
 * least one file, rounded to a whole module; 0 for no files.
 */
function tailMean(sorted: readonly number[]): number {
  const tail = sorted.slice(
    sorted.length - Math.max(1, Math.ceil(sorted.length / 10))
  );
  if (tail.length === 0) return 0;
  return Math.round(tail.reduce((sum, count) => sum + count, 0) / tail.length);
}

/** A set of test files' numbers from each one's module count. */
export function measure(counts: readonly number[]): Measured {
  const sorted = [...counts].sort((a, b) => a - b);
  return {
    files: sorted.length,
    heavyFiles: sorted.filter(n => n > HEAVY_MODULES).length,
    tailMeanModules: tailMean(sorted),
  };
}

/** What the budget says about a measurement: what it exceeds, and pins to lower. */
export function judge(measured: Measured, budget = BUDGET) {
  const over: string[] = [];
  const lower: string[] = [];
  const pins = { ...budget };
  for (const key of ["heavyFiles", "tailMeanModules"] as const) {
    if (measured[key] > budget[key]) over.push(key);
    else if (measured[key] + 2 * MARGIN[key] < budget[key]) {
      lower.push(key);
      pins[key] = measured[key] + MARGIN[key];
    }
  }
  // `pins` is the budget as it should now read: each pin the suite has moved
  // below by more than twice its margin, lowered to the measurement plus one.
  return { over, lower, pins };
}

/** How this run's heavy files differ from the pinned ones. */
export function compareHeavy(
  current: readonly string[],
  pinned: readonly string[]
): { added: string[]; removed: string[] } {
  const now = new Set(current);
  const then = new Set(pinned);
  return {
    added: [...now].filter(file => !then.has(file)).sort(),
    removed: [...then].filter(file => !now.has(file)).sort(),
  };
}

/** The line saying whether the heavy files are the pinned ones. */
function describeHeavyChange({
  added,
  removed,
}: ReturnType<typeof compareHeavy>): string {
  if (added.length === 0 && removed.length === 0) {
    return "heavy-file set unchanged vs. pinned: yes";
  }
  return [
    "heavy-file set unchanged vs. pinned: no",
    added.length > 0 ? `newly heavy: ${added.join(", ")}` : "",
    removed.length > 0 ? `no longer heavy: ${removed.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");
}

/** One line of numbers, as every line here prints them. */
function describeMeasured(measured: Measured, budget?: typeof BUDGET): string {
  const cap = (key: keyof typeof BUDGET) =>
    budget ? ` (at most ${budget[key]})` : "";
  return (
    `${measured.heavyFiles} heavy files${cap("heavyFiles")}, ` +
    `${measured.tailMeanModules} modules on average in the heaviest tenth${cap("tailMeanModules")}, ` +
    `over ${measured.files} test files`
  );
}

/** Whether `value` is a plain map of names to values, as JSON objects are. */
function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The version of Vitest's record format that {@link Records} describes. */
const RECORDS_VERSION = 2;

/**
 * Vitest's dependency records: per project, the files, when each was recorded
 * and the modules it loaded, as indexes into the project's `modules`.
 */
interface Records {
  version: number;
  projects: Record<
    string,
    { modules: string[]; files: Record<string, { at: number; deps: number[] }> }
  >;
}

/**
 * Why `records` cannot be read as {@link Records}, or undefined when they can.
 * Asked before a file's record is looked up, so a Vitest that writes them
 * another way is named as that, and not as a file without a record.
 */
export function unreadableShape(records: unknown): string | undefined {
  const { version, projects } = (
    isMap(records) ? records : {}
  ) as Partial<Records>;
  const advice =
    "correct Records and what reads it in src/__tests__/module-budget-reporter.ts";
  if (version !== RECORDS_VERSION) {
    return `Vitest's record has another shape: version ${String(version)}, and this reads version ${RECORDS_VERSION}; ${advice}`;
  }
  if (!isMap(projects)) {
    return `Vitest's record has another shape: it lists no projects under "projects"; ${advice}`;
  }
  for (const [name, project] of Object.entries(projects)) {
    // An empty map is a project that recorded no file yet: a file looked up
    // in it is then named as one without a record, which is what it is.
    if (!isMap(project) || !isMap(project.files)) {
      return `Vitest's record has another shape: the project ${name} lists no files under "files"; ${advice}`;
    }
    for (const [file, record] of Object.entries(project.files)) {
      if (!Array.isArray((record as Partial<typeof record> | null)?.deps)) {
        return `Vitest's record has another shape: the one of ${file} lists no modules under "deps"; ${advice}`;
      }
    }
  }
  return undefined;
}

/**
 * A test file's key in the records. Vitest keys them by the module id with the
 * root and its slash cut off, ids using `/` on every platform, and falls back
 * to `relative` only for a file outside the root; `relative` alone would give
 * `\` on Windows and find no record.
 */
function recordKey(root: string, moduleId: string): string {
  return moduleId.startsWith(`${root}/`)
    ? moduleId.slice(root.length + 1)
    : relative(root, moduleId);
}

/** A module in Vite's graph, as far as a walk over its imports needs. */
export interface GraphModule {
  id: string | null;
  importedModules: Set<GraphModule>;
}

/**
 * The module among `modules` whose record key is `key`. Found by the key, the
 * spelling every other lookup here uses, rather than by building its id: Vite's
 * ids use `/` on every platform, so an id joined with the platform's separator
 * names no module on Windows.
 */
export function moduleWithKey(
  modules: Iterable<GraphModule>,
  root: string,
  key: string
): GraphModule | undefined {
  for (const module of modules) {
    if (module.id && recordKey(root, module.id) === key) return module;
  }
  return undefined;
}

/**
 * The modules from `start` to the nearest one `isTarget` accepts, breadth
 * first, so the chain printed is the shortest; empty when none is reached.
 */
export function shortestPath(
  start: GraphModule,
  isTarget: (module: GraphModule) => boolean
): GraphModule[] {
  const previous = new Map<GraphModule, GraphModule | null>([[start, null]]);
  const queue = [start];
  for (let current = queue.shift(); current; current = queue.shift()) {
    if (isTarget(current)) {
      const path: GraphModule[] = [];
      for (
        let at: GraphModule | null = current;
        at;
        at = previous.get(at) ?? null
      ) {
        path.unshift(at);
      }
      return path;
    }
    for (const next of current.importedModules) {
      if (previous.has(next)) continue;
      previous.set(next, current);
      queue.push(next);
    }
  }
  return [];
}

/**
 * The dialect whose table definitions the module `key` (its path in the
 * package) holds: a feature's dialect file, or a dialect's bundle or its
 * relations. Undefined for any other module.
 */
export function tableFileDialect(key: string): string | undefined {
  const match =
    /^src\/schemas\/[^/]+\/(postgres|mysql|sqlite)(?:\.relations)?\.ts$/.exec(
      key
    );
  if (!match) return undefined;
  return match[1] === "postgres" ? "postgresql" : match[1];
}

/**
 * The published entry that re-exports PostgreSQL's tables by name, and so
 * loads them for whoever imports it. A public contract, not a path product
 * code takes to a table.
 */
const PUBLIC_TABLE_ENTRIES = ["src/index.ts"];

/**
 * Whether the module `key` is product code held to the dialect boundary: it
 * reads a dialect's tables through the loaded dialect. The schema files, the
 * loader that imports one dialect's on purpose, the published entry above,
 * tests and their helpers are not.
 */
export function boundByDialectBoundary(key: string): boolean {
  return (
    key.startsWith("src/") &&
    !key.startsWith("src/schemas/") &&
    key !== "src/database/dialect-tables.ts" &&
    !PUBLIC_TABLE_ENTRIES.includes(key) &&
    !/(^|\/)__tests__\/|\.(test|spec|test-d)\.tsx?$/.test(key)
  );
}

/** A product module's import that reaches another dialect's tables. */
export interface Crossing {
  /** The product module importing. */
  from: GraphModule;
  /** From its import to the other dialect's table file, through `schemas/`. */
  path: GraphModule[];
}

/**
 * Every import, in `modules`, by product code held to the dialect boundary
 * that reaches a table file of a dialect other than `dialect`: directly, or
 * through modules under `src/schemas/` such as a barrel re-exporting every
 * dialect. A dialect is reached through the loader only by the files that
 * load it on purpose, so on a run on one dialect the others' files are
 * reached through no product import at all.
 */
export function dialectBoundaryCrossings(
  modules: Iterable<GraphModule>,
  name: (module: GraphModule) => string,
  dialect: string
): Crossing[] {
  const other = (m: GraphModule) => {
    const of = tableFileDialect(name(m));
    return of !== undefined && of !== dialect;
  };
  const crossings: Crossing[] = [];
  for (const from of modules) {
    if (!boundByDialectBoundary(name(from))) continue;
    for (const imported of from.importedModules) {
      const key = name(imported);
      if (other(imported)) {
        crossings.push({ from, path: [imported] });
      } else if (key.startsWith("src/schemas/")) {
        const within = schemasOnly(imported, name);
        const path = shortestPath(within, m => other(m));
        if (path.length > 0) crossings.push({ from, path: path.map(unwrap) });
      }
    }
  }
  return crossings;
}

/** A view of `start` whose imports stay under `src/schemas/`. */
interface Restricted extends GraphModule {
  original: GraphModule;
}

function schemasOnly(
  start: GraphModule,
  name: (module: GraphModule) => string
): Restricted {
  const views = new Map<GraphModule, Restricted>();
  const view = (module: GraphModule): Restricted => {
    const known = views.get(module);
    if (known) return known;
    const made: Restricted = {
      id: module.id,
      original: module,
      get importedModules() {
        return new Set(
          [...module.importedModules]
            .filter(next => name(next).startsWith("src/schemas/"))
            .map(view)
        );
      },
    };
    views.set(module, made);
    return made;
  };
  return view(start);
}

function unwrap(module: GraphModule): GraphModule {
  return (module as Restricted).original ?? module;
}

/** The shortest import chain from a test file to a module that pulls, if any. */
function chainToPull(module: TestModule): string | undefined {
  const root = module.project.config.root;
  const name = (m: GraphModule) => (m.id ? recordKey(root, m.id) : "?");
  for (const environment of Object.values(module.project.vite.environments)) {
    const start = environment.moduleGraph.getModuleById(module.moduleId);
    if (!start) continue;
    const path = shortestPath(start, m => PULLS.includes(name(m)));
    if (path.length > 0) return path.map(name).join(" → ");
  }
  return undefined;
}

export default class ModuleBudgetReporter implements Reporter {
  private vitest!: Vitest;
  private started = 0;

  onInit(vitest: Vitest): void {
    this.vitest = vitest;
  }

  onTestRunStart(): void {
    this.started = Date.now();
  }

  async onTestRunEnd(testModules: ReadonlyArray<TestModule>): Promise<void> {
    const partial = await this.partialRun(testModules);
    if (partial) {
      console.log(`module budget not judged: ${partial}`);
      return;
    }
    // Decided before the records are read: a run that judges nothing needs
    // none, and one told to select projects may run without the cache that
    // writes them.
    if (!testModules.some(m => m.project.name === JUDGED_PROJECT)) {
      // A run told to select projects, such as `--project nextly`, ran no file
      // of the judged one by request. Without that request, its absence means
      // the project was renamed, and the budget would judge nothing while
      // every run reported it as passing.
      const selected = this.vitest.config.project;
      if (selected.length > 0) {
        console.log(
          `module budget not judged: this run selected the projects ${selected.join(", ")}`
        );
        return;
      }
      return fail(
        `module budget: no test file of the project "${JUDGED_PROJECT}" ran; ` +
          "set JUDGED_PROJECT in src/__tests__/module-budget-reporter.ts to its name"
      );
    }
    const judgedRoot = testModules.find(m => m.project.name === JUDGED_PROJECT)
      ?.project.config.root;
    const leftover = judgedRoot ? leftoverMigrations(judgedRoot) : undefined;
    if (leftover) return fail(leftover);
    const counted = this.recordedCounts(testModules);
    if (typeof counted === "string") return fail(counted);
    this.report(
      counted,
      counted.filter(c => c.module.project.name === JUDGED_PROJECT)
    );
  }

  /** Why this run is not the whole suite, or undefined when it is. */
  private async partialRun(
    testModules: ReadonlyArray<TestModule>
  ): Promise<string | undefined> {
    const {
      cliExclude = [],
      tagsFilter = [],
      testNamePattern,
    } = this.vitest.config;
    // Narrowed before discovery: files left out with `--exclude` are missing
    // from the glob below as well, so comparing the two cannot see them, and a
    // name or tag filter narrows the tests inside files that all ran.
    const narrowed = [
      cliExclude.length > 0 ? `files excluded with --exclude` : "",
      tagsFilter.length > 0 ? "filtered by tag" : "",
      testNamePattern ? "filtered by test name" : "",
    ].filter(Boolean);
    const all = await this.vitest.globTestSpecifications();
    const key = (project: string, file: string) =>
      JSON.stringify([project, file]);
    const ran = new Set(testModules.map(m => key(m.project.name, m.moduleId)));
    const missing = all.filter(s => !ran.has(key(s.project.name, s.moduleId)));
    if (narrowed.length === 0 && missing.length === 0) return undefined;
    return [
      `this run ran ${testModules.length} of ${all.length} test files`,
      ...narrowed,
    ].join(", ");
  }

  /**
   * Each file's module count from this run's records, or why they cannot be
   * read. The whole suite ran, and Vitest records every file of such a run, so
   * a missing record is the instrument failing (the cache or
   * `recordDependencies` turned off), not a reason to pass.
   */
  private recordedCounts(
    testModules: ReadonlyArray<TestModule>
  ): Counted[] | string {
    // Where Vitest writes the records, from the same setting it reads.
    const path = join(this.vitest.viteConfig.cacheDir, "dependencies.json");
    const advice =
      "keep experimental.recordDependencies on and the cache enabled";
    if (!existsSync(path)) {
      return `module budget: the whole suite ran but Vitest wrote no dependency records at ${path}; ${advice}`;
    }
    // A file left by an earlier run is still on disk when this one wrote
    // nothing, and its counts would be judged as this run's.
    if (statSync(path).mtimeMs < this.started) {
      return `module budget: the whole suite ran but its dependency records at ${path} predate this run, so this run wrote none; ${advice}`;
    }
    const written: unknown = JSON.parse(readFileSync(path, "utf8"));
    const unreadable = unreadableShape(written);
    if (unreadable) return `module budget: ${unreadable}`;
    const records = written as Records;
    const root = this.vitest.config.root;
    const counted: Counted[] = [];
    for (const module of testModules) {
      const count =
        records.projects[module.project.name]?.files[
          recordKey(root, module.moduleId)
        ]?.deps.length;
      if (count === undefined) {
        return `module budget: the whole suite ran but ${relative(root, module.moduleId)} has no dependency record`;
      }
      counted.push({ module, count });
    }
    return counted;
  }

  /** Judges the judged project's files and reports the rest. */
  private report(counted: Counted[], judged: Counted[]): void {
    const root = this.vitest.config.root;
    const measured = measure(judged.map(c => c.count));
    const { over, lower, pins } = judge(measured);
    const heavy = judged.filter(c => c.count > HEAVY_MODULES);
    const pinned = JSON.parse(readFileSync(PINNED_HEAVY_FILES, "utf8")) as {
      files: string[];
    };
    const change = describeHeavyChange(
      compareHeavy(
        heavy.map(c => recordKey(root, c.module.moduleId)),
        pinned.files
      )
    );
    console.log(
      `module budget, judged on ${JUDGED_PROJECT}: ${describeMeasured(measured, BUDGET)}; ${change}`
    );
    console.log(
      "module budget, reported, not judged (shared workers vary by run order): " +
        describeUnjudged(counted)
    );
    if (process.env[WRITE_HEAVY] === "1") {
      writeFileSync(
        PINNED_HEAVY_FILES,
        `${JSON.stringify({ files: heavy.map(c => recordKey(root, c.module.moduleId)).sort() }, null, 2)}\n`
      );
      console.log(
        `module budget: wrote this run's ${heavy.length} heavy files to the pinned list`
      );
    }
    this.judgeDialectBoundary(counted);
    if (over.length > 0) {
      fail(exceededMessage(root, over, measured, change, heavy));
    } else if (lower.length > 0) {
      // A ratchet that only asks leaves the headroom for a later regression
      // to spend unseen, so a suite lighter than a pin by more than twice its
      // margin fails until the pin comes down. The counts are the same on
      // every run, so this cannot flake.
      fail(
        `module budget: ${JUDGED_PROJECT} is lighter than its pins (${lower.join(", ")}), ` +
          "and the pins only go down. In src/__tests__/module-budget-reporter.ts set\n" +
          `  export const BUDGET = { heavyFiles: ${pins.heavyFiles}, tailMeanModules: ${pins.tailMeanModules} };\n` +
          "and refresh the pinned heavy files from a whole run:\n" +
          `  ${WRITE_HEAVY}=1 pnpm --filter nextly exec vitest run`
      );
    }
  }
  /**
   * Holds the run to the dialect boundary, over every module the run's Vite
   * graphs hold. Two claims, each failing the run with the chains it found:
   * no product import reaches another dialect's table file (the run's dialect
   * is `DB_DIALECT`, which the unit setup defaults to SQLite), and the boot
   * path, from `di/register`, does not reach the public schemas entry, which
   * loads PostgreSQL's tables. A run whose graphs never loaded the boot module
   * fails too, rather than passing the second claim unchecked.
   */
  private judgeDialectBoundary(counted: Counted[]): void {
    const root = this.vitest.config.root;
    const name = (m: GraphModule) => (m.id ? recordKey(root, m.id) : "?");
    const dialect = process.env.DB_DIALECT ?? "sqlite";
    const graphs = new Set(
      counted.flatMap(({ module }) =>
        Object.values(module.project.vite.environments).map(
          environment => environment.moduleGraph
        )
      )
    );
    const crossings = new Map<string, Crossing>();
    let boot: GraphModule | undefined;
    for (const graph of graphs) {
      for (const crossing of dialectBoundaryCrossings(
        graph.idToModuleMap.values(),
        name,
        dialect
      )) {
        const line = [crossing.from, ...crossing.path].map(name).join(" → ");
        crossings.set(line, crossing);
      }
      boot ??= moduleWithKey(
        graph.idToModuleMap.values(),
        root,
        "src/di/register.ts"
      );
    }
    const problems: string[] = [];
    for (const [line, crossing] of [...crossings].slice(0, NAMED)) {
      const reached = chainFromTest(counted, crossing.from, name);
      problems.push(
        `  ${line}${reached ? `\n    reached from ${reached}` : ""}`
      );
    }
    if (crossings.size > 0) {
      problems.unshift(
        `a product import reaches another dialect's tables on this ${dialect} run (${crossings.size}):`
      );
    }
    if (!boot) {
      problems.push(
        "the boot module src/di/register.ts was not loaded by this run, so whether boot reaches the public schemas entry was not checked"
      );
    } else {
      const toPublic = shortestPath(
        boot,
        m => name(m) === "src/schemas/index.ts"
      );
      if (toPublic.length > 0) {
        problems.push(
          `the boot path reaches the public schemas entry, which loads PostgreSQL's tables:\n  ${toPublic.map(name).join(" → ")}`
        );
      }
    }
    if (problems.length === 0) {
      console.log(
        `module budget, dialect boundary: no product import reaches another dialect's tables on this ${dialect} run, and boot does not reach the public schemas entry`
      );
      return;
    }
    fail(
      `module budget, dialect boundary FAILED: ${problems.join("\n")}\n` +
        "Read a dialect's tables through the loaded dialect (loadedDialect or getDialectTables from database/); a type-only import of a dialect file loads nothing."
    );
  }
}

/** The shortest chain from a test file that ran to `target`, if any. */
function chainFromTest(
  counted: Counted[],
  target: GraphModule,
  name: (m: GraphModule) => string
): string | undefined {
  for (const { module } of counted) {
    for (const environment of Object.values(module.project.vite.environments)) {
      const start = environment.moduleGraph.getModuleById(module.moduleId);
      if (!start) continue;
      const path = shortestPath(start, m => m === target);
      if (path.length > 0) return path.map(name).join(" → ");
    }
  }
  return undefined;
}

/** A test file that ran, and how many modules its record lists. */
interface Counted {
  module: TestModule;
  count: number;
}

/**
 * Why the run cannot be measured when the package holds a migrations folder,
 * or undefined when it holds none.
 *
 * A development boot loads the migrate command when the app's migrations
 * folder exists, and under the test runner the app is this package, so a
 * folder an earlier run left in it (nothing in it is tracked) adds that
 * command's modules to every file that boots: measured, one file went from
 * 932 to 1,258. The counts would then judge the folder rather than the code.
 */
export function leftoverMigrations(root: string): string | undefined {
  const dir = join(root, "src", "db", "migrations");
  if (!existsSync(dir)) return undefined;
  return (
    `module budget not measured: ${dir} exists. Remove it (nothing under ` +
    "src/db is tracked); a run that left it wrote there, and a boot that " +
    "finds it loads the migrate command, so every count would read high."
  );
}

/** Fails the run with `message`, which is why it failed. */
function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

/** The projects not judged, and the whole suite, as one line of numbers. */
function describeUnjudged(counted: Counted[]): string {
  const names = [...new Set(counted.map(c => c.module.project.name))];
  return [
    ...names
      .filter(name => name !== JUDGED_PROJECT)
      .map(
        name =>
          `${name}: ${describeMeasured(
            measure(
              counted
                .filter(c => c.module.project.name === name)
                .map(c => c.count)
            )
          )}`
      ),
    `whole suite: ${describeMeasured(measure(counted.map(c => c.count)))}`,
  ].join("; ");
}

/**
 * The failure, with the evidence for both readings of it and what each calls
 * for: the heavy-file set against the pinned one, and the chain from each of
 * the heaviest files to what makes it heavy.
 */
function exceededMessage(
  root: string,
  over: string[],
  measured: Measured,
  change: string,
  heavy: Counted[]
): string {
  const heaviest = [...heavy].sort((a, b) => b.count - a.count).slice(0, NAMED);
  return [
    `module budget EXCEEDED on ${JUDGED_PROJECT} (${over.join(", ")}): a test file ` +
      `loads more modules than ${HEAVY_MODULES} when it reaches the service registry ` +
      "or a dialect's schema bundle.",
    "- If the chains below show a NEW import pulling di/register or a dialect bundle " +
      "into files that did not load it, fix the import (load it lazily with import() " +
      "where it is needed, or make it type-only). Do not raise the pin.",
    "- If the heavy files and chains are unchanged and the numbers grew because the " +
      "registry itself gained modules (a new service), raise the pin in the same pull " +
      "request to the measured value plus the same margin, and say so in its description.",
    change,
    `The heaviest of its ${measured.heavyFiles} heavy files:`,
    ...heaviest.map(({ module, count }) => {
      const chain = chainToPull(module);
      return (
        `  ${relative(root, module.moduleId)}: ${count} modules` +
        (chain ? `\n    ${chain}` : "")
      );
    }),
  ].join("\n");
}
