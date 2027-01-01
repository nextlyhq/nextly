/**
 * The refusal `nextly migrate` and the production boot step make before they
 * change anything: the configuration holds changes no migration records
 * (`unwritten-changes.ts`). It reads the database only to compare the
 * settings and permissions a snapshot written before they were recorded says
 * nothing about, once the database's first run on this release has recorded
 * them, and to tell a project whose database already holds its tables that
 * `migrate:baseline` comes first.
 *
 * Read-only, and called before the schema lock: taking the lock creates its
 * table, and a refused run changes nothing.
 *
 * **Runtime restriction (F11):** CLI and boot only; never import from runtime
 * code.
 *
 * @module domains/schema/migrate/refuse-unwritten-changes
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { SupportedDialect } from "@nextlyhq/adapter-drizzle/types";

import { APP_OWNER } from "../../../plugins/permissions/collect-permissions";
import type { EntitySettingsChange } from "../migrate-create/entity-settings";
import {
  collationsNotRecordedNotice,
  translationsNotRecordedNotice,
} from "../pending/pending-changes";
import type { Operation } from "../pipeline/diff/types";

import { configurationRegistryRows } from "./first-run";
import { unverifiableHistoryNotice } from "./hand-written-history";
import { livePermissions, readRegistryRecord } from "./registry-record";
import { rowsBehindSource, type RowsBySlug } from "./registry-writer";
import {
  livePermissionsByOwner,
  unwrittenChangesError,
  unwrittenChangesOf,
  type RecordedInDatabase,
  type UnwrittenChangesArgs,
} from "./unwritten-changes";

/** What the refusal reads: the declared schema's inputs and the database. */
export type RefuseUnwrittenChangesArgs = Omit<
  UnwrittenChangesArgs,
  "recorded" | "logger"
> & {
  adapter: DrizzleAdapter;
  dialect: SupportedDialect;
  logger: {
    warn(message: string): void;
    error(message: string): void;
    debug?(message: string): void;
  };
};

/**
 * What the app's migration inputs (`appMigrationInputs`) read from the database a command runs
 * against, read only: the one reading for every command that compares the declared schema with a
 * database, so each declares the same app schema for it.
 */
export function appInputsFromDatabase(
  adapter: DrizzleAdapter,
  dialect: SupportedDialect
): Required<
  Pick<UnwrittenChangesArgs, "firstFieldGroupNaming" | "entityProvenance">
> {
  return {
    // A project with no migration yet is named under the field-group names its database holds,
    // as `migrate:create` writes its first migration under them.
    firstFieldGroupNaming: async () => {
      const { standingRegistryNaming } = await import(
        "../../field-groups/services/field-group-new-site"
      );
      return standingRegistryNaming(adapter);
    },
    // Which plugin each entity the registries record belongs to, so a departed plugin's
    // entities recorded before snapshots named their plugin are kept, not read as removed.
    entityProvenance: async () => {
      const { readEntityProvenance } = await import(
        "../migrate-create/departed-plugin-entities"
      );
      return readEntityProvenance(adapter.getDrizzle(), dialect);
    },
  };
}

/**
 * Throws the refusal naming every change the configuration holds that no
 * migration records, before anything is changed; returns where there is none. Where the history is
 * unverifiable none can be named, and the run is told so and goes on: a deployed database must not
 * lack a column with nobody told that it was not looked for.
 */
export async function refuseUnwrittenChanges(
  args: RefuseUnwrittenChangesArgs
): Promise<void> {
  const changes = await unwrittenChangesOf({
    ...args,
    recorded: (_entities, newest) => recordedInDatabase(args, newest),
    ...appInputsFromDatabase(args.adapter, args.dialect),
  });
  const error = unwrittenChangesError(changes, {
    baselineFirst:
      changes.noSnapshot &&
      (await holdsAnyAddedTable(args.adapter, changes.tables)),
  });
  if (error !== undefined) throw error;
  if (changes.unverifiable !== undefined) {
    args.logger.warn(unverifiableHistoryNotice(changes.unverifiable));
  }
  if (changes.besideNotRecorded !== undefined) {
    args.logger.warn(translationsNotRecordedNotice(changes.besideNotRecorded));
  }
  // A collation the newest snapshot never recorded: a notice, as for the files above, never a
  // refusal, so an upgrade with an unchanged configuration still migrates and starts.
  if (changes.collationsNotRecorded !== undefined) {
    args.logger.warn(
      collationsNotRecordedNotice(changes.collationsNotRecorded)
    );
  }
}

/** `tableExists`, where the adapter has it. */
function tableExistsOf(
  adapter: DrizzleAdapter
): ((table: string) => Promise<boolean>) | undefined {
  const { tableExists } = adapter as unknown as {
    tableExists?: (table: string) => Promise<boolean>;
  };
  return typeof tableExists === "function"
    ? (table: string) => tableExists.call(adapter, table)
    : undefined;
}

/**
 * Whether the database already holds a table the comparison names as added:
 * a project made by `db:sync` or a development start, whose history has to
 * begin from those tables rather than create them.
 */
async function holdsAnyAddedTable(
  adapter: DrizzleAdapter,
  tables: readonly Operation[]
): Promise<boolean> {
  const exists = tableExistsOf(adapter);
  if (exists === undefined) return false;
  for (const op of tables) {
    if (op.type === "add_table" && (await exists(op.table.name))) return true;
  }
  return false;
}

/**
 * The settings and permissions the database records, once its first run on
 * this release has recorded them (the registry record exists); undefined
 * before that run, whose silence names nothing.
 *
 * Read from the record's baseline, which is written once and never changes:
 * the live rows are rewritten by every development start and plugin install,
 * and compared with those a change already made in development names nothing.
 *
 * - Settings: each code-first entity the writer would rewrite from the
 *   configuration, judged against the row the record kept.
 * - Permissions: the app's and each plugin's as the record kept them. A
 *   record written before owners were kept gives its slugs alone.
 *
 * The record keeps the permissions of its own point. Where a migration
 * applied since (`newest` is not that point) and its snapshot records no
 * permissions, the run that applied it added the ones then declared, which
 * the record cannot hold; there the live rows are read instead.
 */
async function recordedInDatabase(
  args: RefuseUnwrittenChangesArgs,
  newest: string | null
): Promise<RecordedInDatabase | undefined> {
  const exists = tableExistsOf(args.adapter);
  if (exists === undefined || !(await exists("nextly_meta"))) return undefined;
  const db = args.adapter.getDrizzle();
  const record = await readRegistryRecord(db, args.dialect);
  if (record === undefined) return undefined;
  const { baseline } = record;
  const live = async () =>
    livePermissionsByOwner(await livePermissions(db, args.dialect), APP_OWNER);
  // A record with no baseline was written at a point whose snapshot carries
  // the settings, so only permissions can be asked here: the ones the record
  // kept, or the live ones under a record written before it kept any.
  if (baseline === undefined) {
    return {
      settingsDiffer: await settingsBehindConfiguration(args),
      permissions:
        record.ownedPermissions === undefined ||
        snapshotAppliedSince(record.point, newest)
          ? await live()
          : livePermissionsByOwner(record.ownedPermissions, APP_OWNER),
    };
  }
  const settingsDiffer = await settingsBehindConfiguration(args, baseline);
  if (snapshotAppliedSince(record.point, newest)) {
    return { settingsDiffer, permissions: await live() };
  }
  return {
    settingsDiffer,
    ...(baseline.ownedPermissions === undefined
      ? { permissionSlugs: baseline.permissions }
      : {
          permissions: livePermissionsByOwner(
            baseline.ownedPermissions,
            APP_OWNER
          ),
        }),
  };
}

/**
 * Whether a migration with a snapshot (`newest`, its base name) applied after
 * the record's point. Base names begin with their timestamp, so they sort in
 * the order the migrations run. A point later than the newest snapshot is a
 * migration written without one (the per-language table a schema change
 * creates or extends, written with it), which records nothing the record does
 * not, so the record's own permissions still hold there. Exported for its
 * unit test, which pins the order rule.
 */
export function snapshotAppliedSince(
  point: string | null,
  newest: string | null
): boolean {
  if (newest === null) return false;
  return point === null || newest > point;
}

/**
 * Each code-first entity whose registry row differs from what the
 * configuration declares: the row the record kept (`kept`), or the live one
 * where the record kept none.
 */
async function settingsBehindConfiguration(
  args: RefuseUnwrittenChangesArgs,
  kept?: RowsBySlug
): Promise<EntitySettingsChange[]> {
  const { behind } = await rowsBehindSource(
    {
      kind: "snapshot",
      file: "the configuration",
      entities: configurationRegistryRows(args.config),
    },
    {
      adapter: args.adapter,
      logger: {
        debug: m => args.logger.debug?.(m),
        info: m => args.logger.debug?.(m),
        warn: m => args.logger.warn(m),
        error: m => args.logger.error(m),
      },
    },
    kept
  );
  return behind
    .filter(row => row.row === "differs")
    .map(row => ({
      kind: row.kind,
      slug: row.slug,
      changes: [
        "differs from the settings the database recorded",
        ...row.missingFields.map(name => `fields.${name} (added)`),
        ...row.extraFields.map(name => `fields.${name} (removed)`),
      ],
    }));
}
