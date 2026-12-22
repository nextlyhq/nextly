/**
 * What a Builder save the process left part-way wrote, read from its record and its migration folder:
 * which files are the save's, the snapshots beside them, the tables they change, and the entity as a
 * definition's text holds it. Nothing here writes: the settle that acts on it is `settle-left-save`.
 *
 * @module domains/schema/builder-save/left-save-files
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  parseUiSchema,
  type UiSchemaEntity,
  type UiSchemaManifest,
} from "../../../schemas/_zod/ui-schema";
import type { AddressKind } from "../../../shared/address-rule";
import { retargetName } from "../../field-groups/migration/manifest";
import { SchemaEventsRepository } from "../events/schema-events-repository";
import { snapshotsEquivalent } from "../migrate/drift-reconcile";
import { splitSqlStatements } from "../migrate/split-sql";
import { parseSqlSections } from "../migrate/sql-sections";
import { tablesChangedIn } from "../migrate/statement-targets";
import { parseEntityHeaders } from "../migrate-create/entity-headers";
import { formatTimestamp } from "../migrate-create/format-file";
import {
  EMPTY_SNAPSHOT,
  parseSnapshotFile,
  snapshotPathOf,
} from "../migrate-create/snapshot-io";
import type { NextlySchemaSnapshot } from "../pipeline/diff/types";
import { collectionOwnTables } from "../services/field-column-descriptor";
import { uiToMinimal } from "../ui-schema/merge";

import { saveKindOf } from "./collection-save";
import type { LeftSave } from "./save-in-progress";

/** Where a left save's files are read: the database whose ledger records them, and their folder. */
interface SaveFolder {
  adapter: DrizzleAdapter;
  /** Absolute path to `db.migrationsDir`. */
  migrationsDir: string;
}

/** The entity `record` saved, as `manifest` holds it, or null where it holds none. */
export function definedIn(
  manifest: UiSchemaManifest,
  record: LeftSave
): UiSchemaEntity | null {
  const list = manifest[saveKindOf(record.kind).manifest] as
    | readonly UiSchemaEntity[]
    | undefined;
  return list?.find(entity => entity.slug === record.slug) ?? null;
}

/** The entity of `kind` and `slug` a definition's text holds, or null where it holds none or cannot be read. */
export function definedEntity(
  text: string | null | undefined,
  kind: AddressKind,
  slug: string
): UiSchemaEntity | null {
  if (text === null || text === undefined) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = parseUiSchema(json);
  if (!parsed.success) return null;
  const list: readonly UiSchemaEntity[] =
    parsed.data[saveKindOf(kind).manifest];
  return list.find(entity => entity.slug === slug) ?? null;
}

/**
 * The save's files: those its record names, and any the folder holds that it wrote after the
 * record last learned a name. Such a file has no ledger row, is named for a moment at or after the
 * save started, and either names the entity in its header or changes one of its tables (a delete's
 * file cannot name an entity the definition no longer holds).
 */
export async function filesOfSave(
  deps: SaveFolder,
  record: LeftSave
): Promise<{ files: string[]; unclear: string[] }> {
  const named = new Set(record.files ?? []);
  const unclear: string[] = [];
  const present = await sqlFilesIn(deps.migrationsDir);
  const isOfSave = laterFileOfSave(deps, record);
  for (const name of present) {
    if (named.has(name)) continue;
    const verdict = await isOfSave(name);
    if (verdict === "save") named.add(name);
    else if (verdict === "unclear") unclear.push(name);
  }
  // Only the files still there: one a settle already removed is not judged again.
  return {
    files: [...named].filter(n => present.includes(n)).sort(),
    unclear,
  };
}

/**
 * Whether a save's migration files are in `where`'s folder: one it named, or one written for its
 * moment that is its own or cannot be told from it (`filesOfSave`). Asked of another host's save
 * made outside development, which shares the folder where they are: run, its files would apply a
 * part of a change it never finished.
 */
export async function saveFilesPresent(
  where: SaveFolder,
  record: LeftSave
): Promise<boolean> {
  const { files, unclear } = await filesOfSave(where, record);
  return files.length > 0 || unclear.length > 0;
}

/** The migration files in `dir`, in name order; none where it is absent. */
async function sqlFilesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(n => n.endsWith(".sql")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Whether a file the record does not name is the save's all the same ("save"): written after the
 * record last learned a name, with no ledger row, named for a moment at or after the save started,
 * and naming the entity or changing its tables. One that has the first three and neither of the
 * last ("unclear") cannot be told; any other file is not the save's ("other").
 */
function laterFileOfSave(
  deps: SaveFolder,
  record: LeftSave
): (name: string) => Promise<"save" | "unclear" | "other"> {
  const dialect = deps.adapter.getCapabilities().dialect;
  const repo = new SchemaEventsRepository(deps.adapter.getDrizzle(), dialect);
  const window = nameWindow(record);
  const tables = relatedTables(record);
  return async name => {
    if (window === undefined) return "other";
    const stamp = name.slice(0, window.from.length);
    if (stamp < window.from || stamp > window.to) return "other";
    if (await repo.isFileApplied(name)) return "other";
    const content = await readFile(join(deps.migrationsDir, name), "utf-8");
    return namesEntity(content, record) || touches(content, tables, dialect)
      ? "save"
      : "unclear";
  };
}

/**
 * Whether a file's header names the record's entity as one it changes. Only a scoped header says
 * that (`scoped`): a legacy file's header lists the whole configuration, and names every entity.
 */
export function namesEntity(content: string, record: LeftSave): boolean {
  const headers = parseEntityHeaders(content);
  if (!headers.scoped) return false;
  const list =
    record.kind === "collection"
      ? headers.collections
      : record.kind === "single"
        ? headers.singles
        : headers.components;
  return list.includes(record.slug);
}

/** Whether a file's UP changes one of `tables` (`relatedTables`), each matched by its whole name. */
export function touches(
  content: string,
  tables: readonly string[],
  dialect: ReturnType<DrizzleAdapter["getCapabilities"]>["dialect"]
): boolean {
  if (tables.length === 0) return false;
  const { upSql } = parseSqlSections(content);
  return splitSqlStatements(upSql, dialect).some(statement =>
    (tablesChangedIn(statement, dialect) ?? []).some(changed =>
      tables.includes(changed)
    )
  );
}

/**
 * Every table the entity owns, from the definition before the save and after it, by whole name:
 * its main table, its translations table and its junction tables (`collectionOwnTables`). Another
 * entity's table that only begins with this one's name (`dc_posts_archive` beside `dc_posts`) is
 * not among them.
 */
export function relatedTables(record: LeftSave): string[] {
  const { prefix } = saveKindOf(record.kind);
  const tables = new Set<string>();
  for (const text of [record.definitionAfter, record.definitionBefore]) {
    const entity = rawEntity(text ?? null, record.kind, record.slug);
    if (entity === null) continue;
    try {
      const minimal = uiToMinimal(entity as never, prefix);
      for (const main of definedTables(
        record.kind,
        record.slug,
        minimal.tableName
      )) {
        for (const table of collectionOwnTables(main, minimal.fields)) {
          tables.add(table.toLowerCase());
        }
      }
    } catch {
      // An entity the merge cannot read names no table; the header test still applies.
    }
  }
  return [...tables];
}

/**
 * The main tables a definition can name: a field group's under either naming, since a save's
 * record does not say which the site is on, and only one of them is there. The current name is the
 * storage migration's own (`retargetName`): a table it moves, and only that one, so a name it
 * keeps has no second spelling here.
 */
function definedTables(
  kind: AddressKind,
  slug: string,
  derived: string
): string[] {
  if (kind !== "fieldGroup") return [derived];
  const current = retargetName({ slug, tableName: derived });
  return current === null ? [derived] : [derived, current];
}

/** The entity's main table, from the definition before the save or after it. */
export function entityTables(record: LeftSave): string[] {
  const { prefix } = saveKindOf(record.kind);
  for (const text of [record.definitionAfter, record.definitionBefore]) {
    const entity = rawEntity(text ?? null, record.kind, record.slug);
    if (entity === null) continue;
    try {
      return definedTables(
        record.kind,
        record.slug,
        uiToMinimal(entity as never, prefix).tableName
      );
    } catch {
      // An entity the merge cannot read names no table; the header test still applies.
    }
  }
  return [];
}

/** The entity of `kind` `slug` in a definition's text, as written; null where absent. */
export function rawEntity(
  text: string | null,
  kind: AddressKind,
  slug: string
): Record<string, unknown> | null {
  if (text === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = parseUiSchema(json);
  if (!parsed.success) return null;
  const list = (parsed.data as Record<string, unknown>)[
    saveKindOf(kind).manifest
  ];
  if (!Array.isArray(list)) return null;
  const found = list.find(
    (e: unknown) => (e as { slug?: unknown }).slug === slug
  );
  return (found as Record<string, unknown> | undefined) ?? null;
}

/** The snapshot of the file named `name` (its base name), or the empty one where there is none. */
export async function snapshotNamed(
  deps: Pick<SaveFolder, "migrationsDir">,
  name: string | null
): Promise<NextlySchemaSnapshot> {
  if (name === null) return EMPTY_SNAPSHOT;
  const path = join(deps.migrationsDir, "meta", name);
  return parseSnapshotFile(await readFile(path, "utf-8"), name).snapshot;
}

/** The snapshot of the newest of `files` that has one; undefined where none does. */
export async function newestSnapshotOf(
  deps: Pick<SaveFolder, "migrationsDir">,
  files: readonly string[]
): Promise<NextlySchemaSnapshot | undefined> {
  for (const filename of [...files].reverse()) {
    const path = snapshotPathOf(
      join(deps.migrationsDir, "meta"),
      baseName(filename)
    );
    const text = await readIfPresent(path);
    if (text !== undefined) return parseSnapshotFile(text, path).snapshot;
  }
  return undefined;
}

export async function everyHasSnapshot(
  deps: Pick<SaveFolder, "migrationsDir">,
  files: readonly string[]
): Promise<boolean> {
  for (const filename of files) {
    const path = snapshotPathOf(
      join(deps.migrationsDir, "meta"),
      baseName(filename)
    );
    if ((await readIfPresent(path)) === undefined) return false;
  }
  return true;
}

/** The tables one snapshot holds differently from the other, or holds and the other does not. */
export function changedTables(
  a: NextlySchemaSnapshot,
  b: NextlySchemaSnapshot
): string[] {
  const names = new Set([
    ...a.tables.map(t => t.name),
    ...b.tables.map(t => t.name),
  ]);
  return [...names].filter(
    name => !snapshotsEquivalent(only(a, [name]), only(b, [name]))
  );
}

export function only(
  snapshot: NextlySchemaSnapshot,
  tables: readonly string[]
): NextlySchemaSnapshot {
  return {
    ...snapshot,
    tables: snapshot.tables.filter(t => tables.includes(t.name)),
  };
}

export function baseName(filename: string): string {
  return filename.replace(/\.sql$/, "");
}

/**
 * The moments a file of the save can be named for (`formatTimestamp`), first and last. A record
 * that keeps the moment the save's files are named for (`filesAt`) allows a second either side of
 * it: a file that must run before the save's main one (a translation turned off) is named a few
 * milliseconds before it, the files after it a few after. One that does not, written before that
 * moment was kept, allows from a second before the save started to five minutes after: the time a
 * save takes to reach its files. A file named outside these is another writer's, even where it
 * names the entity.
 */
function nameWindow(
  record: LeftSave
): { from: string; to: string } | undefined {
  const filesAt =
    record.filesAt === undefined
      ? undefined
      : new Date(record.filesAt).getTime();
  const startedAt = new Date(record.startedAt).getTime();
  if (filesAt !== undefined && !Number.isNaN(filesAt)) {
    return {
      from: formatTimestamp(new Date(filesAt - 1000)),
      to: formatTimestamp(new Date(filesAt + 1000)),
    };
  }
  if (Number.isNaN(startedAt)) return undefined;
  return {
    from: formatTimestamp(new Date(startedAt - 1000)),
    to: formatTimestamp(new Date(startedAt + 5 * 60 * 1000)),
  };
}

/** The text at `path`, or undefined where nothing is there. */
export async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
