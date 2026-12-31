/**
 * One editor's claim on one document: taking it, keeping it, and giving it up.
 *
 * Two authors opening the same entry is what this exists for. Without it the
 * second save silently overwrites the first, and neither author is told.
 *
 * ## The claim is decided by the database, never by this process
 *
 * Every liveness comparison is a SQL expression the database evaluates itself.
 * Contenders sit on different machines — under serverless, a different instance
 * per request — whose clocks disagree, so a claim written from one clock and
 * judged against another is decided by that skew rather than by who holds the
 * lock. Asking the database for both sides puts every comparison in one frame
 * of reference.
 *
 * ## A claim is an ACQUISITION, not a person
 *
 * Every claim carries a token minted when it was taken, and every heartbeat and
 * release must present it. Ownership alone is not enough: one author with the
 * document open in two tabs holds two claims under one user id, and a release
 * from the tab they closed would otherwise delete the claim the other tab is
 * still editing under — leaving that tab believing it is protected while
 * somebody else takes the document.
 *
 * ## Why a takeover is allowed here and refused by the migration lock
 *
 * They share a clock and a TTL derivation, and nothing else. That lock guards
 * DDL, where stealing a live claim means two concurrent migrations corrupting a
 * schema, so it never steals. This one mediates two people, where refusing
 * forever would mean a closed laptop locking a document until its lease runs
 * out with no way to ask for it back.
 *
 * ## A request to edit is a lease too
 *
 * A second author locked out of a document may say they are waiting, and the
 * holder is told so on their next heartbeat. It is a COURTESY and not a consent
 * gate: it moves nothing, answers nothing and cannot be refused, and the lease
 * expiring stays the only thing that transfers the document. It is held on a
 * lease of its own for the same reason the claim is — so that "somebody is
 * waiting" is a fact about right now rather than about the past, and a
 * requester who closed the tab stops nudging a holder they are no longer
 * waiting on.
 *
 * ## A takeover is the one thing recorded
 *
 * Displacing a live holder writes one event to the document's history, on the
 * same transaction that replaces the claim, so a takeover whose event cannot
 * be written does not happen. Claims, renewals, requests, releases and lapses
 * displace nobody and record nothing. The service is built on the adapter
 * outside any caller's transaction, so the transaction here is the lock's
 * own and the event joins it, not a request's.
 *
 * ## No flush on takeover
 *
 * Taking a claim over does not move the ousted author's unsaved work anywhere.
 * The editor already writes an autosave into a per-document-per-author row on
 * its own interval, so that work survives on a path that runs whether or not a
 * takeover ever happens — including in the cases a lease actually exists for,
 * where the ousted client is asleep, offline or gone and could not have flushed
 * anything.
 *
 * @module domains/document-lock/document-lock-repository
 */

import { randomUUID } from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SupportedDialect,
  TransactionContext,
} from "@nextlyhq/adapter-drizzle/types";
import { sql, type SQL } from "drizzle-orm";

import type { RequestActor } from "../../auth/request-actor";
import {
  futureExpression,
  nowExpression,
  remainingSecondsExpression,
} from "../../database/lease-clock";
import { NextlyError } from "../../errors/nextly-error";
import { DOCUMENT_LOCK_TABLE } from "../../schemas/document-lock";
import { noticesReadyFor } from "../../services/lib/notices-ready";
import type { NoticesService } from "../notices/notices-service";

import { documentLockKey } from "./lock-key";
import {
  DOCUMENT_LOCK_RENEW_MARGIN_SECONDS,
  DOCUMENT_LOCK_TTL_SECONDS,
} from "./timings";
import type {
  AcquireDocumentLockOutcome,
  DocumentLockHolder,
  DocumentRef,
  RenewDocumentLockOutcome,
} from "./types";

/** Who is asking, and what the interface should call them. */
export interface DocumentLockClaimant {
  readonly ownerId: string;
  readonly ownerLabel?: string | null;
  /**
   * Who is acting, as the request resolved it: what a takeover's history
   * event names. Separate from `ownerId`, which for an API key is the key
   * maker's user id, so the event credits the key and not the person.
   */
  readonly actor: RequestActor;
  /**
   * The person's display name for that event. Never the label's email
   * fallback: history names people by name only.
   */
  readonly personName?: string | null;
}

/**
 * The row as the database reports it, with every time question already decided
 * there.
 *
 * `live` is "would this claim still exclude a contender right now", which is
 * what an observer reports. `usable` is the stricter "will it outlast the window
 * before its holder asks again", which is what a claimant needs before it starts
 * editing: a claim shorter than that is live now and gone before anything
 * re-checks it.
 *
 * `waiting` is the third time question, asked of the request rather than of the
 * claim, and decided in the same statement on the same clock so it cannot
 * disagree with them about what time it is.
 */
interface LockRow {
  readonly ownerId: string;
  readonly ownerLabel: string | null;
  readonly claimToken: string;
  readonly expiresInSeconds: number;
  readonly heldForSeconds: number;
  readonly live: boolean;
  readonly usable: boolean;
  readonly waiting: boolean;
}

interface RawLockRow {
  readonly owner_id: string | null;
  readonly owner_label: string | null;
  readonly claim_token: string | null;
  readonly expires_in: unknown;
  readonly acquired_in: unknown;
  readonly live: unknown;
  readonly usable: unknown;
  readonly waiting: unknown;
}

/**
 * The single statement that reads a lock row and decides both liveness
 * questions.
 *
 * Issued as a raw statement rather than through the typed query builder because
 * the comparisons have to be the database's own clock expressions, which the
 * builder has no way to express.
 *
 * The two verdicts are `CASE` expressions returning 1 or 0 rather than booleans
 * because the dialects return booleans differently — `true`, `1` and `"1"` all
 * occur — and a caller comparing against one of those three is a per-dialect
 * defect no unit double can see. An integer normalises through `Number()` on
 * every driver.
 */
function lockRowQuery(dialect: SupportedDialect, key: string): SQL {
  return sql`SELECT ${sql.identifier("owner_id")},
      ${sql.identifier("owner_label")},
      ${sql.identifier("claim_token")},
      ${remainingSecondsExpression(dialect, "expires_at")} AS ${sql.identifier("expires_in")},
      ${remainingSecondsExpression(dialect, "acquired_at")} AS ${sql.identifier("acquired_in")},
      CASE WHEN ${sql.identifier("expires_at")} > ${nowExpression(dialect)}
           THEN 1 ELSE 0 END AS ${sql.identifier("live")},
      CASE WHEN ${sql.identifier("expires_at")} > ${futureExpression(dialect, DOCUMENT_LOCK_RENEW_MARGIN_SECONDS)}
           THEN 1 ELSE 0 END AS ${sql.identifier("usable")},
      CASE WHEN ${sql.identifier("waiting_until")} > ${nowExpression(dialect)}
           THEN 1 ELSE 0 END AS ${sql.identifier("waiting")}
      FROM ${sql.identifier(DOCUMENT_LOCK_TABLE)}
      WHERE ${sql.identifier("id")} = ${key}`;
}

/** The row, or `undefined` when no claim on this document exists at all. */
function toLockRow(row: RawLockRow | undefined): LockRow | undefined {
  if (row === undefined || row.owner_id === null) return undefined;
  return {
    ownerId: row.owner_id,
    ownerLabel: row.owner_label,
    claimToken: row.claim_token ?? "",
    // Every driver reports this differently — a number on SQLite, a string from
    // PostgreSQL's `EXTRACT` on some drivers, a number from MySQL — so it is
    // coerced once here rather than at each call site.
    expiresInSeconds: Math.trunc(Number(row.expires_in)),
    // Taken before now, so what is left until then is below zero.
    heldForSeconds: Math.max(0, -Math.trunc(Number(row.acquired_in))),
    live: Number(row.live) === 1,
    usable: Number(row.usable) === 1,
    // A NULL column takes the CASE's ELSE branch on every dialect, so "nobody
    // has asked" and "the ask has lapsed" arrive here as the same 0 — which is
    // right, because neither is somebody waiting.
    waiting: Number(row.waiting) === 1,
  };
}

function toHolder(row: LockRow): DocumentLockHolder {
  return {
    ownerId: row.ownerId,
    ownerLabel: row.ownerLabel,
    expiresInSeconds: row.expiresInSeconds,
    heldForSeconds: row.heldForSeconds,
  };
}

/** The key for this document, or a refusal naming why there is not one. */
function keyFor(ref: DocumentRef): string {
  const key = documentLockKey(ref.scopeKind, ref.slug, ref.entryId);
  if (key !== undefined) return key;
  // `invalidInput` rather than `internal`: a slug or entry id can reach here
  // from a request, so this is a caller mistake rather than a programming one,
  // and it must not read as a server fault in the log.
  throw NextlyError.invalidInput({
    message: "This document cannot be locked for editing.",
    logContext: {
      reason: "document reference does not form a portable lock key",
      scopeKind: ref.scopeKind,
      slug: ref.slug,
      entryId: ref.entryId,
    },
  });
}

async function readRow(
  ctx: Pick<TransactionContext, "queryStatement">,
  dialect: SupportedDialect,
  key: string
): Promise<LockRow | undefined> {
  const rows = await ctx.queryStatement<RawLockRow>(lockRowQuery(dialect, key));
  return toLockRow(rows[0]);
}

/**
 * Who holds this document right now, if anybody.
 *
 * Read on the adapter's own connection rather than in a transaction: opening one
 * to read a single row asks for more than the read needs, and this is the call
 * an editor makes on every poll.
 */
export async function readDocumentLock(
  adapter: DrizzleAdapter,
  ref: DocumentRef
): Promise<DocumentLockHolder | undefined> {
  const dialect = adapter.getCapabilities().dialect;
  const row = await readRow(adapter, dialect, keyFor(ref));
  return row !== undefined && row.live ? toHolder(row) : undefined;
}

/**
 * An insert that yields to a concurrent winner instead of raising.
 *
 * 🔴 Deliberately NOT a caught unique violation. On PostgreSQL a constraint
 * error aborts the whole transaction, so catching `23505` leaves a context in
 * which every later statement fails with `25P02` — the read that was supposed
 * to report the winner cannot run. Letting the database ignore the conflict
 * keeps the transaction usable, and the read-back that follows is then the one
 * thing that decides the outcome.
 *
 * MySQL cannot express `ON CONFLICT`, so the spelling differs per dialect. The
 * row that stands afterwards is the same on all three: this claim's where there
 * was none, and the one already there, unchanged, where there was.
 */
function insertIfAbsent(
  dialect: SupportedDialect,
  key: string,
  ref: DocumentRef,
  claimant: DocumentLockClaimant,
  claimToken: string
): SQL {
  const columns = sql`(${sql.identifier("id")}, ${sql.identifier("scope_kind")},
      ${sql.identifier("slug")}, ${sql.identifier("entry_id")},
      ${sql.identifier("owner_id")}, ${sql.identifier("claim_token")},
      ${sql.identifier("owner_label")}, ${sql.identifier("acquired_at")},
      ${sql.identifier("expires_at")})`;
  const values = sql`VALUES (${key}, ${ref.scopeKind}, ${ref.slug}, ${ref.entryId},
      ${claimant.ownerId}, ${claimToken}, ${claimant.ownerLabel ?? null},
      ${nowExpression(dialect)},
      ${futureExpression(dialect, DOCUMENT_LOCK_TTL_SECONDS)})`;

  if (dialect === "mysql") {
    // Not `INSERT IGNORE`: on a row already there that takes a SHARED lock, and
    // two claims each holding one then deadlock asking for the exclusive lock
    // `lockRow` takes next. A no-op `ON DUPLICATE KEY UPDATE` takes the
    // exclusive lock at once, so the second claim waits for the first.
    return sql`INSERT INTO ${sql.identifier(DOCUMENT_LOCK_TABLE)} ${columns} ${values}
        ON DUPLICATE KEY UPDATE ${sql.identifier("id")} = ${sql.identifier("id")}`;
  }
  return sql`INSERT INTO ${sql.identifier(DOCUMENT_LOCK_TABLE)} ${columns} ${values}
      ON CONFLICT (${sql.identifier("id")}) DO NOTHING`;
}

/**
 * The row this claim was just written to is gone.
 *
 * Only a release or a sweep landing in the same instant produces this. Reported
 * as a conflict the caller may retry rather than as "somebody else is editing",
 * which would be false — nobody holds the document, including us.
 */
function lockRowVanished(key: string): never {
  throw NextlyError.conflict({
    reason: "state",
    message: "Could not start editing just now. Please try again.",
    logContext: { reason: "lock row vanished during acquisition", key },
  });
}

/**
 * Record a takeover in the document's history when replacing `existing`
 * displaced somebody: a live claim of another person, which only a takeover
 * may replace. A lapsed claim, and the caller's own from another tab (one
 * person is one holder), displace nobody and record nothing.
 *
 * 🔴 On `ctx`, the transaction that replaced the claim, never a second one:
 * an event that cannot be written throws here and rolls the claim back with
 * it, so the holder keeps the document and no takeover stands unrecorded.
 */
async function recordIfDisplaced(
  ctx: TransactionContext,
  adapter: DrizzleAdapter,
  ref: DocumentRef,
  claimant: DocumentLockClaimant,
  existing: LockRow,
  notices: NoticesService | null
): Promise<void> {
  if (!existing.live || existing.ownerId === claimant.ownerId) return;
  // Loaded when a takeover happens, not with the repository: the service
  // registry loads this repository at boot, and the event's kind sits beside
  // the history reader that names the displaced holder, which reads the users
  // table. Every boot and every lock claim would otherwise load both for an
  // act that is rare.
  const { recordTakeoverEvent } = await import("./takeover-event");
  await recordTakeoverEvent(
    ctx,
    adapter,
    ref,
    claimant,
    existing.ownerId,
    notices
  );
}

/**
 * The notices service, where a takeover can tell the person it displaces.
 * The kind is loaded when a takeover is asked for, not with the repository,
 * for the reason `recordIfDisplaced` loads the takeover's event lazily: its
 * reads of documents and people are heavy, and a takeover is rare.
 */
async function takeoverNotices(): Promise<NoticesService | null> {
  const { DOCUMENT_TAKEOVER_NOTICE } = await import("./takeover-notice");
  return noticesReadyFor(DOCUMENT_TAKEOVER_NOTICE);
}

/**
 * How often a claim or a renewal the database rolled back as a deadlock is run
 * again. A try that was rolled back left nothing behind, a takeover's event and
 * notice included, so running it again records nothing twice.
 */
const LOST_RACE_RETRIES = 3;

/** Whether this existing claim may be replaced by the caller's. */
function isTakeable(
  existing: LockRow,
  claimant: DocumentLockClaimant,
  options: { readonly takeover: boolean; readonly reclaimToken?: string }
): boolean {
  // Lapsed, or deliberately taken over by a person who was told who held it.
  if (!existing.live || options.takeover) return true;
  // 🔴 A reclaim replaces only the claim it names. An editor taking back a
  // claim it lost to silence must not take the document from the same
  // person's other tab, which a plain claim of theirs would: the check and
  // the write are one transaction, so no claim can slip in between them.
  if (options.reclaimToken !== undefined) {
    return existing.claimToken === options.reclaimToken;
  }
  // Ours to renew: the same person opening it again.
  return existing.ownerId === claimant.ownerId;
}

/**
 * Replace whatever claim the row carries with this one.
 *
 * Clears any standing request, because a request is about the claim it was made
 * against and this is a different claim. Nothing is lost by that: an editor
 * still waiting re-states it on its next beat, and a holder who reopens their
 * own document in a second tab does not inherit a nudge aimed at the claim they
 * just replaced.
 */
function writeClaim(
  dialect: SupportedDialect,
  key: string,
  claimant: DocumentLockClaimant,
  claimToken: string
): SQL {
  return sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
      SET ${sql.identifier("owner_id")} = ${claimant.ownerId},
          ${sql.identifier("claim_token")} = ${claimToken},
          ${sql.identifier("owner_label")} = ${claimant.ownerLabel ?? null},
          ${sql.identifier("acquired_at")} = ${nowExpression(dialect)},
          ${sql.identifier("expires_at")} = ${futureExpression(dialect, DOCUMENT_LOCK_TTL_SECONDS)},
          ${sql.identifier("waiting_until")} = NULL
      WHERE ${sql.identifier("id")} = ${key}`;
}

/**
 * Record that somebody is waiting for this document, on a lease of its own.
 *
 * Written as a FUTURE instant rather than as "when they asked", so the question
 * the holder's heartbeat asks has the same shape as the one a claim answers: is
 * this still true right now. The locked-out editor re-states it on every beat of
 * its own, so a requester who closed the tab stops refreshing it and the mark
 * lapses instead of nudging the holder forever on behalf of somebody who left.
 *
 * The SAME TTL as a claim, deliberately, and not a number chosen here. Both
 * answer "has this party confirmed itself recently" and both are refreshed on
 * the same beat, so two figures picked side by side for one question would only
 * drift apart the first time either was tuned.
 *
 * Unconditional beyond the key: a request that is already on record is pushed
 * forward rather than refused, which is what "still waiting" means. It does not
 * restart a queue or displace an earlier asker, because there is no queue —
 * nothing here decides who gets the document next.
 */
function markWaiting(dialect: SupportedDialect, key: string): SQL {
  return sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
      SET ${sql.identifier("waiting_until")} = ${futureExpression(dialect, DOCUMENT_LOCK_TTL_SECONDS)}
      WHERE ${sql.identifier("id")} = ${key}`;
}

/**
 * Report that somebody else has the document — and, when this caller asked,
 * leave the fact that they are waiting on the row first.
 *
 * The stamp is not read back, unlike the claim above it. That read-back exists
 * because a claim's outcome is a statement about WHO WON, which only the row can
 * settle. This UPDATE matches on `id` alone, on a row this transaction has
 * already locked and read, so it has no condition that can fail to match and no
 * other writer that can intervene.
 */
async function refuse(
  ctx: Pick<TransactionContext, "runStatement">,
  dialect: SupportedDialect,
  key: string,
  row: LockRow,
  requestAccess: boolean
): Promise<AcquireDocumentLockOutcome> {
  if (!requestAccess) {
    return { status: "held", holder: toHolder(row), waiting: row.waiting };
  }
  await ctx.runStatement(markWaiting(dialect, key));
  return { status: "held", holder: toHolder(row), waiting: true };
}

/**
 * Claim this document for editing.
 *
 * Returns `held` rather than throwing when somebody else has it, because that is
 * an ordinary answer with a name and a countdown in it that the interface has to
 * render.
 *
 * `takeover` is the deliberate steal a person asks for after being told who
 * holds it. It is a separate argument rather than a retry of the same call so
 * that no caller can take a document over by accident: an editor opening a
 * document and a person pressing "take over anyway" are different intents and
 * the server can tell them apart.
 *
 * `requestAccess` is the opposite intent, and the weakest one here: leave word
 * that this caller would like the document, and change nothing else. It rides
 * the claim rather than travelling on a call of its own because the editor that
 * is locked out is ALREADY asking for the document on every beat — that poll is
 * how it learns the holder has left — so the standing "still waiting" is carried
 * by the request that was going to be sent anyway. A separate endpoint would add
 * a second request per beat to say something the first one is in a position to
 * say.
 *
 * 🔴 It is recorded only where the answer is `held`. A caller that WINS the
 * document is not waiting for it, and stamping the row on the way past would
 * leave every fresh claim carrying a request against itself.
 *
 * `reclaimToken` takes back a claim this caller lost track of (its renewals
 * went unanswered), under a new token: it replaces the live claim only when
 * that claim is the one named, and is otherwise a claim that displaces nobody,
 * the same person's other tabs included.
 */
export async function acquireDocumentLock(
  adapter: DrizzleAdapter,
  ref: DocumentRef,
  claimant: DocumentLockClaimant,
  options?: {
    readonly takeover?: boolean;
    readonly requestAccess?: boolean;
    readonly reclaimToken?: string;
  }
): Promise<AcquireDocumentLockOutcome> {
  const dialect = adapter.getCapabilities().dialect;
  const key = keyFor(ref);
  const claimToken = randomUUID();
  const requestAccess = options?.requestAccess === true;
  // Whether a takeover can tell the person it displaces, asked on the pool
  // before the transaction opens: inside it, the notices service cannot look.
  // Only a takeover displaces anyone, so only a takeover asks.
  const notices = options?.takeover === true ? await takeoverNotices() : null;

  return adapter.transaction(
    async ctx => {
      // 🔴 INSERT FIRST, then lock. `lockRow` issues `SELECT ... FOR UPDATE`, and
      // on a row that does not exist yet InnoDB answers that with a GAP lock —
      // two contenders opening the same fresh document then deadlock, which is a
      // failed acquisition on a path with no conflict in it. Creating the row
      // first is atomic on every dialect and needs no prior lock, so by the time
      // anything is locked the row is a real row and the lock is an ordinary one.
      await ctx.runStatement(
        insertIfAbsent(dialect, key, ref, claimant, claimToken)
      );
      await ctx.lockRow(DOCUMENT_LOCK_TABLE, key);

      const existing = await readRow(ctx, dialect, key);

      // Ours already: the insert above found no row and wrote this claim. Nothing
      // to update, and no other outcome is possible for this token.
      if (existing !== undefined && existing.claimToken === claimToken) {
        return { status: "acquired", holder: toHolder(existing), claimToken };
      }

      if (existing === undefined) lockRowVanished(key);
      const takeable = isTakeable(existing, claimant, {
        takeover: options?.takeover === true,
        ...(options?.reclaimToken === undefined
          ? {}
          : { reclaimToken: options.reclaimToken }),
      });
      if (!takeable) {
        return await refuse(ctx, dialect, key, existing, requestAccess);
      }

      await ctx.runStatement(writeClaim(dialect, key, claimant, claimToken));

      // Read back rather than trusting an affected-row count, which the dialects
      // report inconsistently — and which counts a row matched but unchanged
      // differently again.
      const after = await readRow(ctx, dialect, key);
      if (after === undefined) lockRowVanished(key);

      // 🔴 The TOKEN decides, not the owner. A concurrent acquisition by the same
      // author writes a different token, so comparing owners would report both
      // callers as holders of one claim and let either release the other's.
      if (after.claimToken !== claimToken || !after.usable) {
        return await refuse(ctx, dialect, key, after, requestAccess);
      }
      await recordIfDisplaced(ctx, adapter, ref, claimant, existing, notices);
      return { status: "acquired", holder: toHolder(after), claimToken };
    },
    { retryCount: LOST_RACE_RETRIES }
  );
}

/**
 * Confirm a claim this editor believes it still holds.
 *
 * Fenced in the statement itself on the acquisition token AND on the claim still
 * being live, so a heartbeat that arrives after somebody took the document over,
 * from a tab whose claim was replaced, or after the lease already lapsed,
 * extends nothing.
 */
export async function renewDocumentLock(
  adapter: DrizzleAdapter,
  ref: DocumentRef,
  claimToken: string
): Promise<RenewDocumentLockOutcome> {
  const dialect = adapter.getCapabilities().dialect;
  const key = keyFor(ref);

  return await adapter.transaction(
    async ctx => {
      await ctx.lockRow(DOCUMENT_LOCK_TABLE, key);
      await ctx.runStatement(
        sql`UPDATE ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          SET ${sql.identifier("expires_at")} = ${futureExpression(dialect, DOCUMENT_LOCK_TTL_SECONDS)}
          WHERE ${sql.identifier("id")} = ${key}
            AND ${sql.identifier("claim_token")} = ${claimToken}
            AND ${sql.identifier("expires_at")} > ${nowExpression(dialect)}`
      );
      const after = await readRow(ctx, dialect, key);
      // No row at all means the claim lapsed and was swept, or its holder
      // released it. Reported as lost WITHOUT a holder, which is a different
      // answer from "somebody else has it" and leads the interface to offer
      // resuming rather than requesting access.
      if (after === undefined) return { status: "lost" };
      // 🔴 Liveness is a PRECONDITION of renewal, not a consequence of it. Without
      // the clause above, a heartbeat arriving after expiry — but before anyone
      // else acquired — would revive a claim that was already free for the taking,
      // and the author who was about to acquire would be refused by a lease that
      // should not have existed.
      if (after.claimToken !== claimToken || !after.usable) {
        return { status: "lost", holder: toHolder(after) };
      }
      // The courtesy notice rides the answer the holder was already waiting for.
      // Nothing here acts on it: a request does not shorten this lease, cannot
      // refuse this renewal, and is not a step in any handover.
      return {
        status: "renewed",
        holder: toHolder(after),
        waiting: after.waiting,
      };
    },
    { retryCount: LOST_RACE_RETRIES }
  );
}

/**
 * Give up a claim.
 *
 * Fenced on the acquisition token so neither a late release from a previous
 * holder nor one from the author's own closed second tab can free the document
 * out from under whoever is editing now. Silent when there is nothing to
 * release: an editor closing a tab whose claim already lapsed has nothing to
 * apologise for, and an error there would be noise on a path nobody watches.
 */
export async function releaseDocumentLock(
  adapter: DrizzleAdapter,
  ref: DocumentRef,
  claimToken: string
): Promise<void> {
  const key = keyFor(ref);
  await adapter.transaction(async ctx => {
    await ctx.lockRow(DOCUMENT_LOCK_TABLE, key);
    await ctx.runStatement(
      sql`DELETE FROM ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          WHERE ${sql.identifier("id")} = ${key}
            AND ${sql.identifier("claim_token")} = ${claimToken}`
    );
  });
}

/**
 * Delete every claim that has lapsed.
 *
 * A released claim deletes its own row, so this only ever collects the ones
 * nobody came back from — a crashed tab, a closed laptop, a lost connection.
 * Without it the table would keep one row per document ever OPENED rather than
 * per document open now, and the docblock's bound would be a claim nothing
 * enforced.
 *
 * Bounded by the database's clock like every other comparison here, so a sweep
 * running on an instance whose clock is behind cannot delete a live claim.
 *
 * @returns nothing — a sweep that deletes nothing is the ordinary case, and a
 * count nobody reads would only invite treating it as a health signal.
 */
export async function sweepExpiredDocumentLocks(
  adapter: DrizzleAdapter
): Promise<void> {
  const dialect = adapter.getCapabilities().dialect;
  await adapter.transaction(async ctx => {
    await ctx.runStatement(
      sql`DELETE FROM ${sql.identifier(DOCUMENT_LOCK_TABLE)}
          WHERE ${sql.identifier("expires_at")} <= ${nowExpression(dialect)}`
    );
  });
}
