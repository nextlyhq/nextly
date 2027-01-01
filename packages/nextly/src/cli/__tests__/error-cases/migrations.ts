/**
 * Cases for migration runs: the schema lock, the data-loss consent, and the migration files.
 *
 * @module cli/__tests__/error-cases/migrations
 */
import {
  assertNothingDependsOn,
  type DependentsSources,
  type FieldOwner,
} from "../../../domains/collections/services/collection-dependents";
import { tableBusyError } from "../../../domains/schema/busy-table/report";
import { assertNoLegacyBookkeeping } from "../../../domains/schema/events/legacy-detection";
import {
  answerLanguageError,
  answerLanguageRefusal,
} from "../../../domains/i18n/migration/answer-language";
import type { SchemaEventRow } from "../../../domains/schema/events/schema-events-repository";
import {
  judgeDataLoss,
  resolveDataLossConsent,
} from "../../../domains/schema/migrate/data-loss-consent";
import {
  coreDestructiveRefused,
  coreUpgradeIncomplete,
  coreUpgradeUnsupported,
} from "../../../domains/schema/migrate/core-reconcile";
import { coreDeletionOf } from "../../../domains/schema/migrate/core-retired-columns";
import { migrationDriftError } from "../../../domains/schema/migrate/drift-error";
import {
  fieldGroupHistoryBehindStorageError,
  fieldGroupStorageNotMigratedError,
  fieldGroupTypeColumnNotRecordedError,
} from "../../../domains/schema/migrate/field-group-history";
import {
  rollbackHistoryUnreadableError,
  rollbackRefusedError,
} from "../../../domains/schema/migrate/field-group-rollback";
import { ownWriteLockError } from "../../../domains/schema/migrate/migration-transaction";
import { fieldGroupHistoryNamesUnrecordedError } from "../../../domains/schema/migrate-create/snapshot-io";
import {
  assertNotPartiallyApplied,
  concurrentRunError,
} from "../../../domains/schema/migrate/drift-reconcile";
import { uniqueIndexNameHeldError } from "../../../domains/schema/migrate/one-to-one-uniques";
import { planChangedAfterConsent } from "../../../domains/schema/migrate/plan-changed-after-consent";
import {
  resolveMigration,
  type ResolveMigrationArgs,
} from "../../../domains/schema/migrate/resolve";
import {
  refuseUnlessProven,
  statementsShownBySnapshot,
} from "../../../domains/schema/migrate/snapshot-proof";
import { uniqueColumnRepeatsError } from "../../../domains/schema/migrate/unique-column-guard";
import { parseSnapshotFile } from "../../../domains/schema/migrate-create/snapshot-io";
import type { NextlySchemaSnapshot } from "../../../domains/schema/pipeline/diff/types";
import {
  forkedHistoryError,
  placeStatedTwiceError,
} from "../../../domains/schema/migrate/history-line";
import {
  notWrittenError,
  writerHeldError,
  writerLostError,
} from "../../../domains/schema/migrate-create/writer-hold";
import {
  readingOthersElements,
  refuseRemovingOthersElements,
} from "../../../domains/schema/ownership/removed-elements";
import { describeHolder } from "../../../domains/schema/pipeline/schema-lock";
import {
  snapshotFolderUnreadableError,
  snapshotWithoutEntitiesError,
} from "../../../domains/schema/repair-columns/stop-errors";
import { NextlyError } from "../../../errors/nextly-error";
import {
  appliedFilesMissing,
  oldBuilderFilesChanged,
} from "../../commands/migrate";
import { refusalOf } from "../../commands/migrate-down";
import { CliError, dataLossRefusal, type CliErrorCode } from "../../errors";
import {
  migrationFileEdited,
  migrationSnapshotInvalid,
  migrationSnapshotMissing,
  migrationsFolderUnreadable,
  schemaComparisonFailed,
  resolveModeRequired,
  builderDefinitionIgnored,
  schemaChangeWithoutMigration,
  settingsChangeWithoutMigration,
  databaseBehindMigrations,
  snapshotWithoutMigration,
} from "../../errors/areas/migrations";
import { requireConsented } from "../../utils/data-loss-consent";
import { builderMigrationRemedy } from "../../utils/migration-discovery";

import { PROJECT, type ErrorCase, type ErrorCases } from "./types";
import { assertRunnableStatements } from "../../../domains/schema/migrate/split-sql";
import {
  requiredColumnMigrationRefusal,
  uncountedAtStatement,
} from "../../../domains/schema/migrate/required-column-guard";
import { requiredColumnUncountedError } from "../../../domains/schema/required-column-refusal";

/** A fixed clock, so the holder's start and lapse times read the same in every run. */
const NOW = Date.UTC(2026, 9, 29, 10, 2, 0);

/** The verdict a run with no terminal reaches for one column, with the consent given. */
async function refusedVerdict(flag: string | boolean | undefined) {
  const verdict = await judgeDataLoss({
    deletions: [
      { kind: "column", table: "dc_posts", column: "summary", count: 42 },
    ],
    consent: resolveDataLossConsent({ flag, env: {} }),
    interactive: false,
    ask: () => Promise.resolve(false),
    print: () => {},
  });
  if (verdict.kind !== "refused")
    throw new Error(`expected a refusal, got ${verdict.kind}`);
  return verdict;
}

/** An app migration's file, and the folder it is in. */
const FILE = "20261020_120000_add_posts.sql";
/** The checksum `FILE`'s snapshot recorded, which it still matches. */
const POSTS_CHECKSUM = "5f0c".repeat(16);
const MIGRATIONS = `${PROJECT}/migrations`;

/** An app migration's file that removes a field. */
const REMOVE_FILE = "20261021_100000_remove_code.sql";

/** A Schema Builder save's file, named as a save names it. */
const BUILDER_FILE = "1761732000000_update_posts.sql";

/** The table a migration's snapshot says it leaves. */
const POSTS: NextlySchemaSnapshot = {
  tables: [
    {
      name: "dc_posts",
      columns: [
        { name: "id", type: "text", nullable: false },
        { name: "title", type: "text", nullable: false },
      ],
    },
  ],
};

/** An attempt of `FILE` that failed, as the ledger records it. */
const FAILED_ATTEMPT: SchemaEventRow = {
  id: "evt_1",
  eventType: "file_apply",
  status: "failed",
  source: "cli-migrate",
  filename: FILE,
  sha256: null,
  scopeKind: null,
  scopeSlug: null,
  startedAt: new Date(NOW - 60_000),
  endedAt: new Date(NOW - 59_000),
  durationMs: 1000,
  note: null,
  statementsExecuted: 1,
  supersededEventIds: null,
  supersededBy: null,
};

/** `migrate:resolve`'s state machine over a ledger and a disk given here, as the command runs it. */
function resolving(
  overrides: Partial<ResolveMigrationArgs> & Pick<ResolveMigrationArgs, "mode">
): Promise<unknown> {
  return resolveMigration({
    filename: FILE,
    dialect: "postgresql",
    repo: {
      findFileApplies: () => Promise.resolve([]),
      findFileRollbacks: () => Promise.resolve([]),
      recordChecksum: () => Promise.resolve(),
      insertEvent: () => Promise.resolve("evt_2"),
      supersede: () => Promise.resolve(),
      markRolledBack: () => Promise.resolve(),
      currentOldBuilderMarks: () => Promise.resolve(new Map()),
      recordRemoval: () => Promise.resolve("evt_3"),
      listFileRemovals: () => Promise.resolve([]),
    },
    fileExists: () => Promise.resolve(true),
    loadTargetSnapshot: () => Promise.resolve(null),
    marksNoTransaction: () => Promise.resolve(false),
    fileChecksum: () => Promise.resolve("a".repeat(64)),
    introspectLive: () => Promise.resolve(POSTS),
    ...overrides,
  }).then(
    result => {
      throw new Error(`expected a refusal, got ${result.kind}`);
    },
    (error: unknown) => error
  );
}

/** What `thrower` throws. */
async function thrown(thrower: () => Promise<unknown>): Promise<unknown> {
  try {
    await thrower();
  } catch (error) {
    return error;
  }
  throw new Error("expected it to throw");
}

/** A collection whose field points at `tags`. */
const TAGGED_POSTS: FieldOwner = {
  entityType: "collection",
  entitySlug: "posts",
  fields: [{ name: "tag", type: "relationship", relationTo: "tags" }],
};

/** The check of a drop of the collection `tags`, over what `fieldOwners` answers. */
const dropOfTags = (fieldOwners: DependentsSources["fieldOwners"]) =>
  assertNothingDependsOn([{ slug: "tags", tables: ["dc_tags"] }], {
    fieldOwners,
    extensionSchema: () => Promise.resolve(null),
    recordedElements: () => Promise.resolve([]),
  });

export const MIGRATION_CASES = {
  // As `refusalFor` in `domains/schema/pipeline/schema-lock.ts` builds it, with the holder in the
  // lock's own words.
  NEXTLY_MIGRATE_LOCK_BUSY: () => {
    const holder = {
      kind: "schema" as const,
      owner: "build-01:4242#6f1c",
      command: "nextly db:sync",
      heldForSeconds: 120,
      lapsesInSeconds: 30,
    };
    const described = describeHolder(holder, NOW);
    return new NextlyError({
      code: "NEXTLY_MIGRATE_LOCK_BUSY",
      publicMessage:
        "`nextly migrate` did not start, and changed nothing: the schema lock is still held " +
        `after waiting 30 s. ${described[0].toUpperCase()}${described.slice(1)} Run it again once that finishes.`,
      logContext: {
        reason: "schema lock held",
        command: "nextly migrate",
        holder,
        waitedMs: 30_000,
      },
    });
  },
  // As `nextly migrate` refuses two migrations written from one parent, one
  // of them applied on the database it reads.
  MIGRATION_HISTORY_FORKED: () =>
    forkedHistoryError(
      [
        {
          parent: "20261020_120000_add_posts",
          migrations: ["20261021_090000_add_tags", "20261021_090500_add_price"],
          members: ["20261021_090000_add_tags", "20261021_090500_add_price"],
          newest: ["20261021_090500_add_price"],
          overlap: [],
          blank: false,
        },
      ],
      new Set(["20261020_120000_add_posts", "20261021_090000_add_tags"])
    ) as NextlyError,
  // As `nextly migrate` refuses a file that drops a collection another one's field points at.
  ENTITY_IN_USE: () =>
    thrown(() => dropOfTags(() => Promise.resolve([TAGGED_POSTS]))),
  // As it refuses the same file where the registry does not answer.
  ENTITY_USES_UNREADABLE: () =>
    thrown(() =>
      dropOfTags(() => Promise.reject(new Error("the connection was closed")))
    ),
  // As `nextly migrate` refuses a file that drops a column a plugin's index stands on.
  FOREIGN_ELEMENT_REMOVED: () =>
    thrown(() =>
      refuseRemovingOthersElements({
        deletions: [{ kind: "column", table: "dc_posts", column: "code" }],
        dialect: "postgresql",
        entity: `Migration ${REMOVE_FILE}`,
        fieldOf: (_table, column) => column,
        sources: {
          extensionSchema: () => Promise.resolve(null),
          configuredPlugins: () => Promise.resolve(new Set(["@acme/search"])),
          recordedElements: () =>
            Promise.resolve([
              {
                owner: { kind: "plugin", id: "@acme/search" },
                kind: "index",
                name: "posts_code_idx",
                table: "dc_posts",
              },
            ]),
          tableOwners: () => Promise.resolve(new Map()),
          indexColumns: () =>
            Promise.resolve(new Map([["posts_code_idx", ["code"]]])),
          indexNames: () => Promise.resolve(new Set(["posts_code_idx"])),
          uniqueIndexNames: () => Promise.resolve(new Set<string>()),
          foreignKeyColumns: () => Promise.resolve(new Map()),
          keysInto: () => Promise.resolve([]),
          liveNames: table => Promise.resolve([table]),
        },
      })
    ),
  // As `nextly migrate` refuses a run where the record of other owners' elements cannot be read.
  OWNER_RECORD_UNREADABLE: () =>
    thrown(() =>
      readingOthersElements("The database", () =>
        Promise.reject(new Error("no such table: nextly_schema_owners"))
      )
    ),
  // As `nextly repair-columns` stops on a newest applied snapshot an earlier release wrote.
  SNAPSHOT_WITHOUT_ENTITIES: () =>
    snapshotWithoutEntitiesError(
      "20261024_120000_make_author_required",
      "20261020_120000_add_posts"
    ),
  // As `nextly repair-columns` stops on a snapshots folder its user may not list.
  MIGRATION_SNAPSHOTS_UNREADABLE: () =>
    snapshotFolderUnreadableError(
      "/app/migrations/meta",
      Object.assign(
        new Error("EACCES: permission denied, scandir '/app/migrations/meta'"),
        { code: "EACCES" }
      )
    ),
  // As `nextly migrate` refuses a blank migration whose base file and MySQL variant state
  // different places in the history.
  MIGRATION_PLACE_STATED_TWICE: () =>
    placeStatedTwiceError(
      "20261021_090000_seed",
      {
        file: "20261021_090000_seed.sql",
        placed: { parent: "20261020_120000_add_posts", merges: [] },
      },
      {
        file: "20261021_090000_seed.mysql.sql",
        placed: { parent: "20261019_080000_init", merges: [] },
      }
    ),
  // As `nextly migrate` refuses a file answered in English where the default language is Spanish.
  MIGRATION_LANGUAGE_DIFFERS: () =>
    answerLanguageError(
      [
        answerLanguageRefusal(
          { name: "20261021_090000_require_body", answersIn: "en" },
          "es"
        ),
      ],
      "es"
    ),
  // As a command that waited its whole wait for the migration files is refused.
  MIGRATIONS_WRITER_BUSY: () =>
    writerHeldError({
      command: "migrate:create",
      whenHeld: "wait",
      holder: {
        owner: "build-01:4242",
        command: "migrate:baseline",
        heldForSeconds: 75,
        lapsesInSeconds: 45,
      },
      waitedMs: 60_000,
      now: NOW,
    }),
  // As a command that stalled past its lease finds another holding the files.
  MIGRATIONS_WRITER_OVERTAKEN: () =>
    writerLostError("migrate:create", "migrate:baseline"),
  // As a command whose translations file could not be moved into place takes its migration back out.
  MIGRATION_NOT_WRITTEN: () =>
    notWrittenError({
      command: "migrate:create",
      whenHeld: "wait",
      failed: "migrations/20261020_120000_001_create_localization_posts.sql",
      left: [],
      cause: Object.assign(new Error("EACCES: permission denied, rename"), {
        code: "EACCES",
      }),
    }),
  // As `tableBusyError` builds it once a migration's tries for a busy table run out with nothing
  // of the file left, the holder a PostgreSQL session.
  TABLE_BUSY: () =>
    tableBusyError({
      change: "20261020_120000_add_posts.sql",
      ended: {
        table: "dc_posts",
        holder: {
          kind: "named",
          sessions: [
            {
              id: "4242",
              user: "app",
              clientAddress: "10.0.0.5",
              applicationName: "worker",
              transactionOpenSeconds: 180,
            },
          ],
          unreadable: [],
        },
      },
      tries: 7,
      elapsedMs: 89_600,
      appliedBefore: ["20261019_090000_add_tags.sql"],
      outcome: { kind: "nothing-changed" },
      cause: "table-busy",
      endedAtLease: false,
    }),
  // As `ownWriteLockError` builds it once a migration file's transaction meets a write, made inside
  // it on another connection, that waited for the transaction's own lock.
  LOCK_HELD_BY_THIS_PROCESS: () =>
    ownWriteLockError("20261020_120000_add_posts.sql"),
  DATA_LOSS_CONSENT_REQUIRED: async () =>
    dataLossRefusal(await refusedVerdict(undefined)),
  DATA_LOSS_CONSENT_NOT_COVERED: async () =>
    dataLossRefusal(await refusedVerdict("dc_authors")),
  // As `runPrune` in `cli/commands/prune.ts` throws it, once a table appeared after the consent.
  PLAN_CHANGED_AFTER_CONSENT: () =>
    planChangedAfterConsent({
      command: "nextly prune",
      message:
        "What `nextly prune` would drop changed after it was agreed to, so nothing was dropped. " +
        "Run `nextly prune` again to see what it would drop now.",
      agreed: ["dc_tags"],
      current: ["dc_tags", "dc_tags_locales"],
    }),
  // The consent's own parser, given a list it cannot read.
  DATA_LOSS_CONSENT_MALFORMED: () => {
    try {
      resolveDataLossConsent({ flag: "dc_posts summary", env: {} });
    } catch (error) {
      return error;
    }
    throw new Error("expected the consent to be refused");
  },
  // As `requireConsented` ends a run whose deletion prompt was answered no.
  DATA_LOSS_DECLINED: () => {
    try {
      requireConsented({ kind: "declined" });
    } catch (error) {
      return error;
    }
    throw new Error("expected the declined deletion to end the run");
  },
  // Reserved for `nextly migrate`'s check of applied files, which the guides document; nothing
  // raises them yet, so each case is the error as that check is to raise it.
  MIGRATION_TAMPERED: () =>
    new CliError("MIGRATION_TAMPERED", {
      what: "`20261020_120000_add_posts.sql` has changed since it was applied, so `nextly migrate` ran nothing.",
      why: "Its checksum no longer matches the one recorded when it ran on this database.",
      next: "Restore the file as it was when it ran, and put the change in a new migration with `nextly migrate:create`.",
    }),
  // As `assertAppliedFilesPresent` in `cli/commands/migrate.ts` throws it.
  MIGRATION_MISSING: () =>
    appliedFilesMissing(
      "nextly migrate",
      ["20261020_120000_add_posts.sql"],
      []
    ),
  // As `refuseUnlessProven` refuses a pending file that adds a column and backfills it, the
  // column already brought to the database through `db:sync`.
  MIGRATION_NOT_PROVEN: () =>
    thrown(async () =>
      refuseUnlessProven({
        file: { filename: FILE, sha256: POSTS_CHECKSUM },
        proof: {
          statements: statementsShownBySnapshot(
            [
              'ALTER TABLE "dc_posts" ADD COLUMN "slug" text',
              `UPDATE "dc_posts" SET "slug" = 'untitled'`,
            ],
            "postgresql",
            {
              before: { tables: [{ name: "dc_posts", columns: [] }] },
              target: { tables: [{ name: "dc_posts", columns: [] }] },
            }
          ),
          recordedChecksum: POSTS_CHECKSUM,
        },
        attempt: undefined,
      })
    ),
  // As `oldBuilderFilesChanged` in `cli/commands/migrate.ts` raises it.
  OLD_BUILDER_FILE_SNAPSHOT_ADDED: () =>
    oldBuilderFilesChanged("nextly migrate", [
      {
        file: "1761732000000_create_posts.sql",
        change: "snapshot",
        lacks: ["snapshot"],
      },
    ]),
  // As `oldBuilderFilesChanged` in `cli/commands/migrate.ts` raises it.
  OLD_BUILDER_FILE_VARIANT_ADDED: () =>
    oldBuilderFilesChanged("nextly migrate", [
      {
        file: "1761732000000_create_posts.sql",
        change: "variant",
        lacks: ["variant"],
      },
    ]),
  // As `baselineCore` in `cli/commands/migrate-baseline.ts` throws it.
  BASELINE_LOCK_RELEASED: () =>
    new NextlyError({
      code: "NEXTLY_BASELINE_LOCK_NOT_HELD",
      publicMessage:
        "The migrate lock was released without adopting the database. " +
        "Nothing was written; retry once no other schema operation is running.",
    }),
  // As `runMigrateResolve` in `cli/commands/migrate-resolve.ts` throws it.
  RESOLVE_LOCK_RELEASED: () =>
    new NextlyError({
      code: "NEXTLY_RESOLVE_LOCK_NOT_HELD",
      publicMessage:
        "The migrate lock was released without resolving the migration. " +
        "Nothing was written; retry once no other schema operation is running.",
    }),
  // As `refuseUnrecognisedBuilderFiles` in `cli/commands/migrate.ts` throws it.
  BUILDER_MIGRATION_SNAPSHOT_MISSING: () =>
    new NextlyError({
      code: "NEXTLY_MIGRATION_SNAPSHOT_MISSING",
      publicMessage:
        `nextly migrate does not apply a file with a Schema Builder name that is not recognised as an earlier Builder's: ` +
        `${BUILDER_FILE}, which has a statement on a table that is not its own entity's, or one that cannot be read. ` +
        builderMigrationRemedy(BUILDER_FILE),
      logContext: { files: [BUILDER_FILE] },
    }),
  NEXTLY_MIGRATION_SNAPSHOT_MISSING: () => resolving({ mode: "applied" }),
  RESOLVE_FILE_NOT_FOUND: () =>
    resolving({
      mode: "applied",
      fileExists: () => Promise.resolve(false),
    }),
  RESOLVE_PLUGIN_MODULE: () =>
    resolving({ mode: "applied", filename: "plugin:@acme/blog/001_init" }),
  RESOLVE_NOT_APPLIED: () => resolving({ mode: "rolled-back" }),
  RESOLVE_NOTHING_TO_CLEAN_UP: () => resolving({ mode: "failed-cleanup" }),
  RESOLVE_SCHEMA_MISMATCH: () =>
    resolving({
      mode: "applied",
      loadTargetSnapshot: () => Promise.resolve(POSTS),
      introspectLive: () => Promise.resolve({ tables: [] }),
    }),
  RESOLVE_MODE_REQUIRED: () => resolveModeRequired(0),
  LEGACY_BOOKKEEPING_FOUND: () =>
    thrown(() =>
      assertNoLegacyBookkeeping({
        tableExists: name => Promise.resolve(name === "nextly_migrations"),
      })
    ),
  // As `reconcileCore` in `domains/schema/migrate/core-reconcile.ts` throws it in production-strict
  // mode, with the classifier's reasons.
  NEXTLY_CORE_DESTRUCTIVE_REFUSED: () =>
    coreDestructiveRefused(
      ["dynamic_collections", "dynamic_singles"].map(tableName =>
        coreDeletionOf({
          type: "drop_column",
          tableName,
          columnName: "access_rules",
          columnType: "text",
        })
      )
    ),
  // As `reconcileCore` throws it when drizzle-kit cannot plan the push.
  NEXTLY_CORE_UPGRADE_UNSUPPORTED: () =>
    coreUpgradeUnsupported(
      ["dynamic_collections", "dynamic_singles"].map(tableName => ({
        type: "add_column" as const,
        tableName,
        column: { name: "webhooks", type: "jsonb", nullable: true },
      }))
    ),
  // As `reconcileCore` throws it when a declared column is still missing.
  NEXTLY_CORE_UPGRADE_INCOMPLETE: () =>
    coreUpgradeIncomplete(["dynamic_collections: revalidate, webhooks"]),
  // Retired: as `reconcileCore` threw it when the per-change prompt was declined.
  CORE_DESTRUCTIVE_CHANGE_DECLINED: () =>
    new CliError("CORE_DESTRUCTIVE_CHANGE_DECLINED", {
      what: "Core schema reconciliation aborted: destructive operations were not confirmed.",
      why: "drops column 'nextly_users.legacy_role'",
      next: "Run `nextly upgrade --reconcile-core` again and confirm each change once you have checked its data is not needed.",
    }),
  // Retired: as `upgradeAction` threw it with no terminal to confirm on, before its deletions were
  // judged by the data-loss consent.
  CORE_DESTRUCTIVE_NEEDS_TERMINAL: () =>
    new CliError("CORE_DESTRUCTIVE_NEEDS_TERMINAL", {
      what: "This confirmation needs a terminal, so nothing was changed.",
      why: [
        "`--reconcile-core` asks before each destructive change to Nextly's own tables, and no terminal is attached to ask (or `--non-interactive` was given, or `CI` is set). The changes it would make:",
        "- drops column 'nextly_users.legacy_role'",
      ].join("\n"),
      next: "Run `nextly upgrade --reconcile-core` again at a terminal, and confirm each change once you have checked its data is not needed.",
    }),
  // As `reconcileCore` throws it when the core apply fails.
  CORE_SCHEMA_APPLY_FAILED: () =>
    new NextlyError({
      code: "NEXTLY_MIGRATION_APPLY_FAILED",
      publicMessage:
        'Core schema apply failed: column "role" of relation "nextly_users" contains null values',
    }),
  // As `runInSync` in `domains/schema/migrate/drift-reconcile.ts` throws it.
  MIGRATION_APPLY_FAILED: () => {
    const cause = new Error('relation "dc_authors" does not exist');
    return new NextlyError({
      code: "NEXTLY_MIGRATION_APPLY_FAILED",
      publicMessage: `Migration ${FILE.replace(/\.sql$/, "")} failed: ${cause.message}`,
      cause,
    });
  },
  MIGRATION_DRIFT: () =>
    migrationDriftError({
      migration: FILE.replace(/\.sql$/, ""),
      file: `${MIGRATIONS}/${FILE}`,
      driftItems: [
        { kind: "+", detail: "column 'dc_posts.subtitle' present in DB" },
        { kind: "-", detail: "column 'dc_posts.summary' absent from DB" },
      ],
    }),
  DATABASE_NOT_BASELINED: () =>
    migrationDriftError({
      migration: "20261020_120000_000_initial",
      file: `${MIGRATIONS}/20261020_120000_000_initial.sql`,
      driftItems: [{ kind: "+", detail: "table 'dc_posts' present in DB" }],
      unadoptedDatabase: true,
    }),
  NEXTLY_MIGRATION_CONCURRENT_RUN: () =>
    concurrentRunError({ filename: FILE, direction: "up", partial: false }),
  // As `partialFailure` in `domains/schema/migrate/migration-transaction.ts` builds it.
  NEXTLY_MIGRATION_PARTIALLY_APPLIED: () => {
    const cause = new Error(
      'column "summary" of relation "dc_posts" already exists'
    );
    return new NextlyError({
      code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
      publicMessage:
        `${FILE} ran outside a transaction, and its statement 3 of 4 failed. ` +
        "The 2 statement(s) before it stayed applied, and were not undone. " +
        `If you finish its remaining statements by hand, mark it applied with \`nextly migrate:resolve --applied ${FILE}\` rather than running it again; ` +
        `if you reverse the statements that ran, run \`nextly migrate:resolve --failed-cleanup ${FILE}\` and then \`nextly migrate\` again.`,
      logMessage: `${FILE}: statement 3 of 4 failed: ${cause.message}`,
      logContext: {
        source: FILE,
        failedStatement: 3,
        statements: 4,
        reason: "partially-applied",
      },
      cause,
    });
  },
  // As `executeTransaction` in `domains/schema/migrate/migration-transaction.ts` has
  // `refusingNewDanglingReferences` throw it on SQLite.
  NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION: () =>
    new NextlyError({
      code: "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
      publicMessage:
        "This migration would leave 3 row(s) referencing rows that do not exist (dc_posts → dc_authors). It was rolled back, and nothing was applied.",
      logContext: {
        reason: "dangling-reference",
        added: [{ table: "dc_posts", parent: "dc_authors", rows: 3 }],
      },
    }),
  MIGRATION_IRREVERSIBLE: () =>
    refusalOf(
      { filename: FILE, downSql: "", transaction: true, statements: [] },
      { dialect: "postgresql", options: {} }
    ),
  // As `migrateDownCore` in `cli/commands/migrate-down.ts` throws it.
  PRODUCTION_ROLLBACK_UNCONFIRMED: () =>
    NextlyError.invalidInput({
      message:
        "Refusing to roll back in production without --yes. Prefer rolling forward with a corrective migration, or restore from backup. Re-run with --yes to override.",
      logContext: { reason: "production-needs-yes" },
    }),
  CHECKSUM_MISMATCH: () =>
    migrationFileEdited(
      FILE,
      "9f2c4e1a7b3d5f60812a4c6e8b0d2f4a6c8e0b2d4f6a8c0e2b4d6f8a0c2e4b6d",
      "3b5d7f9a1c3e5b7d9f1a3c5e7b9d1f3a5c7e9b1d3f5a7c9e1b3d5f7a9c1e3b5d"
    ),
  MISSING_SNAPSHOT: () => migrationSnapshotMissing(FILE, `${MIGRATIONS}/meta`),
  INVALID_SNAPSHOT: () => {
    try {
      parseSnapshotFile("{", "20261020_120000_add_posts.snapshot.json");
    } catch (error) {
      return migrationSnapshotInvalid(
        error instanceof Error ? error.message : String(error)
      );
    }
    throw new Error("expected the snapshot to be refused");
  },
  MIGRATIONS_FOLDER_UNREADABLE: () =>
    migrationsFolderUnreadable(
      MIGRATIONS,
      `EACCES: permission denied, scandir '${MIGRATIONS}'`
    ),
  MISSING_MIGRATION: () =>
    snapshotWithoutMigration(
      "20261020_120000_add_posts.snapshot.json",
      "20261020_120000_add_posts"
    ),
  SCHEMA_COMPARISON_FAILED: () =>
    schemaComparisonFailed("Connection terminated unexpectedly"),
  SCHEMA_DRIFT: () =>
    schemaChangeWithoutMigration(2, [
      "+ add_column dc_posts.subtitle (text)",
      "+ add_table dc_authors",
    ]),
  SETTINGS_CHANGE_WITHOUT_MIGRATION: () =>
    settingsChangeWithoutMigration(1, ["~ posts: labels.singular"]),
  BUILDER_DEFINITION_IGNORED: () => builderDefinitionIgnored("ui-schema.json"),
  // The refusals `nextly migrate` makes of the field-group transition, built as it throws them.
  FIELD_GROUP_STORAGE_NOT_MIGRATED: () =>
    fieldGroupStorageNotMigratedError(
      "20261119_120000_000_field_group_current_names.sql"
    ),
  FIELD_GROUP_HISTORY_BEHIND_STORAGE: () =>
    fieldGroupHistoryBehindStorageError(),
  FIELD_GROUP_HISTORY_NAMES_UNRECORDED: () =>
    fieldGroupHistoryNamesUnrecordedError(
      "20261101_120000_000_add_banner",
      ["fg_banner"],
      ["comp_card"]
    ),
  FIELD_GROUP_ROLLBACK_REFUSED: () =>
    rollbackRefusedError("20261119_120000_000_field_group_current_names"),
  FIELD_GROUP_ROLLBACK_HISTORY_UNREADABLE: () =>
    rollbackHistoryUnreadableError(
      "20261119_120000_000_field_group_current_names",
      "its snapshot cannot be read"
    ),
  FIELD_GROUP_TYPE_COLUMN_NOT_RECORDED: () =>
    fieldGroupTypeColumnNotRecordedError(["fg_banner"]),
  DATABASE_BEHIND_MIGRATIONS: () =>
    databaseBehindMigrations(2, [
      "- table dc_posts (created by 20261116_120000_000_create_posts)",
      "- column dc_tags.label (created by 20261116_120000_001_add_label)",
    ]),
  // The runner's own check, run for real on a file that holds a statement no transaction can.
  REFUSED_STATEMENT: () => {
    try {
      assertRunnableStatements(
        ["VACUUM"],
        "sqlite",
        "20261029_090000_compact.sql"
      );
    } catch (error) {
      return error;
    }
    throw new Error("expected the statements to be refused");
  },
  REQUIRED_COLUMN_HAS_NULLS: () =>
    requiredColumnMigrationRefusal(
      [
        {
          entity: { kind: "collection", slug: "posts" },
          field: "subtitle",
          count: 2,
          added: false,
        },
      ],
      { source: "20261103_101500_posts.sql", dialect: "postgresql" }
    ),
  REQUIRED_COLUMN_UNCOUNTED: () =>
    requiredColumnUncountedError({
      table: "dc_posts",
      field: "subtitle",
      cause: new Error("connection reset"),
    }),
  UNIQUE_COLUMN_HAS_REPEATS: () =>
    uniqueColumnRepeatsError(
      [
        {
          entity: { kind: "collection", slug: "profiles" },
          field: "person",
          table: "dc_profiles",
          column: "person",
          repeats: [
            { value: "3f2c9a1e-7b44-4d2a-9c61-0e5d8b7a2f10", entries: 2 },
          ],
          showValues: true,
        },
      ],
      "20261111_120000_profiles.sql"
    ),
  UNIQUE_INDEX_NAME_TAKEN: () =>
    uniqueIndexNameHeldError([
      "profiles.person (its index uq_dc_profiles_person is the name of the index on dc_people)",
    ]),
} satisfies ErrorCases;

/**
 * The causes that were codes of their own before the guides' documented code was kept for them:
 * each still has its own reading, so each still has its case, under the code it now ends as.
 */
export const MIGRATION_MERGED_CASES: Record<
  string,
  { code: CliErrorCode; make: ErrorCase }
> = {
  // Not a former code: the reading the code has when the count fails part-way through a file,
  // after statements before it ran.
  REQUIRED_COLUMN_UNCOUNTED_AT_A_STATEMENT: {
    code: "REQUIRED_COLUMN_UNCOUNTED",
    make: () =>
      uncountedAtStatement(
        requiredColumnUncountedError({
          table: "dc_posts",
          field: "subtitle",
          cause: new Error("connection reset"),
        }),
        "20261103_101500_posts.sql",
        "mysql",
        {
          index: 1,
          statements: [
            "UPDATE `dc_posts` SET `subtitle` = '' WHERE `id` = 'p2'",
            "ALTER TABLE `dc_posts` MODIFY COLUMN `subtitle` text NOT NULL",
          ],
          transaction: false,
        }
      ),
  },
  // Not a former code: the reading when the table is named through a qualifier that may reach
  // another schema, which nothing counts.
  REQUIRED_COLUMN_UNCOUNTED_THROUGH_A_QUALIFIER: {
    code: "REQUIRED_COLUMN_UNCOUNTED",
    make: () =>
      requiredColumnUncountedError({
        table: "archive.dc_posts",
        field: "subtitle",
        cause: undefined,
        through: "archive",
      }),
  },
  MIGRATION_ATTEMPT_UNFINISHED: {
    code: "NEXTLY_MIGRATION_PARTIALLY_APPLIED",
    make: () =>
      thrown(() =>
        assertNotPartiallyApplied(
          { filename: FILE, transaction: false },
          "postgresql",
          { findFileApplies: () => Promise.resolve([FAILED_ATTEMPT]) },
          "rerun"
        )
      ),
  },
  SQLITE_FOREIGN_KEYS_STILL_ON: {
    code: "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
    make: () =>
      new NextlyError({
        code: "NEXTLY_MIGRATION_FOREIGN_KEY_VIOLATION",
        publicMessage:
          "Foreign-key enforcement could not be switched off for this migration, because another transaction was open on the connection. Nothing was applied; re-run it once that transaction has finished.",
        logContext: { reason: "enforcement-still-on" },
      }),
  },
};
