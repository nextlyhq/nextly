/**
 * "Schema changed by …": the Inbox item every super admin gets when a schema
 * change is applied to a production database, one per hour.
 *
 * Recorded after a change is committed, never inside it, by
 * {@link recordSchemaChangeNotices}. The recorder never throws into the apply
 * it reports.
 *
 * @module domains/schema/journal/schema-change-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import type { Logger } from "../../../shared/types";
import { defineNoticeKind } from "../../notices/notice-kinds";
import type { NoticesService } from "../../notices/notices-service";

/** What one person's item for an hour says, as recorded for them. */
const schemaChangedData = z.object({
  /** The people who applied the hour's changes, by name, the reader left out. */
  people: z.array(z.string()),
  /** Whether a change of the hour was applied with no person behind it. */
  byDeploy: z.boolean(),
  /** What the hour's changes touched, by the name people see. */
  changed: z.array(z.string()),
  /** How many changes the hour holds. */
  changes: z.number().int().nonnegative(),
});

/** The snapshot of one person's schema-change item. */
export type SchemaChangedData = z.infer<typeof schemaChangedData>;

/** The kind: a For-you item for super admins. */
export const SCHEMA_CHANGED_NOTICE = defineNoticeKind<SchemaChangedData>({
  key: "schema.changed",
  intent: "activity",
  label: "Schema changed",
  subjectType: "schema",
  data: schemaChangedData,
  render: () => ({ title: "" }),
});

/** What the recorder needs to read the journal and write the items. */
export interface SchemaChangeNoticeDeps {
  adapter: DrizzleAdapter;
  logger: Logger;
  /** The notices service; built on `adapter` where none is given. */
  notices?: NoticesService;
  /** When the change was applied; now where not given. */
  at?: Date;
}

/**
 * Record, or update, each super admin's item for the hour of a change just
 * applied, when the database is production's. Never throws.
 */
export async function recordSchemaChangeNotices(
  _deps: SchemaChangeNoticeDeps
): Promise<void> {
  // Not yet recorded.
}

/**
 * The same, for a writer that holds no adapter of its own (the push
 * pipeline's journal): on the running site's adapter, where it has one.
 * Never throws.
 */
export async function afterSchemaChangeApplied(_at?: Date): Promise<void> {
  // Not yet recorded.
}
