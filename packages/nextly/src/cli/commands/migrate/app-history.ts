/**
 * The app's migration history: read, refused where forked or missing, applied files
 * present and unchanged, old Builder files marked, and the refusal a history gives.
 */

import { basename } from "node:path";

import { isPluginLedgerRow } from "../../../domains/schema/events/ledger-scope";
import { standingsByFilename } from "../../../domains/schema/events/migration-state";
import { SchemaEventsRepository } from "../../../domains/schema/events/schema-events-repository";
import { appliedChecksums } from "../../../domains/schema/migrate/applied-checksums";
import { refuseForkedHistory } from "../../../domains/schema/migrate/history-line";
import {
  markedFileChange,
  type ChangedOldBuilderFile,
} from "../../../domains/schema/migrate/old-builder-ledger";
import type { NextlySchemaSnapshot } from "../../../domains/schema/pipeline/diff/types";
import { appliedAppMigrations } from "../../../domains/schema/schema-version";
import { NextlyError } from "../../../errors";
import type { CommandContext } from "../../context";
import { CliError } from "../../errors";
import type { CLIDatabaseAdapter, SupportedDialect } from "../../utils/adapter";
import { formatCount } from "../../utils/logger";
import {
  builderMigrationRemedy,
  oldBuilderFileLine,
  partialBuilderFileLacks,
  readMigrationFolder,
  type DeclaredNames,
} from "../../utils/migration-discovery";

import { refuseUnresolvedAppAttempts } from "./core-steps";
import { readAppHistory } from "./files-and-history";
import { findPendingFiles } from "./pending-files";

/** What the history checks read: how `readAppHistory` is asked. */
export interface AppHistoryArgs {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
  logger: CommandContext["logger"];
  /** What the run's declared schema names, which old Builder files are judged against. */
  declared?: DeclaredNames;
}

/**
 * Those of `adopted`, the indexes a file adopts, that are on a table
 * `before`, the snapshot before the file, holds: the ones the comparison of
 * the database with the file's sides leaves out. One on a table the file
 * itself creates stays in it.
 */
export function adoptedOnTablesOf<T extends { table: string }>(
  before: NextlySchemaSnapshot,
  adopted: readonly T[]
): T[] {
  const held = new Set(before.tables.map(table => table.name.toLowerCase()));
  return adopted.filter(index => held.has(index.table));
}

/**
 * Refuses a forked history of the app's migrations (`history-line.ts`),
 * read-only: the folder's snapshots, and the migrations the ledger records
 * applied where the database has a ledger.
 */
export async function refuseForkedAppHistory(args: {
  adapter: CLIDatabaseAdapter;
  db: unknown;
  dialect: SupportedDialect;
  migrationsDir: string;
}): Promise<void> {
  // Detected, not assumed: a caller of the run's seam may hand an adapter
  // without this operation, which then has no ledger to read.
  const probe = args.adapter as unknown as {
    tableExists?: (table: string) => Promise<boolean>;
  };
  const hasLedger =
    typeof probe.tableExists === "function" &&
    (await probe.tableExists("nextly_schema_events"));
  const applied = hasLedger
    ? appliedAppMigrations(
        await new SchemaEventsRepository(
          args.db,
          args.dialect
        ).listFileApplies()
      )
    : new Set<string>();
  await refuseForkedHistory(args.migrationsDir, applied);
}

/**
 * Every check of the app's history a command that runs, records or rolls back
 * app migrations, or changes core tables, makes before its first write, in
 * the order an older build's operator needs them: an applied migration the
 * folder lacks (exit 3), an unresolved attempt, then an applied file edited
 * since it ran (exit 2). `recordChecksums` false (a dry run) leaves the
 * checksum of an applied row that has none unrecorded, so nothing is written.
 */
export async function assertAppHistoryHolds(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
    recordChecksums?: boolean;
  }
): Promise<void> {
  await assertAppliedFilesPresent(args);
  await refuseUnresolvedAppAttempts(args);
  await assertAppliedFilesUnchanged(args);
}

/**
 * Refuses, before the run's first write, while the ledger holds an app
 * migration this build's folder lacks that is applied, or that has an
 * unresolved attempt: a newer build migrated the database, or tried to, or the
 * file was removed. The command exits with code 3 (`migrateExitCode`), naming
 * each one. A migration's state is its latest outcome (`migrationStanding`);
 * an applied one whose removal `migrate:resolve --removed` recorded is not
 * missing, and a plugin's rows are never an app migration's.
 */
export async function assertAppliedFilesPresent(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
  }
): Promise<void> {
  const history = await readAppHistory(args);
  if (history !== undefined) refuseMissing(history, args.command);
}

/**
 * `assertAppliedFilesPresent`'s judgement of one read of the ledger and the
 * folder, so a check reading them again for its own question (the checksums)
 * judges presence from the same read.
 */
function refuseMissing(
  history: NonNullable<Awaited<ReturnType<typeof readAppHistory>>>,
  command: string
): void {
  const inFolder = new Set(history.files.map(m => `${m.name}.sql`));
  // The app's rows the folder has no file for, each migration's standing read
  // as every rule reads it; a plugin's rows are its own stream's.
  const absent = standingsByFilename(
    history.rows.filter(
      row =>
        row.filename !== null &&
        !isPluginLedgerRow(row.filename) &&
        !inFolder.has(row.filename)
    )
  );
  const missing: string[] = [];
  const tried: string[] = [];
  for (const filename of [...absent.keys()].sort()) {
    const standing = absent.get(filename);
    if (standing?.unresolvedAttempt !== undefined) tried.push(filename);
    else if (standing?.state === "applied" && !history.removed.has(filename)) {
      missing.push(filename);
    }
  }
  if (missing.length > 0 || tried.length > 0) {
    throw appliedFilesMissing(command, missing, tried);
  }
}

/** The command that adopts a database as the start of its history, as its refusals name it. */
const BASELINE_COMMAND = "nextly migrate:baseline";

/** Each file named in backticks, separated by commas. */
function namedFiles(files: readonly string[]): string {
  return files.map(f => `\`${f}\``).join(", ");
}

/**
 * The refusal for app migrations the folder lacks (`MIGRATION_MISSING`):
 * `missing`, applied, and `tried`, with an unresolved attempt a newer build
 * left, each said with its own reason and its own way out.
 */
export function appliedFilesMissing(
  command: string,
  missing: readonly string[],
  tried: readonly string[]
): CliError {
  const whats: string[] = [];
  const whys: string[] = [];
  const nexts: string[] = [];
  if (missing.length > 0) {
    whats.push(
      `the ledger records ${formatCount(missing.length, "applied migration")} this build's migrations folder lacks (${namedFiles(missing)})`
    );
    whys.push(
      "A newer build has migrated this database, or a file was removed from the folder after it ran."
    );
    nexts.push(
      // A baseline adopts the database as the start of a history, so an applied migration it
      // keeps would stand before that start: it is recorded rolled back, its tables adopted,
      // rather than recorded removed and still applied, which the baseline refuses next.
      command === BASELINE_COMMAND
        ? "Deploy the build that holds the files, or put them back, and run `nextly migrate` instead. If their files are gone for good and the database is to be adopted as it stands, record each rolled back with `nextly migrate:resolve --rolled-back <file> --file-missing`, which runs nothing and keeps every table, then run `nextly migrate:baseline` again."
        : "Deploy the build that holds the files, or put them back. If a file was removed on purpose, record that with `nextly migrate:resolve --removed <file>`: the migration stays applied, and is never run again if its file returns."
    );
  }
  if (tried.length > 0) {
    whats.push(
      `${formatCount(tried.length, "migration")} this build's folder lacks ${tried.length === 1 ? "has" : "have"} an unresolved attempt (${namedFiles(tried)})`
    );
    whys.push(
      "A newer build tried it and did not finish, so the database may hold part of it."
    );
    nexts.push(
      "Deploy the build that holds the file and let it finish; or reverse what of it ran and record it with `nextly migrate:resolve --rolled-back <file> --file-missing`."
    );
  }
  const what = whats.join("; and ");
  return new CliError("MIGRATION_MISSING", {
    what: `${what.charAt(0).toUpperCase()}${what.slice(1)}, so \`${command}\` ran nothing.`,
    why: whys.join(" "),
    next: nexts.join(" "),
    context: { files: [...missing], unresolved: [...tried] },
  });
}

/**
 * Refuses a pending file that has a Schema Builder name and no snapshot but
 * is not recognised as an earlier Builder's (`classifyMigrationFile`'s
 * "partial"), naming each with the part of the signature it lacks and the
 * fix. Its statements are old Builder SQL that no snapshot checks, and the
 * signature cannot know every file an earlier Builder wrote, so a file it
 * does not recognise stops the run rather than running unchecked. One with a
 * snapshot, or an ordinary name, is judged as any migration.
 */
export async function refuseUnrecognisedBuilderFiles(
  deps: AppHistoryArgs
): Promise<void> {
  const folder = await readMigrationFolder(
    deps.migrationsDir,
    deps.dialect,
    deps.declared
  );
  const snapshotless = folder.partialBuilderFiles.filter(
    file => !file.lacks.includes("snapshot")
  );
  if (snapshotless.length === 0) return;
  // The pending files as the run and the dry run find them, so all agree,
  // each by the file its dialect selects: a migration may exist only as one
  // dialect's variant, and only the file that would run is judged.
  const pending = new Set(
    (
      await findPendingFiles(
        deps.adapter,
        deps.db,
        deps.dialect,
        deps.migrationsDir,
        deps.logger,
        deps.declared
      )
    ).map(m => basename(m.filePath))
  );
  const refused = snapshotless.filter(file => pending.has(file.file));
  if (refused.length === 0) return;
  throw new NextlyError({
    code: "NEXTLY_MIGRATION_SNAPSHOT_MISSING",
    publicMessage:
      `nextly migrate does not apply a file with a Schema Builder name that is not recognised as an earlier Builder's: ` +
      refused
        .map(file => `${file.file}, which ${partialBuilderFileLacks(file)}`)
        .join("; ") +
      ". " +
      refused.map(file => builderMigrationRemedy(file.file)).join(" "),
    logContext: { files: refused.map(file => file.file) },
  });
}

/** Names each old Schema Builder file in the folder (`oldBuilderFileLine`). */
export async function nameOldBuilderFiles(
  args: Pick<
    AppHistoryArgs,
    "migrationsDir" | "dialect" | "logger" | "declared"
  >
): Promise<void> {
  const folder = await readMigrationFolder(
    args.migrationsDir,
    args.dialect,
    args.declared
  );
  for (const file of folder.oldBuilderFiles) {
    args.logger.info(oldBuilderFileLine(file));
  }
}

/**
 * Records the marks a run owes (`judgeOldBuilderLedger`'s `toMark`): each old
 * Schema Builder file a ledger row names, with its checksum, where no mark of
 * that checksum stands. Called with the run's first write behind it, so
 * every refusal the run makes before writing comes first; a run refused
 * earlier records none, and the next run records them. Without a ledger no
 * row names a file, so there is nothing to mark.
 */
export async function markOldBuilderFiles(args: AppHistoryArgs): Promise<void> {
  const history = await readAppHistory(args);
  if (history === undefined) return;
  for (const { file, checksum } of history.oldBuilder.toMark) {
    await history.repo.recordOldBuilderMark({
      filename: file,
      sha256: checksum,
      source: "cli-migrate",
    });
  }
}

/**
 * Refuses, before the run's first write, while an applied app migration file
 * has changed since it ran (`appliedChecksums`): the database holds what its
 * earlier text did, and running the files after it on top of that would build
 * on a history nobody has. The refusal names every such file and says how to
 * accept an intended edit; the command exits with code 2 (`migrateExitCode`).
 *
 * An applied row recorded without a checksum, by an earlier version or an
 * earlier `migrate:resolve --applied`, is taken as matching: once nothing is
 * refused, the file's checksum is recorded on it in place, and the files are
 * listed.
 */
export async function assertAppliedFilesUnchanged(
  args: AppHistoryArgs & {
    /** The command refusing, as the operator typed it. */
    command: string;
    /** False (a dry run): refuse as a run would, recording no checksum. */
    recordChecksums?: boolean;
  }
): Promise<void> {
  const history = await readAppHistory(args);
  if (history === undefined) return;
  // Presence judged again from the folder this check reads: a file removed
  // since the earlier check would otherwise drop out of the comparison.
  refuseMissing(history, args.command);
  // A marked old Builder file that no longer carries the signature: its mark's
  // checksum is its recorded one, so a change of content is an edited applied
  // file; with the content as marked, the snapshot beside it is the change.
  if (history.oldBuilder.changed.length > 0) {
    throw oldBuilderFilesChanged(args.command, history.oldBuilder.changed);
  }
  const { changed, unrecorded } = appliedChecksums(
    history.files.map(m => ({
      filename: `${m.name}.sql`,
      checksum: m.checksum,
    })),
    history.rows
  );
  if (changed.length > 0) throw appliedFilesChanged(args.command, changed);
  if (args.recordChecksums === false) return;
  for (const row of unrecorded) {
    await history.repo.recordChecksum(
      row.outcomeId,
      row.checksum,
      "checksum recorded (none was)"
    );
  }
  if (unrecorded.length > 0) {
    args.logger.info(
      `Recorded the checksum of ${formatCount(unrecorded.length, "applied migration")} that had none: ${unrecorded.map(row => row.filename).join(", ")}.`
    );
  }
}

/**
 * The refusal for marked old Builder files that changed since they were
 * recognised (`markedFileChange`): `MIGRATION_TAMPERED` (exit 2) where any
 * file's content changed, as for an edited applied file; else
 * `OLD_BUILDER_FILE_VARIANT_ADDED` where a dialect variant took a marked
 * name; else `OLD_BUILDER_FILE_SNAPSHOT_ADDED`. The strictest change names
 * the code, and every file is named.
 */
export function oldBuilderFilesChanged(
  command: string,
  changed: readonly ChangedOldBuilderFile[]
): CliError {
  const named = changed
    .map(c => `\`${c.file}\` ${markedFileChange(c)}`)
    .join("; ");
  const what = `${named} since it was recognised as a file an earlier Schema Builder wrote, so \`${command}\` ran nothing.`;
  const why =
    "A ledger row marks the file as an old Schema Builder file, which every command ignores, and it no longer carries the whole signature that recognised it, so it would be read as a migration.";
  const context = { files: changed.map(c => c.file) };
  if (changed.some(c => c.change === "content")) {
    return new CliError("MIGRATION_TAMPERED", {
      what,
      why,
      next: SETTLE_MARKED_FILE,
      context,
    });
  }
  if (changed.some(c => c.change === "variant")) {
    // Accepting the file would leave the variant's rows and the Builder's
    // under one name, so the only way on is to part them.
    return new CliError("OLD_BUILDER_FILE_VARIANT_ADDED", {
      what,
      why: "A ledger row marks the name as an old Schema Builder file's, which every command ignores, and a dialect variant now shares that name, so its rows and the Builder's cannot be told apart.",
      next: "Remove the dialect variant, and put its change in a migration of its own with `nextly migrate:create`; the marked file is then ignored again.",
      context,
    });
  }
  return new CliError("OLD_BUILDER_FILE_SNAPSHOT_ADDED", {
    what,
    why,
    next: SETTLE_MARKED_FILE,
    context,
  });
}

/** How a marked file whose content or snapshot changed is settled. */
const SETTLE_MARKED_FILE =
  "Put the file back as it was, or remove the snapshot, and it is ignored again; delete it, and its ledger rows stay ignored; or accept it as it now stands with `nextly migrate:resolve --applied <file>`, after which it is checked as any migration.";

/** The refusal for applied files edited since they ran (`MIGRATION_TAMPERED`). */
function appliedFilesChanged(
  command: string,
  changed: readonly string[]
): CliError {
  const [only] = changed;
  const what =
    changed.length === 1 && only !== undefined
      ? `\`${only}\` has changed since it was applied, so \`${command}\` ran nothing.`
      : `${String(changed.length)} applied migrations have changed since they were applied (${changed.map(f => `\`${f}\``).join(", ")}), so \`${command}\` ran nothing.`;
  return new CliError("MIGRATION_TAMPERED", {
    what,
    why: "A file's checksum no longer matches the one recorded when it ran on this database, so the database holds what its earlier text did.",
    next: "Restore each file as it was when it ran, and put the change in a new migration with `nextly migrate:create`. If the edit is intended and the database already stands as the file now says, accept it with `nextly migrate:resolve --applied <file>`, which compares the database with the file's snapshot (add `--skip-verify` where it has none).",
    context: { files: [...changed] },
  });
}

/** The codes the app history checks refuse with (`assertAppHistoryHolds`). */
const HISTORY_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "MIGRATION_MISSING",
  "MIGRATION_TAMPERED",
  // A marked old Builder file that gained a snapshot or a dialect variant,
  // refused by the same check.
  "OLD_BUILDER_FILE_SNAPSHOT_ADDED",
  "OLD_BUILDER_FILE_VARIANT_ADDED",
  "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
]);

/** A history check's refusal (`HISTORY_REFUSAL_CODES`) as a dry run reports it: its message; undefined for any other error. */
export function historyRefusalOf(error: unknown): string | undefined {
  return NextlyError.is(error) && HISTORY_REFUSAL_CODES.has(error.code)
    ? error.publicMessage
    : undefined;
}
