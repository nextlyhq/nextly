#!/usr/bin/env node
/**
 * Drizzle V1 zero-legacy exit gate (Phase 9 of the drizzle-v1 migration).
 *
 * Fails (exit 1) if any pre-v1 Drizzle API, removed kit symbol, or forbidden
 * escape hatch survives in source. Runs next to check-drizzle-kit-pin.cjs in
 * CI and on every future Drizzle pin bump.
 *
 * Scoping is deliberate: `hasDataLoss` / `.warnings` are common identifiers
 * elsewhere in the codebase, so those checks are narrowed to the kit wrapper
 * rather than blanket-banned.
 */

const { execFileSync } = require("node:child_process");
const { lstatSync, readFileSync } = require("node:fs");
const path = require("node:path");

const { rqbCallbackFilterLines } = require("./drizzle-v1-legacy-rules.cjs");

const ROOT = path.resolve(__dirname, "..");
const SRC_GLOBS = ["packages", "apps", "templates"];

/** The extensions a check reads unless it names its own. */
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".js", ".cjs", ".mjs"];

/** Folders holding installed or built output, never source, wherever they sit. */
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  ".next",
  ".turbo",
  "build",
]);

let failures = 0;

/**
 * Every source file under the searched folders, listed ONCE and read at most
 * once, for all of the checks below.
 *
 * The checks used to run a `grep -r` each, about a dozen walks of the same
 * eighteen thousand files, which took 25 seconds of CPU and too long to run
 * before a push. They now read one index.
 *
 * The list is git's: the tracked files plus the untracked ones that are not
 * ignored. A fresh checkout, which is what CI checks, holds exactly the
 * tracked ones, so CI reads the same files it always did. On a contributor's
 * machine it skips ignored build output (a `.next-e2e` build, a coverage
 * report) that a walk descended into, which was where most of its time went
 * and which is never source. Symbolic links are skipped, as a recursive grep
 * skips them, and so is a tracked file deleted from the working tree.
 */
function listSourceFiles() {
  const listed = execFileSync(
    "git",
    [
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...SRC_GLOBS,
    ],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 }
  );
  const files = [];
  for (const rel of new Set(listed.split("\0").filter(Boolean))) {
    if (rel.split("/").some(segment => EXCLUDED_DIRS.has(segment))) continue;
    let stat;
    try {
      stat = lstatSync(path.join(ROOT, rel));
    } catch {
      continue;
    }
    if (stat.isFile()) files.push(rel);
  }
  return files;
}

const SOURCE_FILES = listSourceFiles();
const contents = new Map();

/** A source file's text, read the first time a check asks for it. */
function textOf(rel) {
  let text = contents.get(rel);
  if (text === undefined) {
    text = readFileSync(path.join(ROOT, rel), "utf8");
    contents.set(rel, text);
  }
  return text;
}

/** The source files under `paths` whose name ends in one of `extensions`. */
function filesUnder(paths, extensions = SOURCE_EXTENSIONS) {
  const prefixes = paths.map(p => `${p}/`);
  return SOURCE_FILES.filter(
    rel =>
      prefixes.some(prefix => rel.startsWith(prefix)) &&
      extensions.some(extension => rel.endsWith(extension))
  );
}

/**
 * The lines matching `pattern`, as `grep -n` printed them: `path:line:text`.
 *
 * A pattern is tried on a file's whole text first, which is quick and can only
 * find MORE than the line-by-line pass (a `\s` there may cross a line break),
 * so a file it rules out has no matching line. Each line of the rest is then
 * tested as grep tested it.
 */
function matchingLines(pattern, files) {
  const whole = new RegExp(pattern);
  const line = new RegExp(pattern);
  const out = [];
  for (const rel of files) {
    const text = textOf(rel);
    if (!whole.test(text)) continue;
    text.split("\n").forEach((content, index) => {
      if (line.test(content)) out.push(`${rel}:${index + 1}:${content}`);
    });
  }
  return out;
}

/** The files with at least one line matching `pattern`, as `grep -l` listed them. */
function filesMatching(pattern, files) {
  const lineRe = new RegExp(pattern);
  return files.filter(rel => {
    const text = textOf(rel);
    return lineRe.test(text) && text.split("\n").some(l => lineRe.test(l));
  });
}

function grep(label, pattern, opts = {}) {
  const {
    include = SOURCE_EXTENSIONS,
    paths = SRC_GLOBS,
    extraFilters = [],
    allowMatches = [],
    lineTest = null,
  } = opts;
  const lines = matchingLines(pattern, filesUnder(paths, include))
    .filter(l => !l.includes("node_modules"))
    .filter(l => !/\/(dist|\.next|\.turbo)\//.test(l))
    .filter(l => extraFilters.every(f => !f.test(l)))
    .filter(l => !allowMatches.some(a => a.test(l)))
    .filter(l => (lineTest ? lineTest(l) : true));
  if (lines.length > 0) {
    failures++;
    console.error(`✗ ${label} (${lines.length} hit(s)):`);
    for (const l of lines.slice(0, 12)) console.error(`    ${l}`);
    if (lines.length > 12) console.error(`    … ${lines.length - 12} more`);
  } else {
    console.log(`✓ ${label}`);
  }
}

// 1. The removed single-module kit entrypoint — comments included, raw zero.
grep("no drizzle-kit/api mentions", "drizzle-kit/api\\b", {
  include: [...SOURCE_EXTENSIONS, ".json"],
});

// 2. Renamed/removed kit symbols.
grep(
  "no renamed kit symbols",
  "pushMySQLSchema|pushSQLiteSchema|upPgSnapshot|generateMySQLDrizzleJson|generateSQLiteDrizzleJson"
);

// 3. getTableColumns is deprecated-but-compiles on v1 — the compiler will
// not catch it, so the gate must.
grep("no getTableColumns", "\\bgetTableColumns\\b");

// 4. The v1-removed relations() API. defineRelations is the v1 surface;
// type-only helpers (AnyRelations, RelationsBuilder, ExtractTablesFromSchema)
// are fine.
// A same-line `import { relations, defineRelations }` must still be caught,
// so parse the import clause instead of allowlisting whole lines.
grep(
  "no relations() imports from drizzle-orm",
  'import [^;]*\\{[^}]*relations[^}]*\\} from "drizzle-orm"',
  {
    lineTest: l => {
      const m = l.match(/import[^;]*\{([^}]*)\}/);
      if (!m) return true;
      return m[1]
        .split(",")
        .map(
          n =>
            n
              .trim()
              .replace(/^type\s+/, "")
              .split(/\s+as\s+/)[0]
        )
        .includes("relations");
    },
  }
);

// 5. The pre-v1 kit result field, kit-only name — nextly source only.
grep("no statementsToExecute in nextly src", "statementsToExecute", {
  paths: ["packages/nextly/src"],
  // The contract test ASSERTS the field's absence — that is the tripwire
  // working, not a legacy usage.
  allowMatches: [/not\.toHaveProperty\("statementsToExecute"\)/],
});

// 6. The wrapper must not re-expose the removed hasDataLoss field.
{
  const wrapper = readFileSync(
    path.join(ROOT, "packages/nextly/src/database/drizzle-kit-lazy.ts"),
    "utf8"
  );
  const hits = wrapper
    .split("\n")
    .map((l, i) => ({ l, n: i + 1 }))
    .filter(({ l }) => /hasDataLoss/.test(l) && !l.trim().startsWith("//"));
  if (hits.length > 0) {
    failures++;
    console.error("✗ drizzle-kit-lazy re-exposes hasDataLoss:");
    for (const { l, n } of hits) console.error(`    ${n}: ${l.trim()}`);
  } else {
    console.log("✓ wrapper does not re-expose hasDataLoss");
  }
}

// 7. Forbidden escape hatches. `drizzle-orm/_relations` still RESOLVES in
// rc.4 — this is a policy grep, not a compile error.
grep(
  "no _relations/_query escape hatches",
  "drizzle-orm/_relations|\\b_query\\b",
  {
    extraFilters: [/\.test\.tsx?:/],
  }
);

// 8. Exact drizzle pins. `keywords` arrays legitimately contain "drizzle".
{
  const pinScript = path.join(ROOT, "scripts/check-drizzle-kit-pin.cjs");
  try {
    execFileSync("node", [pinScript], { cwd: ROOT, stdio: "pipe" });
    console.log("✓ drizzle pins exact (via check-drizzle-kit-pin.cjs)");
  } catch (e) {
    failures++;
    console.error("✗ check-drizzle-kit-pin.cjs failed:");
    console.error(String(e.stdout || e.message).slice(0, 500));
  }
}

// 9. No codegen relations emission under src/domains.
grep(
  "no relations() codegen in domains",
  "import \\{ relations \\}|Relations = relations\\(",
  { paths: ["packages/nextly/src/domains"] }
);

// 10. No positional drizzle() constructors — v1 removed BOTH positional
// forms; the single-arg form silently connects to the WRONG database.
// v1 removed BOTH positional client forms; only `drizzle({ ... })` (or the
// documented connection-string form) is legal. Grep broadly, then JS-filter:
// flag identifier arguments (a client variable) while allowing object form,
// string literals, and url/connection-string variable names. Pure comment
// lines are skipped by content, never by "contains //" (which used to hide
// real hits carrying trailing comments or :// inside strings).
grep(
  "no positional drizzle() constructors",
  "\\bdrizzle(Pg|Mysql|Sqlite)?\\s*\\(",
  {
    lineTest: l => {
      const code = l.replace(/^[^:]+:\d+:/, "");
      if (/^\s*(\/\/|\*|\/\*)/.test(code)) return false; // comment line
      const call = code.match(
        /\bdrizzle(?:Pg|Mysql|Sqlite)?\s*\(\s*([A-Za-z_$][\w$]*|[{"'`)])/
      );
      if (!call) return false;
      const arg = call[1];
      if (
        arg === "{" ||
        arg === '"' ||
        arg === "'" ||
        arg === "`" ||
        arg === ")"
      )
        return false; // object form / string literal / no-arg
      if (/url|connectionstring|dsn/i.test(arg)) return false; // string config var
      return true; // positional client variable
    },
  }
);

// 10b. The same ban, but for MULTILINE constructor calls. Check #10 is
// line-based (grep -n), so `drizzle(\n  client,\n)` — the argument on a later
// line — slips past its same-line regex. Re-scan each candidate file's FULL
// text: in JS `\s` spans newlines, so one regex catches both single- and
// multi-line forms. Same allow-list as #10 (object form, string literal,
// url/dsn variable). Comments are stripped first so a commented example
// doesn't trip the gate.
{
  const files = filesMatching(
    "\\bdrizzle(Pg|Mysql|Sqlite)?\\s*\\(",
    filesUnder(SRC_GLOBS)
  );
  const hits = [];
  for (const rel of files) {
    const code = textOf(rel)
      // Strip block then line comments so `// drizzle(client)` examples and
      // JSDoc snippets are ignored. Over-stripping only risks a false
      // NEGATIVE (a missed hit), never a false failure.
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/([^:])\/\/[^\n]*/g, "$1");
    const callRe =
      /\bdrizzle(?:Pg|Mysql|Sqlite)?\s*\(\s*([A-Za-z_$][\w$]*|[{"'`)])/g;
    let m;
    while ((m = callRe.exec(code)) !== null) {
      const arg = m[1];
      if (
        arg === "{" ||
        arg === '"' ||
        arg === "'" ||
        arg === "`" ||
        arg === ")"
      )
        continue; // object form / string literal / no-arg
      if (/url|connectionstring|dsn/i.test(arg)) continue; // string config var
      hits.push(`${rel}: drizzle(${arg} …)`);
    }
  }
  if (hits.length > 0) {
    failures++;
    console.error(
      `✗ no positional drizzle() constructors — multiline (${hits.length} hit(s)):`
    );
    for (const h of hits.slice(0, 12)) console.error(`    ${h}`);
  } else {
    console.log("✓ no positional drizzle() constructors (multiline scan)");
  }
}

// 11. No literal-Date DDL defaults — `.default(new Date())` bakes a
// boot-time timestamp into the schema, and v1's working differ then emits
// default-drift MODIFYs on every boot (the exact bug normalized to
// CURRENT_TIMESTAMP in this migration).
grep("no .default(new Date()) DDL defaults", "\\.default\\(new Date\\(\\)\\)", {
  paths: ["packages"],
});

// 12. The removed RQB callback filter form. v1 silently IGNORES a function
// passed as `where:` (no enumerable keys → no filter), so `findMany` returns
// every row and assertions pass by luck. Banned in src AND tests. Each
// candidate file is scanned whole, so a filter split across lines is found
// too; what the rule refuses and leaves alone lives, with its test, in
// drizzle-v1-legacy-rules.cjs.
{
  const hits = [];
  for (const rel of filesMatching("where\\s*:", filesUnder(SRC_GLOBS))) {
    const text = textOf(rel);
    for (const line of rqbCallbackFilterLines(text))
      hits.push(`${rel}:${line}`);
  }
  if (hits.length > 0) {
    failures++;
    console.error(`✗ no RQB callback where-filters (${hits.length} hit(s)):`);
    for (const h of hits.slice(0, 12)) console.error(`    ${h}`);
    if (hits.length > 12) console.error(`    … ${hits.length - 12} more`);
  } else {
    console.log("✓ no RQB callback where-filters");
  }
}

// 13. The runtime version constant must equal the scripts-side source of
// truth — two constants that can drift are worse than one.
{
  const { REQUIRED_DRIZZLE_VERSION } = require("./drizzle-version.cjs");
  const ts = readFileSync(
    path.join(ROOT, "packages/nextly/src/database/drizzle-version.ts"),
    "utf8"
  );
  const m = ts.match(/REQUIRED_DRIZZLE_VERSION = "([^"]+)"/);
  if (!m || m[1] !== REQUIRED_DRIZZLE_VERSION) {
    failures++;
    console.error(
      `✗ drizzle-version constants out of sync: scripts=` +
        `${REQUIRED_DRIZZLE_VERSION} ts=${m ? m[1] : "<missing>"}`
    );
  } else {
    console.log("✓ drizzle version constants in sync (scripts ⇄ runtime)");
  }
}

if (failures > 0) {
  console.error(`\ndrizzle v1 legacy gate: ${failures} check(s) FAILED`);
  process.exit(1);
}
console.log("\ndrizzle v1 legacy gate: all checks passed");
