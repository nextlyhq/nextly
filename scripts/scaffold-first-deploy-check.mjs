#!/usr/bin/env node

/**
 * What a scaffolded project's FIRST DEPLOY left behind, checked after its build script ran.
 *
 * The build script of a new project runs each CLI step with `--mode production` and then
 * `next build`. Its exit code says the steps ran; it does not say what they built, or where.
 * This check asks the project itself, through the packages it installed, so every answer comes
 * from the code a user's site runs rather than from a second description of it kept here:
 *
 * - "production mode targets the production database": `.env.development` and
 *   `.env.production` name different databases, and the development one holds no table.
 * - "migrate:status --check exits 0": every migration in the folder, and every plugin's, is
 *   applied to the production database, none failed, none edited.
 * - "the live schema equals the declared schema": `migrate:status --check --schema` compares
 *   every table the project, its plugins and Nextly declare with the production database,
 *   element by element, and exits 0 only when nothing differs.
 * - "every registered plugin is ready": each plugin the configuration registers has no module
 *   pending, failed or unfinished, and a production boot, which refuses a plugin that
 *   `nextly plugins install` has not recorded, completes.
 * - "each collection and Single takes a write and reads it back": through the Direct API, on
 *   that production boot. A collection marked `internal` is written only by its plugin's own
 *   code, inside the work it records, so it is left to the schema comparison above.
 * - "the search index was built last": only where the project ships
 *   `scripts/build-search-index.mjs`, which no start does today.
 *
 * Usage, from the scaffolded project's folder:
 *   node scripts/scaffold-first-deploy-check.mjs --with-plugins | --without-plugins
 *
 * `--with-plugins` is for a start whose configuration registers plugins (Website), and
 * `--without-plugins` for one that registers none (Blank), so a start that silently lost its
 * features, or gained some, fails rather than passing with less to check.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The step a search-index builder is run by, as a project's build script names it. */
export const SEARCH_INDEX_SCRIPT = "scripts/build-search-index.mjs";

/** What a search-index builder's status file may say after a successful build. */
const SEARCH_INDEX_DONE = new Set(["built", "empty"]);

/**
 * Values a plugin's own rules require that its fields' types cannot say, by collection. Each
 * function is given the ids of the entries already written, by collection, and the project's
 * own collections (the configuration's, before plugins add theirs), and returns the fields to
 * write over the ones derived from the types, or null where the project holds nothing the rule
 * could be met with: the collection is then not written, and the check says why. Kept to what
 * a rule of the plugin demands, with the rule named, so a change to the rule fails here naming
 * the collection.
 */
export const PLUGIN_RULES = {
  // Page Builder: a template names a collection of the site's own whose entries it draws, one
  // with a `slug` text field to serve them at. A project with none has nothing to template.
  templates: (_made, ownCollections) => {
    const drawn = ownCollections.find(c =>
      (c.fields ?? []).some(f => f.name === "slug" && f.type === "text")
    );
    return drawn ? { collection: drawn.slug } : null;
  },
  // Forms: a form has at least one field.
  forms: () => ({
    fields: [{ type: "text", name: "name", label: "Name" }],
  }),
  // Forms: a submission holds the values sent, and names the form it was sent to.
  "form-submissions": made => ({
    form: made.forms,
    data: { name: "first deploy" },
  }),
};

/**
 * The value a field of this type takes in the check's entry, or undefined for a type the
 * check does not write (groups, repeaters, blocks, uploads): those hold no value of their own
 * a fixed literal could stand for. `tag` makes text unique per collection and field, since a
 * unique column refuses a repeated value.
 */
export function valueForField(field, tag) {
  const text = tag.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  switch (field.type) {
    case "text":
    case "textarea":
    case "code":
      return text;
    case "email":
      return `${text}@example.com`;
    case "number":
      return 1;
    case "checkbox":
      return true;
    case "date":
      return "2026-01-02T03:04:05.000Z";
    case "select":
    case "radio": {
      const first = field.options?.[0];
      const value =
        first !== null && typeof first === "object" ? first.value : first;
      if (value === undefined) return undefined;
      return field.hasMany ? [value] : value;
    }
    case "json":
      return {};
    default:
      return undefined;
  }
}

/**
 * The collections in an order that writes each one after the collections its required
 * relationships point at, so their ids are there to name. A cycle keeps the configured order
 * for what is left.
 */
export function writeOrder(collections) {
  const slugs = new Set(collections.map(c => c.slug));
  const targets = c =>
    (c.fields ?? [])
      .filter(
        f =>
          f.type === "relationship" &&
          typeof f.relationTo === "string" &&
          slugs.has(f.relationTo) &&
          f.relationTo !== c.slug
      )
      .map(f => f.relationTo);
  const ordered = [];
  const placed = new Set();
  let left = [...collections];
  while (left.length > 0) {
    const ready = left.filter(c => targets(c).every(t => placed.has(t)));
    const next = ready.length > 0 ? ready : left.slice(0, 1);
    for (const c of next) {
      ordered.push(c);
      placed.add(c.slug);
    }
    left = left.filter(c => !placed.has(c.slug));
  }
  return ordered;
}

/**
 * The data the check writes to a collection: each required field's value by its type, each
 * relationship to a collection already written given that entry, then the plugin's rules; or
 * null where a rule finds nothing in the project to meet it with.
 */
export function entryFor(collection, made, ownCollections = []) {
  const data = {};
  for (const field of collection.fields ?? []) {
    if (!field.name) continue;
    if (field.type === "relationship" && typeof field.relationTo === "string") {
      if (made[field.relationTo] !== undefined)
        data[field.name] = made[field.relationTo];
      continue;
    }
    if (!field.required) continue;
    const value = valueForField(
      field,
      `first-deploy-${collection.slug}-${field.name}`
    );
    if (value !== undefined) data[field.name] = value;
  }
  const rule = PLUGIN_RULES[collection.slug];
  if (!rule) return data;
  const ruled = rule(made, ownCollections);
  return ruled === null ? null : { ...data, ...ruled };
}

/**
 * One value as stored and read back, so a date string and a Date compare by instant and a
 * related entry read as an object compares by its id.
 */
function comparable(value) {
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
  )
    return JSON.stringify(new Date(value).toISOString());
  if (value !== null && typeof value === "object" && "id" in value)
    return JSON.stringify(value.id);
  return JSON.stringify(value);
}

/** The fields of `written` that `read` does not hold as written, named with both values. */
export function readBackDifferences(written, read) {
  const differences = [];
  for (const [name, value] of Object.entries(written)) {
    const got = read?.[name];
    const same =
      value !== null && typeof value === "object" && !Array.isArray(value)
        ? JSON.stringify(sortedKeys(value)) === JSON.stringify(sortedKeys(got))
        : comparable(value) === comparable(got);
    if (!same)
      differences.push(
        `${name}: wrote ${JSON.stringify(value)}, read ${JSON.stringify(got)}`
      );
  }
  return differences;
}

function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map(key => [key, sortedKeys(value[key])])
  );
}

/**
 * What is wrong with a project's search index after its build, or nothing where the project
 * ships no search-index builder. The builder must be the build script's last step, and leave a
 * status file saying the index was built, or that there was nothing to index; a built index
 * must be there.
 */
export function searchIndexProblems(projectDir) {
  if (!existsSync(path.join(projectDir, SEARCH_INDEX_SCRIPT))) return null;
  const problems = [];
  const build =
    JSON.parse(readFileSync(path.join(projectDir, "package.json"), "utf8"))
      .scripts?.build ?? "";
  const last = build.split("&&").at(-1)?.trim() ?? "";
  if (!last.includes(SEARCH_INDEX_SCRIPT))
    problems.push(
      `the build script's last step is "${last}", not ${SEARCH_INDEX_SCRIPT}`
    );
  const statusFile = path.join(projectDir, "public/search-status.json");
  let state;
  try {
    state = JSON.parse(readFileSync(statusFile, "utf8")).state;
  } catch {
    problems.push("public/search-status.json was not written");
  }
  if (state !== undefined && !SEARCH_INDEX_DONE.has(state))
    problems.push(`public/search-status.json says "${state}"`);
  if (state === "built") {
    const index = path.join(projectDir, "public/pagefind");
    const files =
      existsSync(index) && statSync(index).isDirectory()
        ? readdirSync(index)
        : [];
    if (!files.includes("pagefind.js"))
      problems.push("the index says built, and public/pagefind has no pagefind.js");
  }
  return problems;
}

// --- Running against a project -------------------------------------------------------------

/** A module a package of the project exports, imported as the project's own code imports it. */
async function fromProject(projectDir, name, subpath = ".") {
  const dir = path.join(projectDir, "node_modules", name);
  const manifest = JSON.parse(
    readFileSync(path.join(dir, "package.json"), "utf8")
  );
  let target = manifest.exports?.[subpath];
  while (target !== null && typeof target === "object")
    target = target.import ?? target.default;
  if (typeof target !== "string")
    throw new Error(`${name} exports no "${subpath}" to import`);
  return import(pathToFileURL(path.join(dir, target)).href);
}

/** The environment a mode reads, as Next.js reads it for that mode: its files over `.env`. */
function environmentOf(projectDir, mode) {
  const require = createRequire(path.join(projectDir, "package.json"));
  const nextEnv = createRequire(require.resolve("next/package.json"))(
    "@next/env"
  );
  const quiet = { info() {}, error() {} };
  const { combinedEnv } = nextEnv.loadEnvConfig(
    projectDir,
    mode === "development",
    quiet,
    true
  );
  return combinedEnv;
}

/** Runs the project's `nextly` with these arguments, as its build script runs it. */
function nextly(projectDir, args) {
  const env = { ...process.env, NEXTLY_TELEMETRY_DISABLED: "1" };
  delete env.NODE_ENV;
  return spawnSync(
    path.join(projectDir, "node_modules", ".bin", "nextly"),
    args,
    { cwd: projectDir, env, encoding: "utf8", shell: process.platform === "win32" }
  );
}

/** The database's tables, through Nextly's own adapter opened read-only, or none for no file. */
async function tablesOf(projectDir, url) {
  if (url.startsWith("file:")) {
    const file = path.resolve(projectDir, url.slice("file:".length));
    if (!existsSync(file)) return [];
  }
  const { createAdapter, detectDialectFromUrl } = {
    ...(await fromProject(projectDir, "nextly", "./database")),
    ...(await fromProject(projectDir, "nextly", "./cli/utils")),
  };
  const previous = process.cwd();
  process.chdir(projectDir);
  try {
    const adapter = await createAdapter({
      type: detectDialectFromUrl(url),
      url,
      readOnly: true,
    });
    try {
      return await adapter.listTables();
    } finally {
      await adapter.disconnect?.();
    }
  } finally {
    process.chdir(previous);
  }
}

/** Each check by its name, in order; a failure is the list of what it found. */
async function runChecks(projectDir, { withPlugins }) {
  const results = [];
  const record = (name, problems) => {
    results.push({ name, problems });
    const mark = problems.length === 0 ? "ok  " : "FAIL";
    console.log(`${mark} ${name}`);
    for (const problem of problems) console.log(`       ${problem}`);
  };

  // Production mode.
  const development = environmentOf(projectDir, "development").DATABASE_URL;
  const production = environmentOf(projectDir, "production").DATABASE_URL;
  {
    const problems = [];
    if (!development || !production)
      problems.push(".env.development and .env.production must each name DATABASE_URL");
    else if (development === production)
      problems.push("development and production name the same database");
    else {
      const devTables = await tablesOf(projectDir, development);
      if (devTables.length > 0)
        problems.push(
          `the development database holds ${devTables.length} tables: ${devTables.slice(0, 10).join(", ")}`
        );
      const prodTables = await tablesOf(projectDir, production);
      if (!prodTables.includes("nextly_schema_events"))
        problems.push("the production database has no nextly_schema_events: nextly migrate never ran there");
    }
    record("production mode targets the production database", problems);
  }

  // The ledger, then the structure.
  const status = nextly(projectDir, ["migrate:status", "--check", "--mode", "production"]);
  record(
    "migrate:status --check exits 0",
    status.status === 0 ? [] : [`exited ${status.status}`, ...tail(status)]
  );
  const schema = nextly(projectDir, [
    "migrate:status",
    "--check",
    "--schema",
    "--mode",
    "production",
  ]);
  record(
    "the live schema equals the declared schema",
    schema.status === 0 ? [] : [`exited ${schema.status}`, ...tail(schema)]
  );

  // The configuration as the project's own CLI loads it, plugins folded in.
  const { loadConfig } = await fromProject(projectDir, "nextly", "./cli/utils");
  const loaded = await loadConfig({ cwd: projectDir, missing: "refuse" });
  const plugins = (loaded.config.plugins ?? []).map(p => p.name);
  const collections = loaded.config.collections ?? [];
  const writable = collections.filter(c => c.internal !== true);
  const singles = loaded.config.singles ?? [];
  console.log(
    `     configuration: ${plugins.length} plugins, ${collections.length} collections, ${singles.length} Singles`
  );

  // Plugins: modules applied, then the production boot's install gate.
  const pluginProblems = [];
  if (withPlugins && plugins.length === 0)
    pluginProblems.push("this start should register plugins, and the configuration registers none");
  if (!withPlugins && plugins.length > 0)
    pluginProblems.push(`this start should register no plugin, and the configuration registers ${plugins.join(", ")}`);
  for (const name of plugins) {
    const run = nextly(projectDir, [
      "migrate:status",
      "--plugin",
      name,
      "--json",
      "--mode",
      "production",
    ]);
    let summary;
    try {
      summary = JSON.parse(run.stdout).summary;
    } catch {
      pluginProblems.push(`${name}: migrate:status --plugin gave no report (exit ${run.status})`);
      continue;
    }
    for (const key of ["pending", "failed", "unfinished"])
      if (summary[key] !== 0) pluginProblems.push(`${name}: ${summary[key]} ${key} modules`);
  }

  // The production boot, in the environment `next start` gives it. Set after the files are
  // read: `@next/env` puts the environment back as it found it before each read, and a
  // development boot warns of a plugin not installed where a production boot refuses it.
  Object.assign(process.env, environmentOf(projectDir, "production"));
  process.env.NODE_ENV = "production";
  const previous = process.cwd();
  process.chdir(projectDir);
  let runtime;
  try {
    const { getNextly } = await fromProject(projectDir, "nextly");
    runtime = await getNextly({ config: loaded.appConfig });
  } catch (error) {
    pluginProblems.push(`the production boot refused: ${messageOf(error)}`);
  }
  record("every registered plugin is ready", pluginProblems);

  // The Direct API, on that boot.
  const writeProblems = [];
  if (withPlugins && writable.length === 0)
    writeProblems.push("this start declares no collection to write");
  if (runtime) {
    const made = {};
    for (const collection of writeOrder(writable)) {
      const data = entryFor(collection, made, loaded.appConfig.collections ?? []);
      if (data === null) {
        console.log(`     ${collection.slug}: not written, nothing in this project meets its plugin's rule`);
        continue;
      }
      try {
        const created = await runtime.create({
          collection: collection.slug,
          data,
          overrideAccess: true,
        });
        made[collection.slug] = created.item.id;
        const read = await runtime.findByID({
          collection: collection.slug,
          id: created.item.id,
          depth: 0,
          overrideAccess: true,
        });
        for (const difference of readBackDifferences(data, read))
          writeProblems.push(`${collection.slug}: ${difference}`);
      } catch (error) {
        writeProblems.push(`${collection.slug}: ${messageOf(error)}`);
      }
    }
    // A Single's first read writes its default document; the second reads that one back
    // without writing. Updating a Single's fields is refused by plugins whose Singles are
    // changed only from their own screens, so the default document is the write every
    // Single takes.
    for (const single of singles) {
      try {
        const written = await runtime.findSingle({ slug: single.slug, overrideAccess: true });
        const read = await runtime.findSingle({
          slug: single.slug,
          overrideAccess: true,
          createIfMissing: false,
        });
        if (read === null) writeProblems.push(`${single.slug}: its default document was not stored`);
        else if (read.id !== written.id)
          writeProblems.push(`${single.slug}: wrote ${written.id}, read ${read.id}`);
      } catch (error) {
        writeProblems.push(`${single.slug}: ${messageOf(error)}`);
      }
    }
    console.log(
      `     wrote and read ${Object.keys(made).length} collection entries and ${singles.length} Singles; ${collections.length - writable.length} internal collections left to the schema comparison`
    );
  } else {
    writeProblems.push("no production boot to write through");
  }
  process.chdir(previous);
  record("each collection and Single takes a write and reads it back", writeProblems);

  const search = searchIndexProblems(projectDir);
  if (search === null)
    console.log(`     no ${SEARCH_INDEX_SCRIPT} in this project: no search index to check`);
  else record("the search index was built last", search);

  return results;
}

function tail(run) {
  return `${run.stdout ?? ""}\n${run.stderr ?? ""}`
    .trim()
    .split("\n")
    .slice(-40);
}

function messageOf(error) {
  // A NextlyError carries what a validation refused in `publicData`.
  const detail = error?.publicData ?? error?.data;
  const data = detail ? ` ${JSON.stringify(detail)}` : "";
  return `${error?.code ? `${error.code}: ` : ""}${error?.message ?? String(error)}${data}`;
}

async function main(argv) {
  const withPlugins = argv.includes("--with-plugins");
  const withoutPlugins = argv.includes("--without-plugins");
  if (withPlugins === withoutPlugins) {
    console.error("usage: scaffold-first-deploy-check.mjs --with-plugins | --without-plugins");
    return 2;
  }
  const results = await runChecks(process.cwd(), { withPlugins });
  const failed = results.filter(r => r.problems.length > 0);
  console.log(
    failed.length === 0
      ? `\nfirst deploy: all ${results.length} checks passed`
      : `\nfirst deploy: ${failed.length} of ${results.length} checks failed`
  );
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  // The runtime keeps its pool open, so the process ends on the verdict.
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      console.error(error);
      process.exit(1);
    }
  );
}
