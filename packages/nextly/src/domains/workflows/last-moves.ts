/**
 * Each part's last move, as the review state read names it: the latest workflow event in the record
 * of content events that involved the part, in the document's current life. An assignment is left
 * out, since it moves nothing; every other workflow event (a step, a withdrawn approval, a deploy
 * that renamed or removed a stage, a discard, a publish closing review) moved the part or closed
 * its review.
 *
 * One read decides which event is a part's last move (`readLatestMoves`), for one document or for
 * a list's page of them: the latest event's id for each document and part, then those events, each
 * selecting only the columns its reader names. So a document's review read (`lastMovesOn`, on the
 * caller's transaction, so it agrees with the review state read beside it), a list's rows and the
 * waiting list's items (`rowLastMovesOf`) name the same move, in two statements per 500 documents
 * of each collection or Single.
 *
 * @module domains/workflows/last-moves
 */
import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";
import { and, eq, inArray, isNull, like, max, ne } from "drizzle-orm";

import {
  contentEventsTables,
  SHARED_PART,
  type ContentEventActorKind,
} from "../../schemas/content-events";
import type { ContentEventActor } from "../content-events/actor";

import type { ReviewDocument } from "./review-state-repository";
import { workflowEventKind } from "./steps";

/**
 * A part's last move: the kind it was recorded as (`workflow-submit`), who made it and when, the
 * stages it moved from and to, and the comment given with it.
 */
export interface LastMove {
  kind: string;
  actor: ContentEventActor;
  at: Date;
  /** Null where the event names no single stage it left. */
  from: string | null;
  /** Null where the part's review state went with the move (a discard, a detach). */
  to: string | null;
  comment: string | null;
}

/**
 * A listed row's part's last move, as a list draws its stage: the kind it was recorded as, when,
 * and the stage it moved into. A narrower view of {@link LastMove}, read by the same read.
 */
export type RowLastMove = Pick<LastMove, "kind" | "at" | "to">;

/** The kinds every workflow event is named with: `workflow-` and its own name. */
const WORKFLOW_KINDS = "workflow-%";

/** Ids bound per statement, of documents or of events: SQLite binds 999 at most, the lowest. */
const IDS_PER_READ = 500;

/** A stored event, as the document's review read selects it. */
interface MoveRow {
  id: string;
  kind: string;
  actorKind: ContentEventActorKind;
  actorId: string | null;
  actorPrincipalKind: string | null;
  actorName: string | null;
  occurredAt: Date | string | number;
  fromState: string | null;
  toState: string | null;
  note: string | null;
}

/** A stored event, as a list's rows select it. */
type RowMoveRow = Pick<MoveRow, "id" | "kind" | "occurredAt" | "toState">;

type Rows<T> = Promise<T[]>;

/** The Drizzle query builders this read uses, in the form all three dialects share. */
interface MovesDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      innerJoin(
        table: unknown,
        on: unknown
      ): {
        where(condition: unknown): {
          groupBy(...columns: unknown[]): Rows<Record<string, unknown>>;
        };
      };
      where(condition: unknown): Rows<Record<string, unknown>>;
    };
  };
}

/** What the read is made on: a transaction, or the pool, each handing out its Drizzle instance. */
type MovesSource = Pick<TransactionContext, "getDrizzle">;

/** The documents of one collection or Single whose parts' last moves are read. */
interface MovesScope {
  scopeKind: ReviewDocument["scopeKind"];
  scopeSlug: string;
  entryIds: readonly string[];
}

/** The content events tables' columns, of the dialect read. */
type EventColumns = ReturnType<
  typeof contentEventsTables
>["nextlyContentEvents"];

/** The content events tables, of the dialect read. */
type EventTables = ReturnType<typeof contentEventsTables>;

/** A document's part a latest event is the last move of. */
interface MovedPart {
  entryId: string;
  part: string | null;
}

/**
 * The latest workflow event other than an assignment of each part of the documents `entryIds`,
 * by event id, with the parts it is the last move of: one event can move several parts of a
 * document at once. Ids are time-ordered, so the greatest is the latest.
 */
async function latestEventIds(
  db: MovesDb,
  tables: EventTables,
  scope: Omit<MovesScope, "entryIds">,
  entryIds: readonly string[]
): Promise<Map<string, MovedPart[]>> {
  const { nextlyContentEvents: e, nextlyContentEventParts: p } = tables;
  const latest = await db
    .select({ entryId: e.subjectId, part: p.part, id: max(e.id) })
    .from(e)
    .innerJoin(p, eq(p.eventId, e.id))
    .where(
      and(
        eq(e.subjectKind, scope.scopeKind),
        eq(e.subjectSlug, scope.scopeSlug),
        entryIds.length === 1
          ? eq(e.subjectId, entryIds[0])
          : inArray(e.subjectId, [...entryIds]),
        isNull(e.endedBy),
        like(e.kind, WORKFLOW_KINDS),
        ne(e.kind, workflowEventKind("assign"))
      )
    )
    .groupBy(e.subjectId, p.part);
  const partsOf = new Map<string, MovedPart[]>();
  for (const row of latest) {
    if (typeof row.id !== "string") continue;
    const part = String(row.part);
    const moved = partsOf.get(row.id) ?? [];
    moved.push({
      entryId: String(row.entryId),
      part: part === SHARED_PART ? null : part,
    });
    partsOf.set(row.id, moved);
  }
  return partsOf;
}

/**
 * The last move of each part of `scope`'s documents that has one, by document and then by part
 * (null for the shared part): the one rule both readers name a part's last move by. Two
 * statements per 500 documents: the latest event of each document's parts (`latestEventIds`),
 * then those events, with the columns `columns` names of them, made into what each reader is told
 * by `toMove`.
 */
async function readLatestMoves<Row extends { id: string }, Move>(
  source: MovesSource,
  dialect: SupportedDialect,
  scope: MovesScope,
  columns: (e: EventColumns) => Record<string, unknown>,
  toMove: (row: Row) => Move
): Promise<Map<string, Map<string | null, Move>>> {
  const tables = contentEventsTables(dialect);
  const e = tables.nextlyContentEvents;
  const db = source.getDrizzle<MovesDb>();
  const moves = new Map<string, Map<string | null, Move>>();
  const place = (moved: MovedPart, move: Move) => {
    const ofDocument = moves.get(moved.entryId) ?? new Map();
    ofDocument.set(moved.part, move);
    moves.set(moved.entryId, ofDocument);
  };
  for (const chunk of chunksOf([...new Set(scope.entryIds)])) {
    const partsOf = await latestEventIds(db, tables, scope, chunk);
    for (const ids of chunksOf([...partsOf.keys()])) {
      const events = (await db
        .select({ id: e.id, ...columns(e) })
        .from(e)
        .where(inArray(e.id, ids))) as unknown as Row[];
      for (const event of events) {
        const move = toMove(event);
        for (const moved of partsOf.get(event.id) ?? []) place(moved, move);
      }
    }
  }
  return moves;
}

/** `values` in runs of at most 500, one statement's worth each. */
function chunksOf(values: readonly string[]): string[][] {
  const chunks: string[][] = [];
  for (let at = 0; at < values.length; at += IDS_PER_READ) {
    chunks.push(values.slice(at, at + IDS_PER_READ));
  }
  return chunks;
}

/** When an event happened, as each dialect's driver hands it back. */
function dateOf(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * The last move of each part of `document` that has one, keyed by part (null for the shared
 * part), read on `tx`.
 */
export async function lastMovesOn(
  tx: TransactionContext,
  dialect: SupportedDialect,
  document: ReviewDocument
): Promise<Map<string | null, LastMove>> {
  const moves = await readLatestMoves<MoveRow, LastMove>(
    tx,
    dialect,
    {
      scopeKind: document.scopeKind,
      scopeSlug: document.scopeSlug,
      entryIds: [document.entryId],
    },
    e => ({
      kind: e.kind,
      actorKind: e.actorKind,
      actorId: e.actorId,
      actorPrincipalKind: e.actorPrincipalKind,
      actorName: e.actorName,
      occurredAt: e.occurredAt,
      fromState: e.fromState,
      toState: e.toState,
      note: e.note,
    }),
    event => ({
      kind: event.kind,
      actor: actorOf(event),
      at: dateOf(event.occurredAt),
      from: event.fromState,
      to: event.toState,
      comment: event.note,
    })
  );
  return moves.get(document.entryId) ?? new Map();
}

/**
 * The last move of each part of the documents `entryIds` of one collection or Single (`scope`),
 * by document and then by part (null for the shared part), read for a list's page at once on the
 * pool: only the kind, the time and the stage moved into, which is what a list draws a stage's
 * kind from. A collection list reads its page's rows; the waiting list reads its page's items,
 * once for each collection and each Single the page holds.
 */
export function rowLastMovesOf(
  source: MovesSource,
  dialect: SupportedDialect,
  scope: Pick<ReviewDocument, "scopeKind" | "scopeSlug">,
  entryIds: readonly string[]
): Promise<Map<string, Map<string | null, RowLastMove>>> {
  return readLatestMoves<RowMoveRow, RowLastMove>(
    source,
    dialect,
    { scopeKind: scope.scopeKind, scopeSlug: scope.scopeSlug, entryIds },
    e => ({ kind: e.kind, occurredAt: e.occurredAt, toState: e.toState }),
    event => ({
      kind: event.kind,
      at: dateOf(event.occurredAt),
      to: event.toState,
    })
  );
}

/** The actor as the event was recorded with it. */
function actorOf(row: MoveRow): ContentEventActor {
  const name = row.actorName;
  if (row.actorKind === "system") return { kind: "system", name };
  if (row.actorKind === "principal") {
    return {
      kind: "principal",
      principalKind: row.actorPrincipalKind ?? "",
      id: row.actorId ?? "",
      name,
    };
  }
  return { kind: row.actorKind, id: row.actorId ?? "", name };
}
