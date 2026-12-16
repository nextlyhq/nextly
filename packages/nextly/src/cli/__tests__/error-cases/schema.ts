/**
 * Cases for the schema pipeline, the Builder's definitions and the PostgreSQL schema.
 *
 * @module cli/__tests__/error-cases/schema
 */
import { heldFieldsRefusal } from "../../../domains/schema/builder-save/left-save-fields";
import {
  rowsDivergedError,
  rowsWithoutTableError,
} from "../../../domains/schema/repair-columns/stop-errors";
import { clearLeftoverStorage } from "../../../domains/schema/services/leftover-storage";
import {
  assertAdapterPostgresSchema,
  refuseMovedInstallation,
  validatePostgresSchema,
} from "../../../domains/schema/services/postgres-schema";
import { NextlyError } from "../../../errors/nextly-error";
import { CliError } from "../../errors";
import { parseUiSchema } from "../../../schemas/_zod/ui-schema";

import { PROJECT, type ErrorCases } from "./types";

/** What `fn` throws; a case whose thrower returns has failed to reach its cause. */
function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

/** What `fn` rejects with; a case whose thrower resolves has failed to reach its cause. */
async function rejectedBy(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

export const SCHEMA_CASES = {
  // As `nextly repair-columns` stops on a collection's row whose table name is empty.
  REGISTRY_ROW_WITHOUT_TABLE: () =>
    rowsWithoutTableError([
      {
        kind: "collection",
        slug: "posts",
        registryTable: "dynamic_collections",
        codeOwned: false,
      },
    ]),
  // As `nextly repair-columns` stops on a field group the admin may repair.
  REGISTRY_ROW_DIVERGED: () =>
    rowsDivergedError([
      {
        kind: "fieldGroup",
        slug: "card",
        registryTable: "dynamic_components",
        codeOwned: false,
      },
    ]),
  // A Single created again after its first attempt was removed, whose field-group rows still name
  // its table as their parent. No table of its own stands, so no database is read: the rows found
  // elsewhere refuse the create before anything is dropped.
  CREATE_BLOCKED_BY_LEFTOVER_TABLE: () =>
    rejectedBy(() =>
      clearLeftoverStorage({
        adapter: {
          tableExists: async () => false,
          getDrizzle: () => undefined,
          getCapabilities: () => ({ dialect: "postgresql" }),
          dropTable: async () => undefined,
        },
        kind: "single",
        slug: "home",
        tableName: "single_home",
        makesJunctionTables: true,
        ownedElsewhere: async () => [{ table: "comp_hero", rows: 2 }],
        logger: { info: () => undefined },
        dropFamily: async () => undefined,
      })
    ),
  // Retired: nothing raises it now, so the case is the error as its last release printed it, which
  // the code's docs page keeps as its example.
  POSTGRES_SCHEMA_UNSUPPORTED: () =>
    new CliError("POSTGRES_SCHEMA_UNSUPPORTED", {
      what: 'db.postgres.schema is "tenant_a", but a PostgreSQL schema other than "public" is not supported yet.',
      why: 'Nextly can only create and migrate its tables in "public".',
      next: 'Remove db.postgres.schema (and any schema option on the database adapter), or set it to "public".',
    }),
  POSTGRES_SCHEMA_MOVED: () =>
    thrownBy(() => refuseMovedInstallation("tenant_a", ["public"], false)),
  POSTGRES_SCHEMA_MISMATCH: () =>
    thrownBy(() => assertAdapterPostgresSchema("public", "tenant_a")),
  POSTGRES_SCHEMA_INVALID: () =>
    thrownBy(() => validatePostgresSchema("Tenant-A")),
  // As `loadUiSchema` in `domains/schema/ui-schema/loader.ts` throws it for a file it cannot read.
  UI_SCHEMA_UNREADABLE: () =>
    new NextlyError({
      code: "NEXTLY_UI_SCHEMA_INVALID",
      publicMessage: `Failed to read ui-schema file at ${PROJECT}/ui-schema.json: EACCES: permission denied, open '${PROJECT}/ui-schema.json'`,
    }),
  // As `loadUiSchema` throws it for a file that does not parse, with the parser's message fixed
  // here, since its wording differs between Node versions.
  UI_SCHEMA_NOT_JSON: () =>
    new NextlyError({
      code: "NEXTLY_UI_SCHEMA_INVALID",
      publicMessage:
        'ui-schema.json is not valid JSON: Unexpected token \'}\', "{ "collections": [ }" is not valid JSON',
    }),
  // As `loadUiSchema` throws it, from the manifest schema's own issues for an entry it rejects.
  UI_SCHEMA_INVALID: () => {
    const result = parseUiSchema({
      collections: [{ slug: "Posts", fields: [] }],
    });
    if (result.success) throw new Error("expected the manifest to fail");
    const issues = result.error.issues
      .map(i => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    return new NextlyError({
      code: "NEXTLY_UI_SCHEMA_INVALID",
      publicMessage: `ui-schema.json failed validation: ${issues}`,
    });
  },
  // As `assertHeldToTheEnd` in `domains/schema/pipeline/schema-lock.ts` throws it.
  SCHEMA_LOCK_LOST: () =>
    NextlyError.serviceUnavailable({
      publicMessage:
        "db:sync finished, but could not keep the schema lock to the end: another run took " +
        "it while the work ran. Check the database before running it again.",
      logContext: { reason: "schema lock lost while held", command: "db:sync" },
    }),
  // As `assertSaveHoldKept` in `domains/schema/pipeline/save-hold-check.ts` throws it.
  COLLECTION_BEING_CHANGED: () =>
    new NextlyError({
      code: "COLLECTION_BEING_CHANGED",
      publicMessage:
        "This collection is being changed elsewhere. Try again in a moment.",
      logContext: { reason: "save-hold-lost" },
    }),
  // As `heldByRow` in `domains/schema/pipeline/schema-lock.ts` throws it.
  SCHEMA_LOCK_UNAVAILABLE: () =>
    NextlyError.serviceUnavailable({
      logMessage:
        "the schema lock row could not be established; refusing to run unprotected",
      logContext: {
        reason: "schema lock row missing",
        table: "nextly_schema_lock",
      },
    }),
  // As `interruptedBeforeStart` in `domains/schema/pipeline/schema-lock.ts` builds it.
  INTERRUPTED_BEFORE_START: () =>
    NextlyError.serviceUnavailable({
      publicMessage:
        "`nextly migrate` was interrupted before it started; nothing was changed.",
      logContext: {
        reason: "interrupted before the work started",
        command: "nextly migrate",
      },
    }),
  // As a Schema Builder save throws it: the text `nextly migrate` prints for the same state.
  NEXTLY_MIGRATION_HISTORY_REFUSED: () =>
    new NextlyError({
      code: "NEXTLY_MIGRATION_HISTORY_REFUSED",
      publicMessage:
        "Applied migration 20261106_120000_000_posts_create.sql was changed after it ran. Restore it as it was applied, or record the change with `nextly migrate:resolve --applied 20261106_120000_000_posts_create.sql`.",
      logContext: { refusedBy: "MIGRATION_TAMPERED" },
    }),
  // As `nextly migrate` is refused over a Builder save its database records as left part-way.
  BUILDER_SAVE_LEFT_PART_WAY: () =>
    NextlyError.conflict({
      reason: "state",
      message:
        'A Builder save was left part-way, so the database does not match its migrations yet: a Builder save of the collection "posts", started 2026-11-19T10:00:00.000Z on studio. To settle it, run `nextly migrate`, or start the app in development (`next dev`), on this project: either settles the save, or names what keeps it from being settled.',
      logContext: {
        reason: "builder-save-left-part-way",
        saves: ["builder-save-in-progress:collection:posts"],
      },
    }),
  // As a Builder save is refused while an earlier save's remaining migration files have not run.
  BUILDER_SAVE_EARLIER_LEFT: () =>
    NextlyError.conflict({
      reason: "state",
      message:
        'An earlier Builder save stopped between its migration files (collection "posts"), and the rest of them have not run yet. Start the app in development (`next dev`): its start finishes the previous save. Then save again.',
      logContext: {
        reason: "builder-save-pending-files",
        saves: ["collection:posts"],
      },
    }),
  // As a write of entries is refused over a field a Builder save left part-way holds, from the
  // refusal's own builder.
  BUILDER_SAVE_FIELD_UNSETTLED: () =>
    heldFieldsRefusal("collection", "posts", ["heading"]),
  // As a Builder save is refused over an earlier save's record that cannot be read.
  BUILDER_SAVE_RECORD_UNREADABLE: () =>
    NextlyError.conflict({
      reason: "state",
      message:
        'A Builder save of this collection was left part-way, and its record cannot be read. To clear it, first check that no Builder save is running, then remove the one row "builder-save-in-progress:collection:posts" from the nextly_meta table; the next save then records its own.',
      logContext: {
        reason: "builder-save-record-unreadable",
        key: "builder-save-in-progress:collection:posts",
      },
    }),
  // As a Schema Builder save throws it for a converted column nobody confirmed.
  NEXTLY_SCHEMA_CONVERSION_UNCONFIRMED: () =>
    new NextlyError({
      code: "NEXTLY_SCHEMA_CONVERSION_UNCONFIRMED",
      publicMessage:
        "dc_posts was made by an earlier Nextly version. This save brings it up to date: changes body from text to varchar(255). Review the save and confirm the conversion to write it.",
      logContext: { columns: ["body"] },
    }),
} satisfies ErrorCases;
