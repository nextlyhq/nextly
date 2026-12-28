/**
 * What a data run's writes hold back until it ends: one row per document
 * written, in `nextly_held_writes`.
 *
 * The restore write sends nothing per entry while a run is going: no
 * webhook, no in-process content event, no cache expiry. What it would have
 * done once its write committed is kept here instead, on the write's own
 * transaction ({@link holdWrite}), so a step that rolls back leaves nothing
 * held, and a run whose steps are taken by several processes, one pass after
 * another, still finds all of it when it ends. Its end counts the rows
 * ({@link heldCounts}), and a job expires the cached reads they name, once
 * ({@link heldExpiries}), then removes them ({@link forgetHeldWrites}).
 *
 * @module domains/data/held-effects/held-writes
 */
import type {
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";
import { z } from "zod";

import type {
  RevalidatePathTarget,
  RevalidationIntent,
  UnpublishedEntry,
} from "../../../revalidation/types";
import { HELD_WRITES_TABLE } from "../../../schemas/held-writes/table-name";
import type { DataImportedCount } from "../../webhooks/types";

/** Where a held document lives. */
export type HeldScopeKind = "collection" | "single";

/** Whether the run made the document or wrote over one the site held. */
export type HeldAction = "created" | "updated";

/** One document a run wrote, and what its write held back. */
export interface HeldWrite {
  scopeKind: HeldScopeKind;
  /** The collection's or Single's slug. */
  scopeSlug: string;
  entryId: string;
  action: HeldAction;
  /**
   * The cached reads the write made stale, as it would have expired them on
   * commit; undefined where the collection or Single opts out.
   */
  expires: RevalidationIntent | undefined;
}

/** The statements holding a write needs of its transaction. */
type HoldTx = Pick<TransactionContext, "selectOne" | "insert" | "update">;

/** The statements reading a run's rows need: a transaction's, or the pool's. */
export type HeldReadDb = Pick<TransactionContext, "select">;

/** The statement removing a run's rows needs. */
export type HeldDeleteDb = Pick<TransactionContext, "delete">;

/** The rows of one run, as every read and the removal name them. */
function ofRun(runId: string): WhereClause {
  return { and: [{ column: "runId", op: "=", value: runId }] };
}

/** One document of one run: the row's key. */
function heldRow(
  runId: string,
  write: Pick<HeldWrite, "scopeKind" | "scopeSlug" | "entryId">
): WhereClause {
  return {
    and: [
      { column: "runId", op: "=", value: runId },
      { column: "scopeKind", op: "=", value: write.scopeKind },
      { column: "scopeSlug", op: "=", value: write.scopeSlug },
      { column: "entryId", op: "=", value: write.entryId },
    ],
  };
}

/**
 * An intent as a JSON column stores it. Passed as text: the transactional
 * insert is a raw INSERT, and only some drivers turn an object bound to a JSON
 * column into JSON (SQLite does; mysql2 would not), while text is read back
 * by jsonb, json and text alike.
 */
function storedExpires(intent: RevalidationIntent | undefined): string | null {
  return intent === undefined ? null : JSON.stringify(intent);
}

/**
 * Hold `write` for run `runId`, on the write's own transaction. The same
 * document written twice in one run keeps one row: the action it was first
 * written with (a document the run made is still one it made), and the
 * cached reads both writes made stale.
 */
export async function holdWrite(
  tx: HoldTx,
  runId: string,
  write: HeldWrite
): Promise<void> {
  const held = await tx.selectOne<{ expires: unknown }>(HELD_WRITES_TABLE, {
    columns: ["expires"],
    where: heldRow(runId, write),
  });
  if (held === null) {
    await tx.insert(
      HELD_WRITES_TABLE,
      {
        run_id: runId,
        scope_kind: write.scopeKind,
        scope_slug: write.scopeSlug,
        entry_id: write.entryId,
        action: write.action,
        expires: storedExpires(write.expires),
        // Set here: the transactional insert is a raw INSERT, which does not
        // run the column's default.
        created_at: new Date(),
      },
      { returning: [] }
    );
    return;
  }
  const merged = mergeIntents([readExpires(held.expires), write.expires]);
  await tx.update(
    HELD_WRITES_TABLE,
    { expires: storedExpires(merged) },
    heldRow(runId, write)
  );
}

/** How many rows one read of a run's rows takes, so no read holds them all. */
const PAGE = 500;

/**
 * Each of a run's rows, a page at a time, in the key's order, as `columns`
 * name them. Paged by offset: a run's rows change only while it runs, and
 * they are read once it has ended.
 */
async function* heldRows<T>(
  db: HeldReadDb,
  runId: string,
  columns: string[]
): AsyncGenerator<T[]> {
  for (let offset = 0; ; offset += PAGE) {
    const rows = await db.select<T>(HELD_WRITES_TABLE, {
      columns,
      where: ofRun(runId),
      orderBy: [
        { column: "scopeKind", direction: "asc" },
        { column: "scopeSlug", direction: "asc" },
        { column: "entryId", direction: "asc" },
      ],
      limit: PAGE,
      offset,
    });
    if (rows.length > 0) yield rows;
    if (rows.length < PAGE) return;
  }
}

/** How many documents a run created and wrote over, per collection and per Single. */
export interface HeldCounts {
  collections: Record<string, DataImportedCount>;
  singles: Record<string, DataImportedCount>;
}

/** Whether a run's counts name any document at all. */
export function countsAny(counts: HeldCounts): boolean {
  return (
    Object.keys(counts.collections).length > 0 ||
    Object.keys(counts.singles).length > 0
  );
}

/**
 * What run `runId` wrote, counted from its rows: per collection and per
 * Single, how many documents it created and how many it wrote over.
 */
export async function heldCounts(
  db: HeldReadDb,
  runId: string
): Promise<HeldCounts> {
  // Kept by slug in maps, not in plain objects: a slug may name a property
  // every object has (`constructor`), which a lookup on an object would find
  // there instead of the slug's own count.
  const collections = new Map<string, DataImportedCount>();
  const singles = new Map<string, DataImportedCount>();
  for await (const rows of heldRows<{
    scopeKind: string;
    scopeSlug: string;
    action: string;
  }>(db, runId, ["scopeKind", "scopeSlug", "action"])) {
    for (const row of rows) {
      const scope = row.scopeKind === "single" ? singles : collections;
      const count = scope.get(row.scopeSlug) ?? { created: 0, updated: 0 };
      if (row.action === "created") count.created += 1;
      else count.updated += 1;
      scope.set(row.scopeSlug, count);
    }
  }
  // `fromEntries` defines each slug as the object's own property, whatever
  // it is called.
  return {
    collections: Object.fromEntries(collections),
    singles: Object.fromEntries(singles),
  };
}

/**
 * Every cached read run `runId`'s writes made stale, as one intent; undefined
 * when none did (each opted out, or the run held nothing).
 */
export async function heldExpiries(
  db: HeldReadDb,
  runId: string
): Promise<RevalidationIntent | undefined> {
  const intents: Array<RevalidationIntent | undefined> = [];
  for await (const rows of heldRows<{ expires: unknown }>(db, runId, [
    "expires",
  ])) {
    for (const row of rows) intents.push(readExpires(row.expires));
  }
  return mergeIntents(intents);
}

/** Remove run `runId`'s rows, once what they held has been done. */
export async function forgetHeldWrites(
  db: HeldDeleteDb,
  runId: string
): Promise<void> {
  await db.delete(HELD_WRITES_TABLE, ofRun(runId));
}

/** A stored intent's shape, checked as it is read back. */
const storedIntent = z.object({
  tags: z.array(z.string()),
  paths: z
    .array(
      z.object({
        path: z.string(),
        type: z.enum(["page", "layout"]).optional(),
      })
    )
    .optional(),
});

/**
 * A stored intent, read back: a JSON column hands back an object on some
 * dialects and text on others. One that does not parse as an intent reads as
 * none: it can only have come from outside this module, and an expiry is not
 * worth failing a run's end for.
 */
function readExpires(value: unknown): RevalidationIntent | undefined {
  if (value === null || value === undefined) return undefined;
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  const intent = storedIntent.safeParse(parsed);
  return intent.success ? intent.data : undefined;
}

/**
 * Several intents as one: every tag once, and every path once, in the order
 * first named. Undefined when they name nothing.
 *
 * An intent whose entry no visitor could read before its write or after it
 * (`unpublished`) left that entry's collection tag out, for whoever flushes it
 * to put back where a due release shows the entry (`withRevealedEntries`). The
 * merged intent keeps that question where one intent asks it, so a delete
 * that takes other entries with it still asks it of its own entry. An intent
 * asks it of one entry only, so where several do, each one's collection tag
 * is put back among the tags instead, as every doubt counts as public; and
 * where the tags already expire it, nothing is left to ask.
 */
export function mergeIntents(
  intents: ReadonlyArray<RevalidationIntent | undefined>
): RevalidationIntent | undefined {
  const tags = new Set<string>();
  const paths = new Map<string, RevalidatePathTarget>();
  for (const intent of intents) {
    if (intent === undefined) continue;
    for (const tag of intent.tags) tags.add(tag);
    for (const target of intent.paths ?? []) {
      paths.set(`${target.type ?? "page"} ${target.path}`, target);
    }
  }
  const { asked, putBack } = unpublishedOfMerged(intents, tags);
  for (const tag of putBack) tags.add(tag);
  if (tags.size === 0 && paths.size === 0 && asked === undefined) {
    return undefined;
  }
  return {
    tags: [...tags],
    ...(paths.size === 0 ? {} : { paths: [...paths.values()] }),
    ...(asked === undefined ? {} : { unpublished: asked }),
  };
}

/**
 * What the merged intent does with the unpublished entries its intents ask
 * about (`mergeIntents`): the one it still asks about, where exactly one is
 * asked about and `tags` leave its collection tag out; and the collection
 * tags it puts back, one for each entry where several are asked about.
 */
function unpublishedOfMerged(
  intents: ReadonlyArray<RevalidationIntent | undefined>,
  tags: ReadonlySet<string>
): { asked?: UnpublishedEntry; putBack: string[] } {
  const unpublished = intents.flatMap(intent =>
    intent?.unpublished === undefined ? [] : [intent.unpublished]
  );
  const [only, ...others] = unpublished;
  if (only === undefined) return { putBack: [] };
  if (others.length > 0) {
    return { putBack: unpublished.map(entry => entry.collectionTag) };
  }
  return tags.has(only.collectionTag)
    ? { putBack: [] }
    : { asked: only, putBack: [] };
}
