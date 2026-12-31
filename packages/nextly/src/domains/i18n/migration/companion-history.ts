/**
 * The translated columns each entity's companion holds now, as its migration history says.
 *
 * Every companion file `nextly migrate:create` writes records what it is for in its header (the
 * `-- Localization:` intent), including each column's kind and bounds. Replaying those records in
 * order gives the companion as the files left it, which is the only place a code-first project
 * keeps the shape a translated field's values sit in: the snapshot records the main tables and
 * only the NAMES of the translated columns.
 *
 * A column the files never describe (one a companion gained outside a migration file) is simply
 * absent from the answer; callers treat absence as "not known".
 *
 * @module domains/i18n/migration/companion-history
 */
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { readHistoryLine } from "../../schema/migrate/history-line";
import { dropsTable, hasBranches } from "../../schema/migrate/line-states";
import { readUnchanged } from "../../schema/migrate/read-unchanged";
import { parseEntityHeaders } from "../../schema/migrate-create/format-file";
import {
  parseSnapshotFile,
  recordedSnapshotNames,
} from "../../schema/migrate-create/snapshot-io";

import {
  type LocalizationMigrationIntent,
  parseLocalizationIntent,
} from "./migration-intent";
import type { I18nTransitionKind } from "./transition-state";
import type { LocalizedColumnSpec } from "./types";
import { LOCALIZATION_MIGRATION_MARKER } from "./write-migration-file";

/**
 * The key an entity's companion is recorded under: its kind, its slug and its main table. The table
 * is part of it because a slug can come back at another table (a removed entity added again under
 * another `dbName`), and the history of the companion beside the old table is not the new one's.
 */
export function companionHistoryKey(
  entity: I18nTransitionKind,
  slug: string,
  mainTable: string
): string {
  return `${entity}:${slug}:${mainTable}`;
}

/** What the companion files say about each entity's companion, by `companionHistoryKey`. */
export interface CompanionHistory {
  /** Its columns, by column name, after every file. */
  columns: Map<string, Map<string, LocalizedColumnSpec>>;
  /**
   * The entities whose companion table the files leave in place. A companion outlives its last
   * column (a `shared` file drops the column and keeps the table), so an empty column map does not
   * say the table is gone; only a `disable` drops it.
   */
  present: Set<string>;
  /**
   * Whether `columns` and `present` describe this entity's companion: its first file here makes
   * the companion (`create-only` or `enable`), and no localization file this build cannot read
   * (one written before companion files recorded their intent, or one whose intent does not parse)
   * may be about it. Such a file is about the slugs its header names, under any kind, since older
   * files named every kind under `-- Collections:`; one that names none, or cannot be opened, may
   * be about any entity. Whatever runs after one, a later file cannot vouch for what it did: a
   * create runs only where the companion is not there already. An entity whose first file is not a
   * create may have had its companion made outside the files, as `db:sync` or a development sync
   * makes one.
   */
  describes(kind: I18nTransitionKind, slug: string, mainTable: string): boolean;
  /** Whether there is any localization file here, read or not. */
  anyFile: boolean;
}

/**
 * Each entity's companion columns, by column name, after every companion file in
 * `migrationsDir`, read in the order they run (by name). A file whose header cannot be read is
 * left out rather than guessed at.
 */
export async function readCompanionColumnHistory(
  migrationsDir: string
): Promise<Map<string, Map<string, LocalizedColumnSpec>>> {
  return (await readCompanionHistory(migrationsDir)).columns;
}

/**
 * The companion files in `migrationsDir` replayed in the order they run (by name): each entity's
 * columns, and whether its table is still there. A file whose header cannot be read is left out
 * rather than guessed at, and the entities it may be about are no longer described by the replay
 * (`describes`).
 *
 * A companion the files leave in place is gone all the same once a later migration dropped its
 * entity: deleting a collection, Single or field group writes a migration that drops its main
 * table and its companion, and that file carries no localization record. For each companion
 * `recheck` names by its main table, the snapshots written after its last companion file are read
 * (`droppedWithTheirTables`): one that no longer holds the main table says the entity was dropped,
 * and the companion with it, as a `disable` says. Without that, an entity deleted and made again
 * under the same slug and table would be planned against the companion its earlier self had.
 * Asked only where the caller cannot tell from the latest snapshot, since it reads snapshots.
 *
 * Read only: the files are this generator's own, and their SQL is never run or parsed here.
 */
export async function readCompanionHistory(
  migrationsDir: string,
  options: {
    /** Whether to check that the companion beside `mainTable` was not dropped with its entity. */
    recheck?: (mainTable: string) => boolean;
  } = {}
): Promise<CompanionHistory> {
  const replay: Replay = {
    columns: new Map(),
    present: new Set(),
    founded: new Set(),
    last: new Map(),
    unread: [],
  };
  let names: string[];
  try {
    names = (await readdir(migrationsDir)).filter(f => f.endsWith(".sql"));
  } catch (error) {
    // A directory that isn't there holds no history. One that can't be listed may hold any, so it
    // counts as a file this build cannot read, which may be about any entity.
    if ((error as { code?: string }).code !== "ENOENT") {
      replay.unread.push({ name: migrationsDir, slugs: [] });
    }
    return historyOf(replay);
  }
  for (const name of names.sort()) {
    const reading = await readFileIntent(migrationsDir, name);
    if (reading.kind === "intent") replayIntent(replay, reading.intent, name);
    if (reading.kind === "unread") {
      replay.unread.push({ name, slugs: namedSlugs(reading.content) });
    }
  }
  if (options.recheck !== undefined) {
    await droppedWithTheirTables(replay, migrationsDir, options.recheck);
  }
  return historyOf(replay);
}

/**
 * Each companion the replay leaves in place that `recheck` names, dropped as a `disable` drops it
 * where a snapshot written after its last companion file no longer holds its main table: the
 * migration of that snapshot dropped the entity, its companion with it. Snapshots run in the order
 * their files run, by name, as the companion files do. A snapshot that cannot be read says nothing
 * about the tables, so the companion is left as the files leave it. Neither does one a branch wrote
 * without the migration that made the table: it never knew the entity (`dropsTable`).
 */
async function droppedWithTheirTables(
  replay: Replay,
  migrationsDir: string,
  recheck: (mainTable: string) => boolean
): Promise<void> {
  const checked = [...replay.present].flatMap(key => {
    const last = replay.last.get(key);
    return last !== undefined && recheck(last.mainTable)
      ? [{ key, ...last }]
      : [];
  });
  if (checked.length === 0) return;
  const metaDir = resolve(migrationsDir, "meta");
  const snapshots = await recordedSnapshotNames(metaDir);
  // Read once each, however many companions ask about it.
  const tablesOf = new Map<string, Promise<ReadonlySet<string> | null>>();
  const tablesIn = (snapshot: string) => {
    let tables = tablesOf.get(snapshot);
    if (tables === undefined) {
      tables = snapshotTables(metaDir, snapshot);
      tablesOf.set(snapshot, tables);
    }
    return tables;
  };
  const line = await readHistoryLine(migrationsDir);
  const order = snapshots.map(migrationOf);
  const holdersOf = async (table: string): Promise<Set<string>> => {
    const holders = new Set<string>();
    for (const snapshot of snapshots) {
      if ((await tablesIn(snapshot))?.has(table) === true) {
        holders.add(migrationOf(snapshot));
      }
    }
    return holders;
  };
  const branched = hasBranches(line);
  for (const { key, file, mainTable } of checked) {
    const after = snapshots.filter(snapshot => migrationOf(snapshot) > file);
    // Read only beside a branch, where a snapshot may lack a table it never knew.
    const holders = branched ? await holdersOf(mainTable) : undefined;
    for (const snapshot of after) {
      const tables = await tablesIn(snapshot);
      if (tables === null) break;
      if (
        !tables.has(mainTable) &&
        (holders === undefined ||
          dropsTable({
            line,
            migration: migrationOf(snapshot),
            holders,
            order,
          }))
      ) {
        // As a `disable` leaves it: no columns, and no table.
        replay.columns.get(key)?.clear();
        replay.present.delete(key);
        break;
      }
    }
  }
}

const SNAPSHOT_SUFFIX = ".snapshot.json";

/** The migration snapshot file `name` is beside. */
const migrationOf = (name: string) => name.slice(0, -SNAPSHOT_SUFFIX.length);

/** The tables snapshot `name` records, or null where it cannot be read. */
async function snapshotTables(
  metaDir: string,
  name: string
): Promise<ReadonlySet<string> | null> {
  try {
    const content = await readFile(resolve(metaDir, name), "utf-8");
    return new Set(
      parseSnapshotFile(content, name).snapshot.tables.map(table => table.name)
    );
  } catch {
    return null;
  }
}

/**
 * The replay as it stands after the files read so far: each companion's columns, whether it is
 * there, the entities whose first file made it (`founded`), and each unreadable file with the slugs
 * its header names (none: it may be about any entity).
 */
interface Replay {
  columns: Map<string, Map<string, LocalizedColumnSpec>>;
  present: Set<string>;
  founded: Set<string>;
  /** Each companion's last file, by name without its `.sql`, and its entity's main table. */
  last: Map<string, { file: string; mainTable: string }>;
  unread: { name: string; slugs: readonly string[] }[];
}

/** What one migration file says about a companion. */
type FileReading =
  | { kind: "intent"; intent: LocalizationMigrationIntent }
  /** A localization file this build cannot read, with its text when it could be opened. */
  | { kind: "unread"; content: string | null }
  | { kind: "other" };

async function readFileIntent(
  migrationsDir: string,
  name: string
): Promise<FileReading> {
  try {
    // Read only when the file changed: the history is read whole by every save (`readUnchanged`).
    return await readUnchanged(
      "companion-history intent",
      resolve(migrationsDir, name),
      content => intentOf(content, name)
    );
  } catch {
    return { kind: "unread", content: null };
  }
}

/** What the text `content` of the migration file `name` says about a companion. */
function intentOf(content: string, name: string): FileReading {
  let intent: LocalizationMigrationIntent | null;
  try {
    intent = parseLocalizationIntent(content, name);
  } catch {
    return { kind: "unread", content };
  }
  if (intent !== null) return { kind: "intent", intent };
  // Read as a localization file the way `migrate:check` reads one: by its marker.
  return content.includes(LOCALIZATION_MIGRATION_MARKER)
    ? { kind: "unread", content }
    : { kind: "other" };
}

/** Applies one file's intent, in the order the files run. */
function replayIntent(
  replay: Replay,
  intent: LocalizationMigrationIntent,
  name: string
): void {
  const key = companionHistoryKey(
    intent.entity,
    intent.spec.collection,
    intent.spec.mainTable
  );
  if (!replay.columns.has(key) && MAKES_COMPANION.has(intent.kind)) {
    replay.founded.add(key);
  }
  const columns =
    replay.columns.get(key) ?? new Map<string, LocalizedColumnSpec>();
  const companion = COMPANION_EFFECT[intent.kind](columns, intent.spec.columns);
  // Every kind but a disable leaves a companion there, whether it made it or ran against it: a
  // field leaving translation empties a companion no file may have made (`migrate:baseline`
  // adopted it) and keeps it, so a field joining translation later is moved into it.
  if (companion === "dropped") replay.present.delete(key);
  else replay.present.add(key);
  replay.columns.set(key, columns);
  replay.last.set(key, {
    file: name.replace(/\.sql$/, ""),
    mainTable: intent.spec.mainTable,
  });
}

/** The kinds of file that make a companion, which an entity's history has to begin with. */
const MAKES_COMPANION = new Set<LocalizationMigrationIntent["kind"]>([
  "create-only",
  "enable",
]);

/**
 * What a file of each kind does to the companion's columns, and to whether it is there: made, run
 * against as it is (kept), or dropped.
 */
const COMPANION_EFFECT: Record<
  LocalizationMigrationIntent["kind"],
  (
    columns: Map<string, LocalizedColumnSpec>,
    named: readonly LocalizedColumnSpec[]
  ) => "made" | "dropped" | "kept"
> = {
  "create-only": addColumns,
  enable: addColumns,
  joins: addColumns,
  adds: addColumns,
  disable: columns => {
    columns.clear();
    return "dropped";
  },
  shared: (columns, named) => {
    for (const column of named) columns.delete(column.name);
    return "kept";
  },
  archive: () => "kept",
  unique: () => "kept",
  // The named columns stay, each with the type the file gives it.
  retypes: (columns, named) => {
    for (const column of named) columns.set(column.name, column);
    return "kept";
  },
};

function addColumns(
  columns: Map<string, LocalizedColumnSpec>,
  named: readonly LocalizedColumnSpec[]
): "made" {
  for (const column of named) columns.set(column.name, column);
  return "made";
}

/** The slugs an unreadable file's header names, or none when it names none or could not be opened. */
function namedSlugs(content: string | null): string[] {
  if (content === null) return [];
  const headers = parseEntityHeaders(content);
  return [...headers.collections, ...headers.singles, ...headers.components];
}

/** The history the replay leaves. */
function historyOf(replay: Replay): CompanionHistory {
  const unreadFor = (slug: string) =>
    replay.unread.filter(u => u.slugs.length === 0 || u.slugs.includes(slug));
  return {
    columns: replay.columns,
    present: replay.present,
    describes: (kind, slug, mainTable) =>
      replay.founded.has(companionHistoryKey(kind, slug, mainTable)) &&
      unreadFor(slug).length === 0,
    anyFile: replay.columns.size > 0 || replay.unread.length > 0,
  };
}
