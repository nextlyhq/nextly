/**
 * The record that makes an unverifiable migration history verifiable again: what
 * `nextly migrations snapshot` finds and asks about, and the snapshot it writes once the developer
 * confirms.
 *
 * A hand-written migration that changes the schema, with no snapshot accounting for it, leaves the
 * newest snapshot unable to say which schema the migrations make (`hand-written-history.ts`). Only
 * the developer knows what that migration makes, so they are shown the migrations and every
 * difference between the newest snapshot and the configuration, in the words `migrate:check`
 * uses, and asked one question true of them. Confirmed, the configuration's schema is recorded as
 * a snapshot that accounts for them, in a migration that changes nothing (`GenerateArgs.accountFor`);
 * no migration file is changed, and no database is opened.
 *
 * **Runtime restriction (F11):** CLI only; never import from runtime code.
 *
 * @module domains/schema/migrate/accounting-snapshot
 */
import { migrationHistoryUnverifiable } from "../../../cli/errors/areas/migrations";
import { NextlyError } from "../../../errors/nextly-error";
import { generateMigration } from "../migrate-create/generate";

import { migrationNameOf } from "./dialect-variant";
import {
  asAccountedFor,
  unverifiableHandWritten,
} from "./hand-written-history";
import { refuseUnrecordableMerge } from "./history-line";
import {
  declaredSchemaInputs,
  differencesFromNewestSnapshot,
  unwrittenChangeLines,
  type UnwrittenChangesArgs,
} from "./unwritten-changes";

/** What the record is asked about. */
export interface AccountingFindings {
  /**
   * The hand-written migrations that change the schema and that no snapshot accounts for, each by
   * the file that runs on the project's dialect, in the order they run.
   */
  migrations: string[];
  /** Every difference between the newest snapshot and the configuration, as `migrate:check` words it. */
  differences: string[];
}

/** What the record answers with no hand-written migration to account for. */
export const NOTHING_TO_RECORD =
  "Nothing to record: no hand-written migration that changes the schema lacks a snapshot accounting for it.";

/**
 * What a developer who does not confirm is told, after the run path says nothing was written
 * (`RUN_DECLINED`): the configuration must first describe exactly what the migrations make, and
 * only then is the snapshot recorded.
 */
export const ACCOUNTING_DECLINED =
  "Bring the configuration to exactly what those migrations make, record the snapshot with " +
  "`nextly migrations snapshot`, and only then make further changes.";

/** The file a migration is recorded under, so the snapshot's record names the migration itself. */
const NAME_OF_RECORD = "record_snapshot";

/**
 * The hand-written migrations to account for, with every difference the newest snapshot has from
 * the configuration; null where the history is verifiable, so there is nothing to record. Refused
 * where one changed since a snapshot accounted for it, which a second snapshot cannot put right, and
 * where the folder holds branches that cannot be recorded as merged (`refuseUnrecordableMerge`).
 */
export async function accountingFindings(
  args: UnwrittenChangesArgs
): Promise<AccountingFindings | null> {
  const found = await unverifiableHandWritten(args.migrationsDir, args.dialect);
  if (found.length === 0) return null;
  // The record names every branch end, so it would record a merge as `migrate:create` does: of
  // branches that change the same thing, which `migrate:create` refuses, as well.
  await refuseUnrecordableMerge(args.migrationsDir);
  if (found.some(each => each.changed !== undefined)) {
    throw migrationHistoryUnverifiable(found, { nothingWritten: true });
  }
  const migrations = found.map(each => each.file);
  // The differences the judgement withholds while the history is unverifiable: they may be what
  // the migrations make, which is what the developer is asked.
  const differences = unwrittenChangeLines(
    await differencesFromNewestSnapshot(args)
  );
  return { migrations, differences };
}

/**
 * What the developer is shown before the question, one fact to a line: each migration no snapshot
 * accounts for, and each difference the configuration has from the newest snapshot, or that it
 * has none.
 */
export function accountingFacts(findings: AccountingFindings): string[] {
  return [
    ...findings.migrations.map(
      file =>
        `${file} is hand-written and changes the schema, and no snapshot accounts for it`
    ),
    ...(findings.differences.length === 0
      ? ["The newest snapshot and the configuration do not differ"]
      : findings.differences.map(
          line => `The configuration differs from the newest snapshot: ${line}`
        )),
  ];
}

/**
 * What the developer is asked: true of the migrations named only if they make exactly the
 * differences listed, or, with none listed, only if their effects are already in the newest
 * snapshot and the configuration.
 */
export function accountingQuestion(findings: AccountingFindings): string {
  return findings.differences.length === 0
    ? "Are their effects already in the newest snapshot and the configuration?"
    : `Do ${findings.migrations.join(", ")} make exactly these changes?`;
}

/** What a confirmed record wrote. */
export interface AccountingRecord {
  /** The migration that changes nothing, written beside its snapshot. */
  migration: string;
  /** The snapshot that records the configuration's schema and accounts for the migrations. */
  snapshot: string;
}

/**
 * Records the configuration's schema as a snapshot that accounts for `migrations`, the files
 * `accountingFindings` named, in a migration that changes nothing. Read without a database: the
 * configuration and the folder say all it records.
 */
export async function recordAccountingSnapshot(
  args: UnwrittenChangesArgs & {
    migrations: readonly string[];
    /** When the record is written; now, outside a test. */
    now?: Date;
  }
): Promise<AccountingRecord> {
  const inputs = await declaredSchemaInputs(args);
  const result = await generateMigration({
    name: NAME_OF_RECORD,
    dialect: args.dialect,
    migrationsDir: args.migrationsDir,
    appStream: inputs.appStream,
    collections: inputs.collections,
    singles: inputs.singles,
    components: inputs.components,
    previous: inputs.latest,
    fieldGroupNaming: inputs.fieldGroupNaming,
    metadataUpserts: inputs.metadataUpserts,
    previousMetadataUpserts: inputs.previousMetadataUpserts,
    permissions: inputs.permissions,
    defaultLocale: args.config.localization?.defaultLocale,
    languageOrder: args.config.localization?.locales.map(locale => locale.code),
    // Nothing is asked: the developer has answered the one question the record needs.
    nonInteractive: true,
    accountFor: await asAccountedFor(
      args.migrationsDir,
      args.migrations.map(migrationNameOf)
    ),
    ...(args.now === undefined ? {} : { now: args.now }),
  });
  // An accounting run always writes, whatever the comparison finds.
  if (result === null) {
    throw NextlyError.internal({
      logContext: { reason: "accounting-record-wrote-nothing" },
    });
  }
  return { migration: result.sqlPath, snapshot: result.snapshotPath };
}
