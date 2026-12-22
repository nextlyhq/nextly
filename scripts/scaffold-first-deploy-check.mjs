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
 * - "the live schema equals the declared schema": `migrate:status --schema --check` compares
 *   every table the project, its plugins and Nextly declare with the production database,
 *   element by element, and exits 0 only when nothing differs; each difference it names in its
 *   `--json` document is listed (`statusProblems`).
 * - "every registered plugin is ready": the configuration registers exactly the expected
 *   plugins; `migrate:status --plugin <name> --check` exits 0 for each, so none of its modules
 *   is pending, failed, unfinished or edited since it was applied; and a production boot,
 *   which refuses a plugin that `nextly plugins install` has not recorded, completes.
 * - "each collection and Single takes a write and reads it back": through the Direct API, on
 *   that production boot, comparing every field written with the value read back. A
 *   collection marked `internal` is written only by its plugin's own code, inside the work it
 *   records, and one its plugin has retired takes no write at all (`RETIRED_COLLECTIONS`):
 *   both are left to the schema comparison above.
 * - "the search index was built last": only where the project ships
 *   `scripts/build-search-index.mjs`, which no start does today.
 *
 * Usage, from the scaffolded project's folder:
 *   node scripts/scaffold-first-deploy-check.mjs --plugins <name,name,...> | --plugins none
 *
 * `--plugins` names exactly the plugins the start's configuration must register (Website's
 * default features), or `none` (Blank). The expectation is the caller's, kept apart from the
 * scaffold it judges, so a start that silently lost one feature, or gained one, fails rather
 * than passing with less to check.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** The step a search-index builder is run by, as a project's build script names it. */
export const SEARCH_INDEX_SCRIPT = "scripts/build-search-index.mjs";

/**
 * A build step that runs the search-index builder: `node` given the script, as a project's build
 * script runs it, with nothing before it. A step that only names the script (`echo ...`) does
 * not run it.
 */
const RUNS_SEARCH_INDEX = new RegExp(
  `^node\\s+(?:\\./)?${SEARCH_INDEX_SCRIPT.replaceAll(".", "\\.")}(?:\\s|$)`
);

/** What a search-index builder's status file may say after a successful build. */
const SEARCH_INDEX_DONE = new Set(["built", "empty"]);

/**
 * Values a plugin's own rules require that its fields' types cannot say, by collection, with the
 * plugin that owns the collection. Each `values` function is given the ids of the entries
 * already written, by collection, and the project's own collections (the configuration's,
 * before plugins add theirs), and returns the fields to write over the ones derived from the
 * types, or null where the project holds nothing the rule could be met with: the collection is
 * then not written, and the check says why. Kept to what a rule of the plugin demands, with the
 * rule named, so a change to the rule fails here naming the collection. Where the owning plugin
 * is registered and the collection is not there, the check fails (`missingRuleCollections`), so
 * a renamed collection cannot drop out of it unseen.
 */
export const PLUGIN_RULES = {
  // Page Builder: a template names a collection of the site's own whose entries it draws, one
  // with a `slug` text field to serve them at. A project with none has nothing to template.
  templates: {
    plugin: "@nextlyhq/plugin-page-builder",
    values: (_made, ownCollections) => {
      const drawn = ownCollections.find(c =>
        (c.fields ?? []).some(f => f.name === "slug" && f.type === "text")
      );
      return drawn ? { collection: drawn.slug } : null;
    },
  },
  // Forms: a form has at least one field.
  forms: {
    plugin: "@nextlyhq/plugin-form-builder",
    values: () => ({ fields: [{ type: "text", name: "name", label: "Name" }] }),
  },
  // Forms: a submission holds the values sent, and names the form it was sent to.
  "form-submissions": {
    plugin: "@nextlyhq/plugin-form-builder",
    values: made => ({ form: made.forms, data: { name: "first deploy" } }),
  },
};

/**
 * Each rule whose plugin the project registers and whose collection it does not have, named:
 * a rule kept for a collection that was renamed or removed would otherwise stop applying with
 * nothing to say so.
 */
export function missingRuleCollections(plugins, collections) {
  const slugs = new Set(collections.map(c => c.slug));
  return Object.entries({ ...PLUGIN_RULES, ...RETIRED_COLLECTIONS })
    .filter(([slug, rule]) => plugins.includes(rule.plugin) && !slugs.has(slug))
    .map(
      ([slug, rule]) =>
        `${rule.plugin} is registered and has no collection "${slug}", which this check holds a rule for`
    );
}

/**
 * Collections their plugin keeps declared as storage only and answers no write for, by
 * collection, with the plugin and why. Each one's table is still compared with its declaration
 * by the schema check; the write check leaves it out and says so, since a write is refused by
 * design. Where the plugin is registered and the collection is gone, the check fails
 * (`missingRuleCollections`), so an entry is taken out once its plugin stops declaring it.
 */
export const RETIRED_COLLECTIONS = {
  // Page Builder: once the header & footer sets are carried over to each page's own header and
  // footer, `layouts` is kept as storage for the carry-over, and every write to it is answered
  // "not found" (`header-footer-sets-retired`).
  layouts: {
    plugin: "@nextlyhq/plugin-page-builder",
    why: "the header & footer sets are retired: the collection takes no write",
  },
};

/**
 * The collections the write check writes, and those it leaves to the schema comparison: the
 * ones marked `internal`, written only by their plugin's own code, and the ones their plugin
 * has retired (`RETIRED_COLLECTIONS`).
 */
export function collectionsToWrite(collections) {
  const retired = collections.filter(c =>
    Object.hasOwn(RETIRED_COLLECTIONS, c.slug)
  );
  const internal = collections.filter(
    c => c.internal === true && !retired.includes(c)
  );
  const writable = collections.filter(
    c => !internal.includes(c) && !retired.includes(c)
  );
  return { writable, internal, retired };
}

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
  const data = Object.fromEntries(
    (collection.fields ?? [])
      .map(field => [field.name, derivedValue(collection.slug, field, made)])
      .filter(([name, value]) => name && value !== undefined)
  );
  const rule = PLUGIN_RULES[collection.slug];
  if (!rule) return data;
  const ruled = rule.values(made, ownCollections);
  return ruled === null ? null : { ...data, ...ruled };
}

/**
 * A field's value in the check's entry: a relationship names the entry written for its target,
 * where there is one; another field is written only where required, by its type.
 */
function derivedValue(slug, field, made) {
  if (field.type === "relationship" && typeof field.relationTo === "string")
    return made[field.relationTo];
  if (!field.required) return undefined;
  return valueForField(field, `first-deploy-${slug}-${field.name}`);
}

/**
 * A value as the comparison sees it: a date by its instant, an object's keys in order at every
 * depth, since a database may return a JSON value's keys in another order (PostgreSQL's
 * `jsonb` does), and a related entry read as an object by its id where an id was written.
 */
function comparable(value, written) {
  if (value instanceof Date) return value.toISOString();
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
  )
    return new Date(value).toISOString();
  if (Array.isArray(value))
    return value.map((item, at) => comparable(item, written?.[at]));
  if (value !== null && typeof value === "object") {
    if (typeof written !== "object" && "id" in value) return value.id;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map(key => [key, comparable(value[key], written?.[key])])
    );
  }
  return value;
}

/** The fields of `written` that `read` does not hold as written, named with both values. */
export function readBackDifferences(written, read) {
  const differences = [];
  for (const [name, value] of Object.entries(written)) {
    const got = read?.[name];
    if (
      JSON.stringify(comparable(value)) !==
      JSON.stringify(comparable(got, value))
    )
      differences.push(
        `${name}: wrote ${JSON.stringify(value)}, read ${JSON.stringify(got)}`
      );
  }
  return differences;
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
  if (!RUNS_SEARCH_INDEX.test(last))
    problems.push(
      `the build script's last step is "${last}", not ${SEARCH_INDEX_SCRIPT}`
    );
  const statusFile = path.join(projectDir, "public/search-status.json");
  let status;
  try {
    status = JSON.parse(readFileSync(statusFile, "utf8"));
  } catch {
    problems.push("public/search-status.json was not written");
  }
  // A status file that names no state says nothing about the index, so it passes nothing.
  const state = status?.state;
  if (status !== undefined && !SEARCH_INDEX_DONE.has(state))
    problems.push(
      state === undefined
        ? "public/search-status.json names no state"
        : `public/search-status.json says "${state}"`
    );
  if (state === "built") {
    const index = path.join(projectDir, "public/pagefind");
    const files =
      existsSync(index) && statSync(index).isDirectory()
        ? readdirSync(index)
        : [];
    if (!files.includes("pagefind.js"))
      problems.push(
        "the index says built, and public/pagefind has no pagefind.js"
      );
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
    {
      cwd: projectDir,
      env,
      encoding: "utf8",
      shell: process.platform === "win32",
    }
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

/** Prints a check's verdict and what it found, and returns it for the summary. */
function record(name, problems) {
  const mark = problems.length === 0 ? "ok  " : "FAIL";
  console.log(`${mark} ${name}`);
  for (const problem of problems) console.log(`       ${problem}`);
  return { name, problems };
}

/** A line of context under the verdicts. */
function note(line) {
  console.log(`     ${line}`);
}

/**
 * The development and production databases differ, the development one holds no table, and
 * the production one holds the ledger `nextly migrate` writes.
 */
async function productionModeProblems(projectDir) {
  const development = environmentOf(projectDir, "development").DATABASE_URL;
  const production = environmentOf(projectDir, "production").DATABASE_URL;
  if (!development || !production)
    return [".env.development and .env.production must each name DATABASE_URL"];
  if (development === production)
    return ["development and production name the same database"];
  const problems = [];
  const devTables = await tablesOf(projectDir, development);
  if (devTables.length > 0)
    problems.push(
      `the development database holds ${devTables.length} tables: ${devTables.slice(0, 10).join(", ")}`
    );
  const prodTables = await tablesOf(projectDir, production);
  if (!prodTables.includes("nextly_schema_events"))
    problems.push(
      "the production database has no nextly_schema_events: nextly migrate never ran there"
    );
  return problems;
}

/** A `nextly` command's verdict: nothing where it exits 0, else its exit and its last lines. */
function commandProblems(projectDir, args) {
  const run = nextly(projectDir, [...args, "--mode", "production"]);
  return run.status === 0 ? [] : [`exited ${run.status}`, ...tail(run)];
}

/**
 * What a `migrate:status --check --json` run found, read from its document rather than its log:
 * with `--schema`, each table that differs from the declared schema, as `+`, `-` or `?` and what
 * differs; and each migration, or plugin module, out of step. The log can bury those lines (on
 * SQLite the core upgrade's plan warns about every table it leaves alone), and the document names
 * them alone. Where the command exits 0 nothing is wrong; where it prints no document, its exit
 * and last lines say why.
 */
export function statusProblems(run) {
  if (run.status === 0) return [];
  let document;
  try {
    document = JSON.parse(run.stdout);
  } catch {
    return [`exited ${run.status}`, ...tail(run)];
  }
  const differences = (document.schema?.differences ?? []).map(
    d => `${d.kind} ${d.detail}`
  );
  const outOfStep = (document.outOfStep ?? []).map(
    m => `${m.filename}: ${m.reason}`
  );
  const named = [...differences, ...outOfStep];
  if (named.length > 0) return [`exited ${run.status}`, ...named];
  // A run that could not tell says why in its document; one that names nothing, in its log.
  return typeof document.error === "string"
    ? [`exited ${run.status}`, document.error]
    : [`exited ${run.status}`, "and named nothing that differs", ...tail(run)];
}

/**
 * Where the plugins the configuration registers are not exactly the ones expected: each
 * expected one missing, and each registered one not expected, by name.
 */
export function pluginSetProblems(expected, registered) {
  const missing = expected.filter(name => !registered.includes(name));
  const extra = registered.filter(name => !expected.includes(name));
  return [
    ...missing.map(name => `${name} is expected and not registered`),
    ...extra.map(name => `${name} is registered and not expected`),
  ];
}

/**
 * Whether the start registers exactly the expected plugins, and each registered one's modules
 * stand as `migrate:status --plugin <name> --check` judges them: none pending, failed,
 * unfinished, or edited since it was applied.
 */
function pluginProblems(projectDir, plugins, expected) {
  const problems = pluginSetProblems(expected, plugins);
  for (const name of plugins) {
    const run = nextly(projectDir, [
      ...["migrate:status", "--plugin", name, "--check", "--json"],
      ...["--mode", "production"],
    ]);
    problems.push(...statusProblems(run).map(problem => `${name}: ${problem}`));
  }
  return problems;
}

/**
 * The runtime, booted as `next start` boots it: the production environment, read from the
 * project's files, and NODE_ENV set after they are read, since `@next/env` puts the
 * environment back as it found it before each read. A development boot warns of a plugin not
 * installed where a production boot refuses it.
 */
async function productionBoot(projectDir, appConfig) {
  Object.assign(process.env, environmentOf(projectDir, "production"));
  process.env.NODE_ENV = "production";
  const { getNextly } = await fromProject(projectDir, "nextly");
  return getNextly({ config: appConfig });
}

/** Writes the check's entry to a collection and reads it back; returns what differs. */
async function collectionRoundTrip(runtime, collection, data, made) {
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
  return readBackDifferences(data, read).map(d => `${collection.slug}: ${d}`);
}

/**
 * A checkbox's value as stored: the read that creates a Single's default document can answer
 * with SQLite's stored `1` or `0` where a later read answers `true` or `false`, the same stored
 * value in two shapes. Any other value is left as it is, so a changed value still differs.
 */
function asStoredValue(field, value) {
  if (field.type !== "checkbox") return value;
  if (value === 1) return true;
  if (value === 0) return false;
  return value;
}

/**
 * What differs between a Single's default document as its first read wrote it and as a second
 * read finds it: that it was stored at all, that it is the same document, and each of the
 * Single's own fields the first read returned, compared as a collection's read-back is.
 */
export function singleDifferences(single, written, read) {
  if (read === null)
    return [`${single.slug}: its default document was not stored`];
  if (read.id !== written.id)
    return [`${single.slug}: wrote ${written.id}, read ${read.id}`];
  const fields = (single.fields ?? []).filter(
    field => field.name && field.name in written
  );
  const stored = (document, field) =>
    asStoredValue(field, document[field.name]);
  return readBackDifferences(
    Object.fromEntries(
      fields.map(field => [field.name, stored(written, field)])
    ),
    Object.fromEntries(fields.map(field => [field.name, stored(read, field)]))
  ).map(d => `${single.slug}: ${d}`);
}

/**
 * A Single's first read writes its default document; the second reads that one back without
 * writing. Updating a Single's fields is refused by plugins whose Singles are changed only from
 * their own screens, so the default document is the write every Single takes.
 */
async function singleRoundTrip(runtime, single) {
  // Both reads at depth 0, so a relationship compares by the id stored rather than by the
  // related document as it reads at that moment.
  const written = await runtime.findSingle({
    slug: single.slug,
    depth: 0,
    overrideAccess: true,
  });
  const read = await runtime.findSingle({
    slug: single.slug,
    depth: 0,
    overrideAccess: true,
    createIfMissing: false,
  });
  return singleDifferences(single, written, read);
}

/** Each collection and Single written through the Direct API and read back. */
async function directApiProblems(runtime, loaded, expected) {
  const collections = loaded.config.collections ?? [];
  const { writable, internal, retired } = collectionsToWrite(collections);
  for (const collection of retired)
    note(
      `${collection.slug}: not written, ${RETIRED_COLLECTIONS[collection.slug].why}`
    );
  const singles = loaded.config.singles ?? [];
  const problems = missingRuleCollections(
    (loaded.config.plugins ?? []).map(p => p.name),
    collections
  );
  if (expected.length > 0 && writable.length === 0)
    problems.push("this start declares no collection to write");
  const made = {};
  for (const collection of writeOrder(writable)) {
    const data = entryFor(collection, made, loaded.appConfig.collections ?? []);
    if (data === null) {
      note(
        `${collection.slug}: not written, nothing in this project meets its plugin's rule`
      );
      continue;
    }
    try {
      problems.push(
        ...(await collectionRoundTrip(runtime, collection, data, made))
      );
    } catch (error) {
      problems.push(`${collection.slug}: ${messageOf(error)}`);
    }
  }
  for (const single of singles) {
    try {
      problems.push(...(await singleRoundTrip(runtime, single)));
    } catch (error) {
      problems.push(`${single.slug}: ${messageOf(error)}`);
    }
  }
  note(
    `wrote and read ${Object.keys(made).length} collection entries and ${singles.length} Singles; ${internal.length} internal and ${retired.length} retired collections left to the schema comparison`
  );
  return problems;
}

/** Each check by its name, in order; a failure is the list of what it found. */
async function runChecks(projectDir, { expected }) {
  const results = [
    record(
      "production mode targets the production database",
      await productionModeProblems(projectDir)
    ),
    // The ledger, then the structure.
    record(
      "migrate:status --check exits 0",
      commandProblems(projectDir, ["migrate:status", "--check"])
    ),
    record(
      "the live schema equals the declared schema",
      statusProblems(
        nextly(projectDir, [
          ...["migrate:status", "--schema", "--check", "--json"],
          ...["--mode", "production"],
        ])
      )
    ),
  ];

  // The configuration as the project's own CLI loads it, plugins folded in.
  const { loadConfig } = await fromProject(projectDir, "nextly", "./cli/utils");
  const loaded = await loadConfig({ cwd: projectDir, missing: "refuse" });
  const plugins = (loaded.config.plugins ?? []).map(p => p.name);
  note(
    `configuration: ${plugins.length} plugins, ${loaded.config.collections?.length ?? 0} collections, ${loaded.config.singles?.length ?? 0} Singles`
  );

  const ready = pluginProblems(projectDir, plugins, expected);
  const previous = process.cwd();
  process.chdir(projectDir);
  let runtime;
  try {
    runtime = await productionBoot(projectDir, loaded.appConfig);
  } catch (error) {
    ready.push(`the production boot refused: ${messageOf(error)}`);
  }
  results.push(record("every registered plugin is ready", ready));
  results.push(
    record(
      "each collection and Single takes a write and reads it back",
      runtime
        ? await directApiProblems(runtime, loaded, expected)
        : ["no production boot to write through"]
    )
  );
  process.chdir(previous);

  const search = searchIndexProblems(projectDir);
  if (search === null)
    note(`no ${SEARCH_INDEX_SCRIPT} in this project: no search index to check`);
  else results.push(record("the search index was built last", search));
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

/** The expected plugins from `--plugins <name,name,...>`, `[]` for `none`, or null for neither. */
export function expectedPlugins(argv) {
  const at = argv.indexOf("--plugins");
  const value = at === -1 ? undefined : argv[at + 1];
  if (value === undefined || value === "") return null;
  if (value === "none") return [];
  return value.split(",").filter(Boolean);
}

async function main(argv) {
  const expected = expectedPlugins(argv);
  if (expected === null) {
    console.error(
      "usage: scaffold-first-deploy-check.mjs --plugins <name,name,...> | --plugins none"
    );
    return 2;
  }
  const results = await runChecks(process.cwd(), { expected });
  const failed = results.filter(r => r.problems.length > 0);
  console.log(
    failed.length === 0
      ? `\nfirst deploy: all ${results.length} checks passed`
      : `\nfirst deploy: ${failed.length} of ${results.length} checks failed`
  );
  return failed.length === 0 ? 0 : 1;
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  // The runtime keeps its pool open, so the process ends on the verdict.
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    error => {
      console.error(error);
      process.exit(1);
    }
  );
}
