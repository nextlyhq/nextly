/**
 * Rebuild the whole record of which media items content uses, from what the
 * content tables hold: `nextly media reindex-usage`.
 *
 * For an install whose content was written before the record existed, and
 * after a restore, when the record and the content no longer describe the
 * same thing. Every document is read the way a write reads it
 * (`stored-document-usage`), so a rebuilt record is the one the writes would
 * have kept.
 *
 * The record is emptied first and the marker that says it is complete is
 * taken away until the rebuild has read every document, so a rebuild that
 * stops part way leaves the record saying it is still being built rather
 * than reading as complete. A write made while it runs records its own
 * document as it always does. The rebuild reads each document on a
 * transaction that first locks its row, so it waits for a write to it that
 * is still open and reads what that write committed, rather than reading
 * the document as it was and writing that over the write's record.
 *
 * Two rebuilds may run at once. The one that began last empties the record
 * under the other, so only it may mark the record complete: the other ends
 * saying so, before the next collection or Single it would read.
 *
 * @module domains/media/usage/reindex-usage
 */

import { randomUUID } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { NextlyError } from "../../../errors/nextly-error";
import { MEDIA_USAGE_TABLE } from "../../../schemas/media-usage/table-name";

import { indexKeptAddresses } from "./address-uses";
import { recordEmailTemplateUsage } from "./email-template-usage";
import {
  lockDocument,
  MEDIA_USAGE_REBUILD_KEY,
  MEDIA_USAGE_RECORDED_KEY,
} from "./media-usage-store";

/** What the rebuild reads and writes through. */
export interface ReindexUsageDeps {
  adapter: Pick<
    DrizzleAdapter,
    | "select"
    | "delete"
    | "transaction"
    | "tableExists"
    | "count"
    | "getCapabilities"
  >;
  /** Each collection's slug, and the rebuild of its entries. */
  collections: {
    slugs(): Promise<string[]>;
    rebuild(slug: string, heldLanguages: readonly string[]): Promise<number>;
  };
  /** Each Single's slug, and the rebuild of it. */
  singles: {
    slugs(): Promise<string[]>;
    rebuild(slug: string, heldLanguages: readonly string[]): Promise<boolean>;
  };
  /** Where the record's completeness is kept. */
  meta: {
    upsert(key: string, value: unknown, executor?: unknown): Promise<void>;
    delete(key: string, executor?: unknown): Promise<void>;
    get<T>(key: string): Promise<T | null>;
    compareAndSet(
      key: string,
      expected: unknown,
      next: unknown,
      executor?: unknown
    ): Promise<boolean>;
  };
  /**
   * The languages the site's field groups hold content in, whatever the
   * configuration lists (`fieldGroupLanguages`): asked once, for every document.
   */
  heldLanguages: () => Promise<readonly string[]>;
  /** Told each collection's and Single's progress. */
  say?: (line: string) => void;
}

/** What a rebuild read and wrote. */
export interface ReindexUsageResult {
  /** The documents read: entries, Singles and email templates. */
  documents: number;
  /** The rows the record holds afterwards. */
  rows: number;
}

/** How many templates' ids one read pages through. */
const TEMPLATE_PAGE = 200;

async function rebuildTemplates(
  adapter: ReindexUsageDeps["adapter"]
): Promise<number> {
  if (!(await adapter.tableExists("email_templates"))) return 0;
  let read = 0;
  let after: string | undefined;
  for (;;) {
    const rows = await adapter.select<{ id: string }>("email_templates", {
      columns: ["id"],
      ...(after === undefined
        ? {}
        : { where: { and: [{ column: "id", op: ">", value: after }] } }),
      orderBy: [{ column: "id", direction: "asc" }],
      limit: TEMPLATE_PAGE,
    });
    const { maxParamsPerQuery } = adapter.getCapabilities();
    for (const row of rows) {
      // Each template on a transaction of its own that locks its row first,
      // before it reads anything, so a save of it that is in flight finishes
      // before the rebuild reads what the save left (`lockDocument`).
      await adapter.transaction(async tx => {
        await lockDocument(tx, "email_templates", String(row.id));
        await recordEmailTemplateUsage(tx, String(row.id), maxParamsPerQuery);
      });
    }
    if (rows.length > 0) {
      read += rows.length;
      after = String(rows[rows.length - 1].id);
    }
    if (rows.length < TEMPLATE_PAGE) return read;
  }
}

/** The refusal of a rebuild another began after. */
function overtaken(): NextlyError {
  return NextlyError.conflict({
    message:
      "Another run of `nextly media reindex-usage` began while this one was reading, so this one did not mark the record complete. The other completes it when it ends; run this again if it was stopped.",
    logContext: {
      reason: "media-usage-rebuild-overtaken",
      table: MEDIA_USAGE_TABLE,
    },
  });
}

/**
 * Empty the record, read every collection entry, Single and email template
 * into it, and mark it complete. Refused, changing nothing, before
 * `nextly migrate` has created the record's table.
 */
export async function reindexMediaUsage(
  deps: ReindexUsageDeps
): Promise<ReindexUsageResult> {
  const { adapter } = deps;
  await assertUsageTableExists(adapter);
  const rebuild = { rebuild: randomUUID() };
  // One transaction, the name first: a rebuild that begins or ends meanwhile
  // waits for the name's row, so no other's rows are ever emptied after it has
  // begun, and no mark another set stands over a record emptied here.
  await adapter.transaction(async tx => {
    const db = tx.getDrizzle();
    await deps.meta.upsert(MEDIA_USAGE_REBUILD_KEY, rebuild, db);
    await deps.meta.delete(MEDIA_USAGE_RECORDED_KEY, db);
    await tx.delete(MEDIA_USAGE_TABLE, {
      and: [{ column: "id", op: "IS NOT NULL" }],
    });
  });
  // Stops a rebuild another has overtaken before it writes much of what it
  // reads over what the other wrote.
  const assertLast = async (): Promise<void> => {
    const last = await deps.meta.get<{ rebuild?: unknown }>(
      MEDIA_USAGE_REBUILD_KEY
    );
    if (last?.rebuild !== rebuild.rebuild) throw overtaken();
  };
  // Every address a Replace kept a file for, indexed before any document is
  // read, so content still naming one is recorded as its item's use however
  // long ago the Replace was.
  await indexKeptAddresses(adapter);

  const heldLanguages = await deps.heldLanguages();
  let documents = 0;
  for (const slug of await deps.collections.slugs()) {
    await assertLast();
    const read = await deps.collections.rebuild(slug, heldLanguages);
    deps.say?.(`Collection ${slug}: ${read} entr${read === 1 ? "y" : "ies"}.`);
    documents += read;
  }
  for (const slug of await deps.singles.slugs()) {
    await assertLast();
    if (await deps.singles.rebuild(slug, heldLanguages)) {
      deps.say?.(`Single ${slug}.`);
      documents += 1;
    }
  }
  const templates = await rebuildTemplates(adapter);
  deps.say?.(`Email templates: ${templates}.`);
  documents += templates;

  // One statement asks whether this rebuild is still the last to begin and
  // claims its end, and the mark commits with it: a rebuild that begins now
  // waits for the claimed row, then takes the mark away.
  const rebuiltAt = new Date().toISOString();
  const completed = await adapter.transaction(async tx => {
    const db = tx.getDrizzle();
    const ended = { ...rebuild, rebuiltAt };
    if (
      !(await deps.meta.compareAndSet(
        MEDIA_USAGE_REBUILD_KEY,
        rebuild,
        ended,
        db
      ))
    ) {
      return false;
    }
    await deps.meta.upsert(MEDIA_USAGE_RECORDED_KEY, ended, db);
    return true;
  });
  if (!completed) throw overtaken();
  const rows = await adapter.count(MEDIA_USAGE_TABLE);
  return { documents, rows };
}

/**
 * Refuses, changing nothing, a rebuild before `nextly migrate` has created the
 * record's table: the rebuild and its plan alike.
 */
export async function assertUsageTableExists(
  adapter: Pick<ReindexUsageDeps["adapter"], "tableExists">
): Promise<void> {
  if (await adapter.tableExists(MEDIA_USAGE_TABLE)) return;
  throw NextlyError.conflict({
    reason: "state",
    message:
      "The media usage table does not exist yet. Run `nextly migrate` to create it, then run this again.",
    logContext: { table: MEDIA_USAGE_TABLE },
  });
}

/** What a rebuild would do, worked out without changing anything. */
export interface ReindexUsagePlan {
  /** The rows the record holds now, which the rebuild replaces. */
  rowsNow: number;
  /** The collections whose entries it reads. */
  collections: string[];
  /** The Singles it reads. */
  singles: string[];
  /** The email templates it reads. */
  templates: number;
}

/**
 * `reindexMediaUsage`'s plan, read-only: refused where the rebuild is, and
 * otherwise the rows the record holds now and the sources the rebuild reads,
 * from the same slug lists. What the rebuilt record holds is not worked out:
 * a rebuild reads each document to find it.
 */
export async function planMediaUsageReindex(deps: {
  adapter: Pick<ReindexUsageDeps["adapter"], "tableExists" | "count">;
  collections: Pick<ReindexUsageDeps["collections"], "slugs">;
  singles: Pick<ReindexUsageDeps["singles"], "slugs">;
}): Promise<ReindexUsagePlan> {
  const { adapter } = deps;
  await assertUsageTableExists(adapter);
  return {
    rowsNow: await adapter.count(MEDIA_USAGE_TABLE),
    collections: await deps.collections.slugs(),
    singles: await deps.singles.slugs(),
    templates: (await adapter.tableExists("email_templates"))
      ? await adapter.count("email_templates")
      : 0,
  };
}
