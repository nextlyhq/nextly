/**
 * Whether a migration history can be verified: whether every hand-written migration that changes
 * the schema is accounted for by a snapshot.
 *
 * A hand-written migration (`migrate:create --blank`) has no snapshot of its own, so what its SQL
 * makes is in no snapshot until one says it holds it. Until then the newest snapshot is not the
 * schema the migrations make, and comparing the configuration with it can name, as a change no
 * migration records, exactly what the hand-written migration already makes: the next
 * `migrate:create` would write it a second time. So while one is unaccounted for, the history is
 * unverifiable, and no pending schema change can be listed (`unwrittenChangesOf`): each surface that
 * would name or refuse one says so instead (`unverifiableHistoryNotice`).
 *
 * A snapshot accounts for a hand-written migration only by naming it in `accountsFor`, with the hash
 * of each of its files: one edited since makes something the snapshot was never confirmed to hold.
 * Neither the order the files' names sort in nor a snapshot's place after the migration says so: a
 * generated snapshot whose name sorts later may have been recorded on another branch, without it. A
 * snapshot recorded before snapshots named them names none, so it accounts for none.
 *
 * @module domains/schema/migrate/hand-written-history
 */
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { selectVariant } from "../../../cli/utils/migration-discovery";
import {
  computeMigrationHash,
  isAccountedMigration,
  recordedSnapshotNames,
  type AccountedMigration,
} from "../migrate-create/snapshot-io";
import { handWrittenEffect } from "../pending/classify-hand-written";

import { migrationNameOf } from "./dialect-variant";
import { blankMigrationNames } from "./history-line";
import { groupMigrationFiles } from "./migration-groups";
import { compareMigrationBaseNames } from "./migration-order";

const SNAPSHOT_SUFFIX = ".snapshot.json";

/**
 * What every surface that goes on over an unverifiable history says: the migrations that make it so
 * (`unaccountedHandWritten`), that a change the configuration holds with no migration is not looked
 * for meanwhile, and how the history is verified again. `migrate:check` and `migrate:create` stop on
 * it instead (`migrationHistoryUnverifiable`).
 */
export function unverifiableHistoryNotice(files: readonly string[]): string {
  return (
    `No snapshot accounts for these hand-written migrations, which change the schema: ${files.join(", ")}. ` +
    "Until one does, changes in the configuration with no migration are not looked for, so the database may lack them. " +
    "Make the configuration describe what those migrations make, run `nextly migrations snapshot` in the project, and commit the files it writes."
  );
}

/** The entries of `dir`, or none where there is no such folder. */
async function entriesOf(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The text of the file at `path`, or undefined where it is gone since the folder was listed. */
async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** A hand-written file's text as its hash, the same whichever line endings a checkout gave it. */
const hashOf = (content: string) =>
  computeMigrationHash(content.replace(/\r\n/g, "\n"));

/** A file as one text, its name and its hash: what a snapshot says it read, and what it reads now. */
const asRead = (file: string, hash: string) => `${file}\n${hash}`;

/**
 * Each of `bases`, hand-written migrations of the folder, with the hash of every file it has: what
 * a snapshot records of the ones it accounts for. Every dialect's variant is one of its files, so a
 * variant edited later is told on the dialect that runs it.
 */
export async function asAccountedFor(
  migrationsDir: string,
  bases: readonly string[]
): Promise<AccountedMigration[]> {
  const groups = groupMigrationFiles(
    (await entriesOf(migrationsDir)).filter(file => file.endsWith(".sql"))
  );
  return Promise.all(
    bases.map(async migration => {
      const files: Record<string, string> = {};
      for (const { file } of groups.get(migration)?.variants ?? []) {
        const content = await readIfPresent(resolve(migrationsDir, file));
        if (content !== undefined) files[file] = hashOf(content);
      }
      return { migration, files };
    })
  );
}

/**
 * What each snapshot of the folder accounts for, in the order the migrations run. Read from the snapshots that record a written migration (`recordedSnapshotNames`): one whose
 * writer stopped before its migration was written describes nothing that runs. A snapshot that
 * cannot be read accounts for none, which leaves the history unverifiable rather than verified on
 * a guess; the checks of snapshots themselves name it.
 */
async function accountingRecords(
  metaDir: string
): Promise<{ record: string; accountsFor: AccountedMigration[] }[]> {
  const records: { record: string; accountsFor: AccountedMigration[] }[] = [];
  for (const file of await recordedSnapshotNames(metaDir)) {
    const content = await readIfPresent(resolve(metaDir, file));
    if (content === undefined) continue;
    let accountsFor: unknown;
    try {
      ({ accountsFor } = JSON.parse(content) as { accountsFor?: unknown });
    } catch {
      continue;
    }
    if (!Array.isArray(accountsFor)) continue;
    records.push({
      record: file.slice(0, -SNAPSHOT_SUFFIX.length),
      accountsFor: accountsFor.filter(isAccountedMigration),
    });
  }
  return records;
}

/** A hand-written file that no longer reads as it did when a snapshot accounted for it. */
export interface EditedSinceRecorded {
  file: string;
  /** The migration that snapshot is beside. */
  record: string;
}

/**
 * Those of `files`, hand-written files no snapshot accounts for as they read, whose migration one
 * accounted for as it read before. That snapshot holds a schema the folder's migrations no longer
 * make, so on a database that runs them all its migration matches neither side: recording the file
 * again beside it would pass `migrate:check` and be refused on deploy.
 */
export async function editedSinceRecorded(
  migrationsDir: string,
  files: readonly string[]
): Promise<EditedSinceRecorded[]> {
  const records = await accountingRecords(resolve(migrationsDir, "meta"));
  return files.flatMap(file => {
    const earlier = records.findLast(({ accountsFor }) =>
      accountsFor.some(each => each.migration === migrationNameOf(file))
    );
    return earlier === undefined ? [] : [{ file, record: earlier.record }];
  });
}

/**
 * The hand-written migrations in `migrationsDir` that change the schema and that no snapshot
 * accounts for, in the order they run: what makes the history unverifiable, empty where it is
 * verifiable. Each is named by the file that runs on `dialect`, the one a developer opens to see
 * what it makes; the migration's own name, which `accountsFor` lists, is that file's
 * `migrationNameOf`.
 *
 * A hand-written migration is one with no snapshot of its own whose files carry the blank mark
 * (`blankMigrationNames`), paired as `migrate:check` pairs them; a file with neither is refused
 * by that check as missing its snapshot. What it does is read from the file that runs on
 * `dialect`, its variant in place of the base file as the runner chooses (`selectVariant`), and
 * only one that changes the schema counts (`handWrittenEffect`): a backfill leaves every snapshot
 * true. It is accounted for while that file reads as the snapshot recorded it, so one edited since,
 * and a variant added since, count again.
 */
export async function unaccountedHandWritten(
  migrationsDir: string,
  dialect: SupportedDialect
): Promise<string[]> {
  const metaDir = resolve(migrationsDir, "meta");
  const withSnapshot = new Set(
    (await entriesOf(metaDir))
      .filter(file => file.endsWith(SNAPSHOT_SUFFIX))
      .map(file => file.slice(0, -SNAPSHOT_SUFFIX.length))
  );
  const handWritten = await blankMigrationNames(migrationsDir, withSnapshot);
  // Most folders hold none, and then no snapshot needs reading.
  if (handWritten.size === 0) return [];

  const accounted = new Set(
    (await accountingRecords(metaDir)).flatMap(({ accountsFor }) =>
      accountsFor.flatMap(each =>
        Object.entries(each.files).map(([file, hash]) => asRead(file, hash))
      )
    )
  );
  const groups = groupMigrationFiles(
    (await entriesOf(migrationsDir)).filter(file => file.endsWith(".sql"))
  );
  const unaccounted: Array<{ base: string; runs: string }> = [];
  for (const base of handWritten) {
    const runs = selectVariant(groups.get(base)?.variants ?? [], dialect);
    if (runs === undefined) continue;
    const content = await readIfPresent(resolve(migrationsDir, runs));
    if (content === undefined) continue;
    if (accounted.has(asRead(runs, hashOf(content)))) continue;
    if (handWrittenEffect(content, dialect) === "schema") {
      unaccounted.push({ base, runs });
    }
  }
  // In the order the migrations run, which is their names' order, not their files'.
  return unaccounted
    .sort((a, b) => compareMigrationBaseNames(a.base, b.base))
    .map(each => each.runs);
}
