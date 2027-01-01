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
 * (`unverifiableHandWritten`), that a change the configuration holds with no migration is not looked
 * for meanwhile, and the command that verifies the history again or says what stands in its way.
 * `migrate:check` and `migrate:create` stop on it instead.
 */
export function unverifiableHistoryNotice(files: readonly string[]): string {
  return (
    `No snapshot accounts for these hand-written migrations as they are now: ${files.join(", ")}. ` +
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

/** What one snapshot accounts for, and the migration it is beside. */
export interface AccountingRecord {
  record: string;
  accountsFor: AccountedMigration[];
}

/**
 * What the snapshot `content` accounts for. One that cannot be read accounts for none, which leaves
 * the history unverifiable rather than verified on a guess; the checks of snapshots themselves name
 * it. Almost every snapshot names none, and is not parsed to say so.
 */
function accountsForIn(content: string): AccountedMigration[] {
  if (!content.includes('"accountsFor"')) return [];
  try {
    const { accountsFor } = JSON.parse(content) as { accountsFor?: unknown };
    return Array.isArray(accountsFor)
      ? accountsFor.filter(isAccountedMigration)
      : [];
  } catch {
    return [];
  }
}

/**
 * What the snapshots of the folder account for, in the order their migrations run. Read from those
 * that record a written migration (`recordedSnapshotNames`): one whose writer stopped before its
 * migration was written describes nothing that runs.
 */
export async function accountingRecords(
  metaDir: string
): Promise<AccountingRecord[]> {
  const records: AccountingRecord[] = [];
  for (const file of await recordedSnapshotNames(metaDir)) {
    const content = await readIfPresent(resolve(metaDir, file));
    const accountsFor = content === undefined ? [] : accountsForIn(content);
    if (accountsFor.length === 0) continue;
    records.push({
      record: file.slice(0, -SNAPSHOT_SUFFIX.length),
      accountsFor,
    });
  }
  return records;
}

/** A hand-written migration that is not as the snapshot accounting for it read it. */
export interface ChangedSinceRecorded {
  /** The migration that snapshot is beside. */
  record: string;
  /**
   * What became of the file that runs: it was edited or deleted, or it is a dialect's variant added
   * since, which the snapshot never read.
   */
  how: "edited" | "deleted" | "added";
}

/** A hand-written migration that makes the history unverifiable. */
export interface UnverifiableMigration {
  /** The file that runs on the dialect, or that did before it was deleted. */
  file: string;
  /** Present where a snapshot accounts for the migration as it was. */
  changed?: ChangedSinceRecorded;
}

/** The file of `files` that runs on `dialect`, for the migration `base`. */
const runsOf = (
  files: readonly string[],
  base: string,
  dialect: SupportedDialect
) =>
  selectVariant(groupMigrationFiles(files).get(base)?.variants ?? [], dialect);

/**
 * What became of `base`, which `records` account for, since they did; null where the file that
 * runs on `dialect` still reads as one of them says. `runs` is that file as it is now, where there
 * is one. Whatever it does now: the snapshot holds what it did then, which the migrations no longer
 * make, so a database that runs them all would be refused as different from it.
 */
function changeSince(args: {
  base: string;
  records: readonly AccountingRecord[];
  dialect: SupportedDialect;
  runs: { file: string; hash: string } | undefined;
}): UnverifiableMigration | null {
  const { base, records, dialect, runs } = args;
  const read = records.flatMap(({ record, accountsFor }) =>
    accountsFor
      .filter(each => each.migration === base)
      .map(({ files }) => ({ record, files }))
  );
  const last = read.at(-1);
  if (last === undefined) return null;
  const changed = (file: string, how: ChangedSinceRecorded["how"]) => ({
    file,
    changed: { record: last.record, how },
  });
  if (runs === undefined) {
    const ran = runsOf(Object.keys(last.files), base, dialect);
    return ran === undefined ? null : changed(ran, "deleted");
  }
  if (read.some(({ files }) => files[runs.file] === runs.hash)) return null;
  return changed(
    runs.file,
    read.some(({ files }) => Object.hasOwn(files, runs.file))
      ? "edited"
      : "added"
  );
}

/**
 * The hand-written migrations in `migrationsDir` that make the history unverifiable, in the order
 * they run; none where it is verifiable. Each is named by the file that runs on `dialect`, the one a
 * developer opens to see what it makes; the migration's own name, which `accountsFor` lists, is that
 * file's `migrationNameOf`. Two things make it so:
 *
 * - One changes the schema and no snapshot accounts for it. A hand-written migration is one with no
 *   snapshot of its own whose files carry the blank mark (`blankMigrationNames`), paired as
 *   `migrate:check` pairs them; a file with neither is refused by that check as missing its
 *   snapshot. What it does is read from the file that runs on `dialect`, its variant in place of the
 *   base file as the runner chooses (`selectVariant`), and only one that changes the schema counts
 *   (`handWrittenEffect`): a backfill leaves every snapshot true.
 * - A snapshot accounts for one that is no longer as it read then (`changeSince`).
 */
export async function unverifiableHandWritten(
  migrationsDir: string,
  dialect: SupportedDialect
): Promise<UnverifiableMigration[]> {
  const metaDir = resolve(migrationsDir, "meta");
  const withSnapshot = new Set(
    (await entriesOf(metaDir))
      .filter(file => file.endsWith(SNAPSHOT_SUFFIX))
      .map(file => file.slice(0, -SNAPSHOT_SUFFIX.length))
  );
  const handWritten = await blankMigrationNames(migrationsDir, withSnapshot);
  const records = await accountingRecords(metaDir);
  const recorded = new Set(
    records.flatMap(({ accountsFor }) =>
      accountsFor.map(each => each.migration)
    )
  );
  const files = (await entriesOf(migrationsDir)).filter(file =>
    file.endsWith(".sql")
  );
  const found: UnverifiableMigration[] = [];
  for (const base of new Set([...handWritten, ...recorded])) {
    const file = runsOf(files, base, dialect);
    const content =
      file === undefined
        ? undefined
        : await readIfPresent(resolve(migrationsDir, file));
    const runs =
      file === undefined || content === undefined
        ? undefined
        : { file, hash: hashOf(content) };
    if (recorded.has(base)) {
      const since = changeSince({ base, records, dialect, runs });
      if (since !== null) found.push(since);
    } else if (
      runs !== undefined &&
      content !== undefined &&
      handWrittenEffect(content, dialect) === "schema"
    ) {
      found.push({ file: runs.file });
    }
  }
  // In the order the migrations run, which is their names' order, not their files'.
  return found.sort((a, b) =>
    compareMigrationBaseNames(migrationNameOf(a.file), migrationNameOf(b.file))
  );
}
