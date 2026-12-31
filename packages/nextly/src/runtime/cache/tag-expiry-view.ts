/**
 * What nextly's cache handlers know about expired tags, shared by both
 * handlers and every module copy in one process.
 *
 * Next.js loads a cache handler from its file path, outside the app's bundle,
 * and nextly runs as a server external, so the handlers and the app share this
 * module's state through `globalThis`. nextly publishes its ledger here when it
 * registers; until it does, the handlers keep only what this process expired
 * itself, which is all a single instance needs.
 *
 * Before an entry is served, the expiries of the tags it carries are asked of
 * the ledger by key. Each tag's answer is kept for `TAG_LOOKUP_TTL_MS` and
 * reused by every read in that time, and a tag already being asked about is
 * not asked again, so a busy instance reads the ledger a bounded number of
 * times a minute per tag it serves. A write recorded anywhere is therefore
 * seen by every instance within the TTL and one request.
 *
 * A revalidate profile's stale mark (`revalidateTag(tag, "max")`) is kept apart
 * from the expiries, in the stale marks (`tag-stale-marks`), and asked in the
 * same lookup. An entry is then fresh, stale (served while it refreshes) or
 * gone; an expiry always makes it gone, whatever a mark says.
 *
 * @module runtime/cache/tag-expiry-view
 */
import { getNextlyLogger } from "../../observability/logger";

import {
  LEDGER_RETENTION_MS,
  TAG_EXPIRY_GRACE_MS,
  type TagExpiryLedger,
} from "./tag-expiry-ledger";
import {
  markGoneBefore,
  mergeStaleMark,
  staleVerdict,
  staleWindowMs,
  type StaleMark,
  type StaleMarkWritten,
  type StaleVerdict,
  type TagStaleMarkLookup,
  type TagStaleMarks,
} from "./tag-stale-marks";

/** How long a tag's answer from the ledger is reused before it is asked again. */
export const TAG_LOOKUP_TTL_MS = 5_000;

/**
 * The longest a ledger call is waited for. A database that takes connections
 * but never answers would otherwise hold every cached read that asks it, and
 * every write's record, for as long as it stays that way.
 */
export const LEDGER_CALL_TIMEOUT_MS = 5_000;

/** What {@link withinLedgerBound} gives for a call that did not answer in time. */
const NO_ANSWER = Symbol("no ledger answer");

/** The two kinds of ledger call, each bounded on its own. */
type LedgerCall = "record" | "lookup";

/**
 * How many ledger calls of one kind run at once. A call given up on is not
 * cancelled and keeps its connection until the database answers, so this is
 * also the most connections a database that never answers can hold through
 * the ledger, per kind and process: the rest wait for a slot, within the same
 * bound, or are turned away.
 */
export const MAX_LEDGER_CALLS_IN_FLIGHT = 4;

/** What {@link withinLedgerBound} gives for a call it did not start. */
const TURNED_AWAY = Symbol("ledger call not started");

/**
 * The calls one published ledger has under way, by kind: those running,
 * those given up on and still running, and those waiting for a slot. Kept per
 * ledger, so a call of a withdrawn one, stuck for good, cannot hold back the
 * ledger installed after it.
 */
interface LedgerCalls {
  running: Record<LedgerCall, number>;
  stuck: Record<LedgerCall, number>;
  waiting: Record<LedgerCall, (() => void)[]>;
  /**
   * Set once another ledger is published: no call waiting here starts after
   * that, since it would write to or read from the withdrawn ledger.
   */
  closed: boolean;
}

function noLedgerCalls(): LedgerCalls {
  return {
    running: { record: 0, lookup: 0 },
    stuck: { record: 0, lookup: 0 },
    waiting: { record: [], lookup: [] },
    closed: false,
  };
}

/**
 * Closes the withdrawn ledger's calls and wakes every call waiting for one of
 * its slots, which then turns itself away rather than waiting out its bound.
 * Calls already running end against these counts, which nothing reads again.
 */
function closeLedgerCalls(calls: LedgerCalls): void {
  calls.closed = true;
  for (const kind of ["record", "lookup"] as const) {
    const waiting = calls.waiting[kind];
    calls.waiting[kind] = [];
    for (const wake of waiting) wake();
  }
}

/**
 * The answer of the call `start` makes, or {@link NO_ANSWER} once
 * {@link LEDGER_CALL_TIMEOUT_MS} passes without one, or {@link TURNED_AWAY}
 * when it is not started. The wait is bounded, the query is not: it goes on
 * holding its connection. So at most {@link MAX_LEDGER_CALLS_IN_FLIGHT} of a
 * kind run at once, counted from their start, and a call waits for a slot
 * within the same bound; and while one given up on is still running, none of
 * its kind is started at all, a call handed a slot included. Nor is one that
 * waited while its ledger was withdrawn.
 */
async function withinLedgerBound<T>(
  view: ViewState,
  kind: LedgerCall,
  start: () => Promise<T>
): Promise<T | typeof NO_ANSWER | typeof TURNED_AWAY> {
  const calls = view.calls;
  if (calls.stuck[kind] > 0) return TURNED_AWAY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const timedOut = new Promise<typeof NO_ANSWER>(resolve => {
    timer = setTimeout(() => {
      expired = true;
      resolve(NO_ANSWER);
    }, LEDGER_CALL_TIMEOUT_MS);
    timer.unref?.();
  });
  try {
    if (calls.running[kind] >= MAX_LEDGER_CALLS_IN_FLIGHT) {
      let woken: (() => void) | undefined;
      const slot = new Promise<void>(resolve => {
        woken = resolve;
      });
      const wake = () => woken?.();
      calls.waiting[kind].push(wake);
      const turn = await Promise.race([slot, timedOut]);
      // Its ledger was withdrawn while it waited: started now, a record would
      // land in the withdrawn ledger numbered after the current one's
      // refusals, and pass for their retry. Nothing waits here to pass on to.
      if (calls.closed) return TURNED_AWAY;
      if (expired || turn === NO_ANSWER) {
        const at = calls.waiting[kind].indexOf(wake);
        if (at >= 0) calls.waiting[kind].splice(at, 1);
        // Woken just as the wait ran out: the slot passes on.
        else wakeNext(calls, kind);
        return TURNED_AWAY;
      }
      // The slot was handed over with the running count kept. A call given up
      // on while this one waited closes the gate again: the slot passes on,
      // and each waiting call in turn is turned away the same way.
      if (calls.stuck[kind] > 0) {
        wakeNext(calls, kind);
        return TURNED_AWAY;
      }
    } else {
      calls.running[kind] += 1;
    }
    const call = start();
    let stuck = false;
    const settled = () => {
      if (stuck) calls.stuck[kind] -= 1;
      wakeNext(calls, kind);
    };
    void call.then(settled, settled);
    const answer = await Promise.race([call, timedOut]);
    if (answer === NO_ANSWER) {
      stuck = true;
      calls.stuck[kind] += 1;
    }
    return answer;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hands a finished call's slot to the call waiting longest, or frees it. The
 * running count is kept through a hand-over, so no new call can slip in
 * between.
 */
function wakeNext(calls: LedgerCalls, kind: LedgerCall): void {
  const next = calls.waiting[kind].shift();
  if (next) next();
  else calls.running[kind] -= 1;
}

interface TagLookup {
  /** When the tag last expired, on the database's clock; 0 when it never has. */
  expiredAt: number;
  /**
   * The tag's stale mark, on the database's clock, when the stale marks hold
   * one. Absent in a lookup an earlier copy of this module wrote.
   */
  stale?: StaleMark;
  /** When the ledger was asked, on this process's clock. */
  askedAt: number;
  /**
   * When the stale marks read behind `stale` was asked, on this process's
   * clock: a mark this process recorded before then is in the row it read.
   * Absent in a lookup an earlier copy of this module wrote, or one with no
   * stale marks read behind it.
   */
  startedAt?: number;
  /**
   * The copy of this module whose offset the expiry is judged by: the one
   * that asked, or that bounded another copy's answer when it could not ask;
   * an earlier copy writes none.
   */
  by?: symbol;
}

/**
 * This copy of the module, as the lookups it writes name it. The lookups are
 * shared with any other copy still loaded, after a hot reload say, and each
 * copy learns the database's offset its own way: an expiry is judged only by
 * the bound learned with it, so one another copy looked up is asked again.
 */
const THIS_COPY = Symbol("tag expiry view");

/** Whether `lookup` found an expiry that another copy of this module looked up. */
function isForeignExpiry(lookup: TagLookup | undefined): boolean {
  return (
    lookup !== undefined && lookup.by !== THIS_COPY && lookup.expiredAt > 0
  );
}

/**
 * Whether `lookup` found anything another copy of this module looked up, an
 * expiry or a stale mark: asked again, so this copy judges it by the offset
 * it learns itself.
 */
function isForeignAnswer(lookup: TagLookup | undefined): boolean {
  return (
    isForeignExpiry(lookup) ||
    (lookup !== undefined &&
      lookup.by !== THIS_COPY &&
      lookup.stale !== undefined)
  );
}

/**
 * The expiry `known` leaves this copy to judge by when the ledger could not
 * be asked about it, as of `at` on this process's clock. One this copy looked
 * up is as it was. One another copy looked up was learned with that copy's
 * offset, which this copy's may exceed, as after a failover, and judged by a
 * larger offset an entry begun before the expiry looks begun after it. So it
 * is bounded by when it can have been instead: the row it found was written
 * before `at`, and set at most {@link TAG_EXPIRY_GRACE_MS} past its write, so
 * every entry begun before then is refused, whatever offset judges it.
 */
function expiryKnown(
  view: ViewState,
  known: TagLookup | undefined,
  at: number
): number {
  const expiredAt = known?.expiredAt ?? 0;
  if (!isForeignExpiry(known)) return expiredAt;
  return Math.max(expiredAt, at + TAG_EXPIRY_GRACE_MS + offsetOf(view));
}

interface ViewState {
  ledger?: TagExpiryLedger;
  /**
   * The stale marks, published with the ledger and withdrawn with it. Absent
   * while none is published, or in state an earlier copy of this module made:
   * a profile then expires its tags at once, as before marks were kept.
   */
  staleMarks?: TagStaleMarks;
  /** Callers waiting for a ledger to be published, each told once one is. */
  ledgerWaiters?: Array<() => void>;
  /** The ledger's answers, per tag. */
  lookups: Map<string, TagLookup>;
  /** Tags being asked about now, with the read that will answer them. */
  asking: Map<string, Promise<void>>;
  /**
   * Tags this process expired itself, on this process's clock: converted only
   * when compared, so an offset learned later cannot misplace them.
   */
  own: Map<string, number>;
  /**
   * Tags this process expired again after a stale `use cache` fill, per tag
   * and per depth (index 0 is depth 1), on this process's clock: the latest
   * re-expiry at each depth. Kept apart from `own`, which holds writes, so a
   * re-expiry can be told from a write when the next fill is judged (see
   * `expireAgainAfterStaleFill`). Optional: a copy of this module from before
   * it was kept may have made this state.
   */
  again?: Map<string, number[]>;
  /**
   * Tags this process marked stale itself, on this process's clock, joined as
   * the stale marks join them (`mergeStaleMark`): so the writer serves its own
   * mark's entries stale and refreshes them at once, not a lookup later.
   * Optional, as `again` is.
   */
  ownStale?: Map<string, StaleMark>;
  /**
   * When each of this process's own stale marks, as `ownStale` holds it now,
   * was recorded in the stale marks, on this process's clock. A lookup begun
   * after then read a row that holds it. Optional, as `ownStale` is.
   */
  ownStaleLanded?: Map<string, number>;
  /**
   * The database's time each of this process's own stale marks, as
   * `ownStale` holds it now, was written at, where it landed as a first record
   * rather than a retry: its stale point on the clock the shared rows use, so
   * it is ordered against them exactly. A retried mark has none, and is joined
   * as before. Optional, as `ownStale` is.
   */
  ownStaleLandedAt?: Map<string, number>;
  /**
   * The stale counterpart of `again`: per tag and depth, a local stale mark
   * made as a `use cache` fill begun before a stale mark finished, so a page
   * that joined that fill is served stale and refreshed too (see
   * `expireAgainAfterStaleFill`). Each is a mark on this process's clock whose
   * window ends with the mark it follows. Optional, as `again` is.
   */
  againStale?: Map<string, (StaleMark | undefined)[]>;
  /**
   * The ledger times this process's own records wrote, per tag. A lookup
   * answering one of these is judged by `own` and by the database time the
   * record read, not by the grace other instances are held to (this process
   * cleared its registry rows at once).
   */
  mine: Map<string, number>;
  /**
   * The earlier times this process's records wrote, per tag, once a later
   * record moved `mine` on, each with when it stops counting, on this
   * process's clock. A lookup made between two records of a tag answers the
   * first and is reused for its TTL; judged by `mine` alone, that answer would
   * read as another instance's, and its grace would refuse every entry this
   * process filled after both writes. A field of its own rather than a change
   * to `mine`, which other copies of this module read and write as it is.
   */
  mineSuperseded: Map<string, SupersededRecord[]>;
  /** The last record attempt's number: attempts are numbered as they start. */
  recordSeq: number;
  /**
   * Per tag, the latest record attempt the ledger refused or did not answer,
   * and when, on this process's clock.
   */
  refusals: Map<string, { seq: number; at: number }>;
  /**
   * Per tag, the latest record attempt that landed, whether it answered in
   * time or after it was given up on. An attempt began after its write
   * committed and read the database's time then, so one that landed covers
   * every refused attempt begun no later than it.
   */
  landedSeq: Map<string, number>;
  /** The calls the published ledger has under way, replaced with it. */
  calls: LedgerCalls;
  /**
   * The database's clock less this process's, at least, as the latest read
   * that found a row told it; undefined until this copy of the module has
   * learned it. A read's statement ran somewhere between its start and its
   * answer, so the database's time it reported, less the answer's local time,
   * is a lower bound. Judged by it, an entry looks no later than it began, so
   * none begun before an expiry passes for one begun after it: a larger offset
   * would accept stale entries, and a smaller one only costs rebuilds. So the
   * latest bound is taken, however loose: an earlier, tighter one may no
   * longer hold, as after a failover to a database whose clock is behind.
   *
   * Its own name, not the `offsetMs` an earlier copy of this module keeps in
   * this shared state: that copy writes the midpoint of its reads there, which
   * is not a lower bound, and is never read here.
   */
  lowerOffsetMs?: number;
  /** When stale answers were last dropped, on this process's clock. */
  sweptAt: number;
  /** The last time `localNow` gave, so the next is strictly later. */
  lastLocal: number;
  warned: boolean;
}

/** A time one of this process's records wrote, since superseded in `mine`. */
interface SupersededRecord {
  /** The time the record wrote, on the database's clock, graced. */
  at: number;
  /** When no lookup that may hold it is still reused, on this process's clock. */
  until: number;
}

const globalForView = globalThis as unknown as {
  // A copy of this module from before `mine` or `mineSuperseded` was kept may
  // have made it.
  __nextly_tag_expiry_view?: Omit<ViewState, "mine" | "mineSuperseded"> & {
    mine?: ViewState["mine"];
    mineSuperseded?: ViewState["mineSuperseded"];
  };
};

function state(): ViewState {
  globalForView.__nextly_tag_expiry_view ??= {
    lookups: new Map(),
    asking: new Map(),
    own: new Map(),
    mine: new Map(),
    mineSuperseded: new Map(),
    recordSeq: 0,
    refusals: new Map(),
    landedSeq: new Map(),
    calls: noLedgerCalls(),
    sweptAt: 0,
    lastLocal: 0,
    warned: false,
  };
  const view = globalForView.__nextly_tag_expiry_view;
  // A bundled or hot-reloaded copy keeps the state an older copy made, which
  // has no `mine`: given one here, the first record would otherwise throw.
  return Object.assign(view, {
    mine: view.mine ?? new Map(),
    mineSuperseded:
      view.mineSuperseded ?? new Map<string, SupersededRecord[]>(),
    recordSeq: view.recordSeq ?? 0,
    refusals: view.refusals ?? new Map<string, { seq: number; at: number }>(),
    landedSeq: view.landedSeq ?? new Map<string, number>(),
    calls: view.calls ?? noLedgerCalls(),
  });
}

/**
 * How long a superseded own record still counts as this process's. A lookup
 * that answered it began its read before the later record wrote the row, so
 * it answered within {@link LEDGER_CALL_TIMEOUT_MS} of the later record
 * landing, and is asked again {@link TAG_LOOKUP_TTL_MS} after its answer.
 */
const SUPERSEDED_RECORD_MS = LEDGER_CALL_TIMEOUT_MS + TAG_LOOKUP_TTL_MS;

/**
 * The most superseded own records kept per tag, however fast it is written.
 * One dropped sooner, or still answered past {@link SUPERSEDED_RECORD_MS} (by
 * a lookup whose refresh failed, or by a row a later record on a clock that
 * stepped back could not move back), is judged as another instance's: that
 * costs a rebuild within its grace, never a stale entry.
 */
const MAX_SUPERSEDED_RECORDS_PER_TAG = 8;

/**
 * Keeps `at`, the time an earlier record of `tag` by this process wrote, now
 * a later record has moved `mine` on, dropping those past their time.
 */
function keepSupersededRecord(view: ViewState, tag: string, at: number): void {
  const now = Date.now();
  const kept = (view.mineSuperseded.get(tag) ?? []).filter(
    record => record.until > now
  );
  kept.push({ at, until: now + SUPERSEDED_RECORD_MS });
  view.mineSuperseded.set(tag, kept.slice(-MAX_SUPERSEDED_RECORDS_PER_TAG));
}

/**
 * Whether `at`, a ledger time a lookup answered for `tag`, is one this
 * process's own records wrote: the latest, or an earlier one a lookup may
 * still hold. Matched exactly, as `mine` is: any other time, even one between
 * two of this process's, is another instance's.
 */
function isOwnRecord(view: ViewState, tag: string, at: number): boolean {
  if (view.mine.get(tag) === at) return true;
  const now = Date.now();
  return (
    view.mineSuperseded
      .get(tag)
      ?.some(record => record.at === at && record.until > now) ?? false
  );
}

/**
 * Publishes the ledger the handlers read and record into, with the stale marks
 * kept beside it; `null` withdraws both. Without stale marks, a profile's
 * window is not kept and its tags expire at once.
 */
export function publishTagExpiryLedger(
  ledger: TagExpiryLedger | null,
  staleMarks?: TagStaleMarks
): void {
  const view = state();
  view.ledger = ledger ?? undefined;
  view.staleMarks = ledger === null ? undefined : staleMarks;
  // A new ledger is asked afresh about every tag, and its database's clock
  // is learned afresh.
  view.lookups.clear();
  view.lowerOffsetMs = undefined;
  // Its calls are its own: one of the withdrawn ledger's, stuck, ends against
  // that ledger's count, and holds nothing of this one's back; and one still
  // waiting for that ledger's slot is turned away, not started against it.
  closeLedgerCalls(view.calls);
  view.calls = noLedgerCalls();
  if (ledger !== null) {
    const waiters = view.ledgerWaiters ?? [];
    view.ledgerWaiters = [];
    for (const wake of waiters) wake();
  }
}

/** Whether a ledger is published, so what expired can be asked. */
export function tagExpiryLedgerPublished(): boolean {
  return state().ledger !== undefined;
}

/**
 * Resolves once a ledger is published, at once when one is. A start publishes
 * one as soon as its database connects, before the rest of its work.
 */
export function whenTagExpiryLedgerPublished(): Promise<void> {
  const view = state();
  if (view.ledger !== undefined) return Promise.resolve();
  return new Promise(resolve => {
    (view.ledgerWaiters ??= []).push(resolve);
  });
}

/**
 * The offset entries are judged by: the lower bound learned, or none before
 * one is. Only an expiry a lookup found needs it, and a lookup that finds one
 * learns it.
 */
function offsetOf(view: ViewState): number {
  return view.lowerOffsetMs ?? 0;
}

/** Warns once, through nextly's logger, that the ledger could not be used. */
function warnOnce(reason: string, error: unknown): void {
  const view = state();
  if (view.warned) return;
  view.warned = true;
  getNextlyLogger().warn({
    kind: "cache-tag-ledger-unreachable",
    message: `${reason}; cached reads expire only for writes this instance makes until it can`,
    error: error instanceof Error ? error.message : String(error),
  });
}

/**
 * This process's clock, strictly increasing: two calls in one millisecond are
 * still ordered, so an entry stored just after this process's own expiry is
 * never judged by it. Milliseconds, as `Date.now()`, with a fraction added
 * where the clock has not moved.
 */
export function localNow(): number {
  const view = state();
  const now = Date.now();
  view.lastLocal = now > view.lastLocal ? now : view.lastLocal + 0.001;
  return view.lastLocal;
}

/**
 * Drops what can no longer decide anything, at most once a TTL: answers that
 * found no expiry, once past their TTL, which the next read asks again;
 * answers that found one, and own expiries, once older than the ledger keeps
 * one, which every entry they could expire is refused for by age. An expiry
 * is kept through a refresh that fails, so a ledger that goes down cannot make
 * an entry this process knew to be stale look fresh. The maps then hold the
 * tags served lately and those expired lately, not every tag ever seen.
 */
function sweep(view: ViewState, now: number): void {
  if (now - view.sweptAt < TAG_LOOKUP_TTL_MS) return;
  view.sweptAt = now;
  const databaseHorizon = now + offsetOf(view) - LEDGER_RETENTION_MS;
  for (const [tag, lookup] of view.lookups) {
    if (lookupDecidesNothing(lookup, now, databaseHorizon)) {
      view.lookups.delete(tag);
    }
  }
  const horizon = now - LEDGER_RETENTION_MS;
  for (const [tag, expiredAt] of view.own) {
    if (expiredAt < horizon) view.own.delete(tag);
  }
  sweepOwnStaleMarks(view, horizon);
  sweepAgain(view, horizon);
  for (const [tag, refusal] of view.refusals) {
    if (refusal.at < horizon) view.refusals.delete(tag);
  }
  for (const [tag, storedAt] of view.mine) {
    if (storedAt < databaseHorizon) {
      view.mine.delete(tag);
      view.landedSeq.delete(tag);
    }
  }
  forgetSupersededRecords(view, now);
}

/**
 * Whether a lookup can be dropped: one that found no expiry and no stale mark
 * once past its TTL; one that found either once older than the ledger keeps
 * one. A stale mark is kept as an expiry is, through a refresh that fails:
 * its window may end meanwhile, and past it the entries it marked are gone.
 */
function lookupDecidesNothing(
  lookup: TagLookup,
  now: number,
  databaseHorizon: number
): boolean {
  const decides = Math.max(lookup.expiredAt, lookup.stale?.staleAt ?? 0);
  return decides > 0
    ? decides < databaseHorizon
    : now - lookup.askedAt >= TAG_LOOKUP_TTL_MS;
}

/** Drops this process's stale marks and re-marks older than `horizon` (its clock). */
function sweepOwnStaleMarks(view: ViewState, horizon: number): void {
  for (const [tag, mark] of view.ownStale ?? []) {
    if (mark.staleAt < horizon) {
      view.ownStale?.delete(tag);
      view.ownStaleLanded?.delete(tag);
      view.ownStaleLandedAt?.delete(tag);
    }
  }
  for (const [tag, marks] of view.againStale ?? []) {
    if (marks.every(mark => (mark?.staleAt ?? 0) < horizon)) {
      view.againStale?.delete(tag);
    }
  }
}

/** Drops superseded own records once no lookup that may hold one is reused. */
function forgetSupersededRecords(view: ViewState, now: number): void {
  for (const [tag, records] of view.mineSuperseded) {
    const kept = records.filter(record => record.until > now);
    if (kept.length === 0) view.mineSuperseded.delete(tag);
    else view.mineSuperseded.set(tag, kept);
  }
}

/**
 * Asks the ledger, and the stale marks beside it, about `tags`: both tables by
 * key, one after the other, as one bounded call. A lookup so holds at most one
 * of the database's connections at a time, as it did with the ledger alone:
 * a site on a pool of one or two connections, as serverless functions often
 * are, keeps the rest for its own queries, and a refresh costs one more
 * primary-key read rather than one more connection. A stale marks read that
 * fails leaves what was known of the marks, without failing the expiries read
 * before it; an expiries read that fails asks the marks nothing.
 */
function askLedger(view: ViewState, ledger: TagExpiryLedger, tags: string[]) {
  const marks = view.staleMarks;
  return withinLedgerBound(view, "lookup", async () => {
    const expiries = await ledger.expiriesOf(tags);
    // When the stale marks are asked: their row is read after this, so a
    // mark this process recorded before it is in what comes back.
    const marksAskedAt = Date.now();
    const markLookup =
      marks === undefined
        ? undefined
        : // Typed, since an inferred return widens the unique symbol to
          // `symbol` and the answer could no longer be told from a lookup.
          await marks
            .marksOf(tags)
            .catch((error: unknown): typeof MARKS_UNREAD => {
              warnOnce("the cache tag stale marks could not be read", error);
              return MARKS_UNREAD;
            });
    return [expiries, markLookup, marksAskedAt] as const;
  });
}

/** What {@link askLedger} answers when both reads answered in time. */
type LedgerAnswer = Exclude<
  Awaited<ReturnType<typeof askLedger>>,
  typeof NO_ANSWER | typeof TURNED_AWAY
>;

/**
 * Keeps what a lookup that did not answer leaves. Unlike a read that failed,
 * which says the ledger is down, one that never answered may have been about
 * to say these tags expired. So they count as expired when it was given up
 * on: an entry begun before then is refused and read afresh, and one begun
 * after it is served. The next lookup, a TTL later, says what the ledger
 * holds. The stale marks known before are kept.
 */
function rememberUnanswered(
  view: ViewState,
  tags: string[],
  answer: typeof NO_ANSWER | typeof TURNED_AWAY
): void {
  warnOnce(
    "the cache tag expiry ledger could not be read",
    answer === NO_ANSWER
      ? `no answer within ${LEDGER_CALL_TIMEOUT_MS} ms`
      : "an earlier lookup has not answered"
  );
  const givenUpAt = Date.now();
  for (const tag of tags) {
    const known = view.lookups.get(tag);
    view.lookups.set(tag, {
      expiredAt: Math.max(
        expiryKnown(view, known, givenUpAt),
        givenUpAt + offsetOf(view)
      ),
      stale: known?.stale,
      // The mark kept keeps the ordering evidence it was read with.
      startedAt: known?.startedAt,
      askedAt: givenUpAt,
      by: THIS_COPY,
    });
  }
}

/** Keeps what a lookup answered, and the database's clock it learned. */
function rememberAnswered(
  view: ViewState,
  tags: string[],
  [expiries, markLookup, marksAskedAt]: LedgerAnswer
): void {
  const finishedAt = Date.now();
  // A read that found no rows carries no clock to learn from. Each read that
  // found one gives a lower bound on the offset as this answer arrives (its
  // statement ran before then), so the larger is the tighter.
  const marksRead = markLookup === MARKS_UNREAD ? undefined : markLookup?.now;
  const read = Math.max(expiries?.now ?? -Infinity, marksRead ?? -Infinity);
  if (Number.isFinite(read)) view.lowerOffsetMs = read - finishedAt;
  for (const tag of tags) {
    view.lookups.set(tag, {
      expiredAt: expiries?.expired.get(tag) ?? 0,
      stale: markOf(view, tag, markLookup),
      askedAt: finishedAt,
      // A failed read keeps the mark read before, with when that was asked.
      startedAt:
        markLookup === MARKS_UNREAD
          ? view.lookups.get(tag)?.startedAt
          : marksAskedAt,
      by: THIS_COPY,
    });
  }
}

/**
 * Keeps what a lookup that failed leaves: not asked again until the TTL
 * passes, so a ledger that is down is not read on every request; what was
 * known before is kept, an expiry another copy looked up bounded so this copy
 * can judge by it. Left as that copy's, it would be asked again at every read.
 */
function rememberFailed(view: ViewState, tags: string[]): void {
  const failedAt = Date.now();
  for (const tag of tags) {
    const known = view.lookups.get(tag);
    view.lookups.set(tag, {
      expiredAt: expiryKnown(view, known, failedAt),
      stale: known?.stale,
      startedAt: known?.startedAt,
      askedAt: failedAt,
      by: THIS_COPY,
    });
  }
}

/** What the stale marks read answers when it failed: what was known is kept. */
const MARKS_UNREAD = Symbol("stale marks unread");

/**
 * The stale mark to keep for `tag` after a lookup: the one read; the one
 * known before, when the read failed; none when there is no store or table.
 */
function markOf(
  view: ViewState,
  tag: string,
  lookup: TagStaleMarkLookup | typeof MARKS_UNREAD | undefined
): StaleMark | undefined {
  if (lookup === MARKS_UNREAD) return view.lookups.get(tag)?.stale;
  return lookup?.marks.get(tag);
}

/**
 * Asks the ledger about each of `tags` whose answer is older than the TTL,
 * in one read, sharing any read already under way for the rest. Never throws.
 */
export async function refreshTagExpiries(
  tags: Iterable<string>
): Promise<void> {
  const view = state();
  const now = Date.now();
  sweep(view, now);
  const ledger = view.ledger;
  if (ledger === undefined) return;
  const pending = new Set<Promise<void>>();
  const stale: string[] = [];
  for (const tag of new Set(tags)) {
    const asking = view.asking.get(tag);
    const lookup = view.lookups.get(tag);
    if (asking !== undefined) pending.add(asking);
    else if (
      now - (lookup?.askedAt ?? -Infinity) >= TAG_LOOKUP_TTL_MS ||
      // An expiry or a stale mark another copy of this module looked up,
      // whose offset this copy has not learned with it: asked again, which
      // tells it.
      isForeignAnswer(lookup)
    ) {
      stale.push(tag);
    }
  }
  if (stale.length > 0) {
    const read = (async () => {
      try {
        const answer = await askLedger(view, ledger, stale);
        if (answer === NO_ANSWER || answer === TURNED_AWAY) {
          rememberUnanswered(view, stale, answer);
          return;
        }
        rememberAnswered(view, stale, answer);
      } catch (error) {
        warnOnce("the cache tag expiry ledger could not be read", error);
        rememberFailed(view, stale);
      } finally {
        for (const tag of stale) view.asking.delete(tag);
      }
    })();
    for (const tag of stale) view.asking.set(tag, read);
    pending.add(read);
  }
  await Promise.all(pending);
}

/**
 * The ledger's time for `tag` as this process judges by it: another
 * instance's, as stored; for a time this process's own record stored, the
 * database's time that record read, without the grace. This process's expiry
 * is already in `own`, and the grace is for other instances, which may still
 * hold registry rows this process cleared at once: judged by it, an entry this
 * process filled within the grace would be refused once more. The time is
 * still judged by its reading rather than ignored, because another instance
 * may record the same tag in the same millisecond, and only the time says
 * which: an entry begun before that reading is refused, whoever recorded it.
 * An earlier own record a lookup still holds is this process's too: an entry
 * begun before a later write is refused by that write's expiry in `own`.
 */
function recordedExpiry(view: ViewState, tag: string): number {
  const recorded = view.lookups.get(tag)?.expiredAt ?? 0;
  return recorded > 0 && isOwnRecord(view, tag, recorded)
    ? recorded - TAG_EXPIRY_GRACE_MS
    : recorded;
}

/** When `tag` last expired as far as this process knows, on the database's clock. */
function expiryOf(view: ViewState, tag: string): number {
  const own = Math.max(view.own.get(tag) ?? 0, latestAgain(view, tag));
  return Math.max(
    recordedExpiry(view, tag),
    own === 0 ? 0 : own + offsetOf(view)
  );
}

/** Drops the re-expiries older than `horizon` (this process's clock). */
function sweepAgain(view: ViewState, horizon: number): void {
  const again = view.again;
  if (again === undefined) return;
  for (const tag of again.keys()) {
    if (latestAgain(view, tag) < horizon) again.delete(tag);
  }
}

/** The latest re-expiry of `tag` at any depth, on this process's clock; 0 when none. */
function latestAgain(view: ViewState, tag: string): number {
  // A depth may have no re-expiry yet while a deeper one has: a gap.
  return (view.again?.get(tag) ?? []).reduce(
    (latest: number, at: number | undefined) => Math.max(latest, at ?? 0),
    0
  );
}

/**
 * Whether something begun at `begunAt` (this process's clock) is older than the
 * ledger keeps an expiry, so that nothing can say any more whether a tag of it
 * expired since.
 */
export function outlivesExpiries(begunAt: number): boolean {
  return Date.now() - begunAt > LEDGER_RETENTION_MS;
}

/**
 * What may be done with an entry begun at `begunAt` (this process's clock)
 * carrying `tags`: `"gone"` when one of its tags expired after it began, a
 * stale mark's window over it has ended, or it is older than the ledger keeps
 * an expiry, past which a pruned row could no longer say so; `"stale"` when a
 * tag was marked stale after it began and the window is open, so it is served
 * while it refreshes; `"fresh"` otherwise. Asks nothing;
 * `refreshTagExpiries` first.
 */
export function entryState(
  tags: Iterable<string>,
  begunAt: number
): StaleVerdict {
  if (outlivesExpiries(begunAt)) return "gone";
  return recordedState(tags, begunAt);
}

/**
 * The same by the expiries and marks still on record, whatever the age of the
 * entry: for one old enough that others may have been dropped, whose holder
 * knows what that leaves open.
 */
export function recordedState(
  tags: Iterable<string>,
  begunAt: number
): StaleVerdict {
  const view = state();
  let found: StaleVerdict = "fresh";
  for (const tag of tags) {
    const verdict = markedSince(view, tag, begunAt)?.verdict;
    if (verdict === "gone") return "gone";
    if (verdict === "stale") found = "stale";
  }
  return found;
}

/**
 * Whether an entry begun at `storedAt` (this process's clock) carrying `tags`
 * must not be served at all: {@link entryState} is `"gone"`.
 */
export function isEntryExpired(
  tags: Iterable<string>,
  storedAt: number
): boolean {
  return entryState(tags, storedAt) === "gone";
}

/**
 * What came after something begun at `begunAt` for `tag`, the worst of it:
 * an expiry or an ended window (`"gone"`) over an open window (`"stale"`),
 * and of two of a kind the shallower. `depth` is 0 for a write or a mark
 * (this process's or another instance's) and `d` for a re-expiry or a stale
 * re-mark at depth `d`; `until` is when an open window ends, on this process's
 * clock.
 */
interface Marked {
  verdict: "gone" | "stale";
  depth: number;
  until: number;
}

function worse(a: Marked | undefined, b: Marked): Marked {
  if (a === undefined) return b;
  if (a.verdict !== b.verdict) return a.verdict === "gone" ? a : b;
  if (a.depth !== b.depth) return a.depth < b.depth ? a : b;
  return a.until <= b.until ? a : b;
}

/** What `mark` makes of something begun at `begunAt` for `tag`, as a {@link Marked}. */
function judged(
  mark: StaleMark,
  begunAt: number,
  now: number,
  onDatabaseClock: boolean,
  depth: number,
  offset: number
): Marked | undefined {
  const verdict = staleVerdict(mark, begunAt, now, onDatabaseClock);
  if (verdict === "fresh") return undefined;
  return { verdict, depth, until: mark.staleExpiresAt - offset };
}

/** A stale mark to judge an entry by, and whether it is on the database's clock. */
interface MarkToJudge {
  mark: StaleMark;
  onDatabaseClock: boolean;
}

/**
 * The stale marks of `tag` to judge an entry by: the shared mark the last
 * lookup read, and this process's own, reconciled by what is known of their
 * order rather than by the clock offset, a lower bound that a slow lookup
 * makes lower still.
 *
 * - The stale marks read was asked after this process's own mark was
 *   recorded: the row it read holds that mark, joined by the merge rule, so
 *   it alone decides.
 * - This process's mark was made after the stale marks read was asked: the
 *   two join by the merge rule, as they will once it is recorded; where
 *   their order is not known, the earlier end is kept (fail closed).
 * - Otherwise each is judged on its own, as neither is known to hold the
 *   other: an own mark refused, or not yet recorded when the lookup began.
 */
function staleMarksOf(view: ViewState, tag: string): MarkToJudge[] {
  const lookup = view.lookups.get(tag);
  const shared = lookup?.stale;
  const own = view.ownStale?.get(tag);
  if (own === undefined) {
    return shared === undefined
      ? []
      : [{ mark: shared, onDatabaseClock: true }];
  }
  if (shared === undefined) return [{ mark: own, onDatabaseClock: false }];
  const startedAt = lookup?.startedAt;
  const landed = view.ownStaleLanded?.get(tag);
  // Strictly after: a read asked in the instant the record landed may have
  // read the row before it.
  if (startedAt !== undefined && landed !== undefined && startedAt > landed) {
    return [{ mark: shared, onDatabaseClock: true }];
  }
  if (startedAt !== undefined && own.staleAt > startedAt) {
    // Joined by the merge rule, on the database's clock. A mark that landed
    // as a first record carries the database's time it was written at, so it
    // joins exactly where the database joined it, in either order. Otherwise
    // its time there is a lower bound: past the shared mark it is surely the
    // later and sets the end; before it, the order is not known, so it joins
    // as a retried mark does, keeping or shortening the end (fail closed).
    const offset = offsetOf(view);
    const writtenAt = view.ownStaleLandedAt?.get(tag);
    const at = writtenAt ?? own.staleAt + offset;
    const merged = mergeStaleMark(
      shared,
      at,
      own.staleExpiresAt - own.staleAt,
      { retried: writtenAt === undefined && at < shared.staleAt }
    );
    return [
      {
        mark: {
          ...merged,
          goneBefore: Math.max(
            merged.goneBefore,
            own.goneBefore > 0 ? own.goneBefore + offset : 0
          ),
        },
        onDatabaseClock: true,
      },
    ];
  }
  return [
    { mark: shared, onDatabaseClock: true },
    { mark: own, onDatabaseClock: false },
  ];
}

/**
 * The worst of what came after something begun at `begunAt` for `tag`:
 * expiries and re-expiries (`staleDepth`), the stale mark another instance
 * recorded, this process's own, and its stale re-marks. Another instance's
 * mark is judged on the database's clock by the lower bound learned for it,
 * so its window's end is judged late, never early: stale may be served up to
 * a lookup's lifetime past it, while an expiry is never missed.
 */
function markedSince(
  view: ViewState,
  tag: string,
  begunAt: number
): Marked | undefined {
  const expired = staleDepth(view, tag, begunAt);
  if (expired === 0) return { verdict: "gone", depth: 0, until: 0 };
  let found: Marked | undefined =
    expired === undefined
      ? undefined
      : { verdict: "gone", depth: expired, until: 0 };
  const now = Date.now();
  const offset = offsetOf(view);
  const candidates: (Marked | undefined)[] = staleMarksOf(view, tag).map(
    ({ mark, onDatabaseClock }) => {
      const shift = onDatabaseClock ? offset : 0;
      return judged(
        mark,
        begunAt + shift,
        now + shift,
        onDatabaseClock,
        0,
        shift
      );
    }
  );
  (view.againStale?.get(tag) ?? []).forEach((mark, index) => {
    if (mark !== undefined) {
      candidates.push(judged(mark, begunAt, now, false, index + 1, 0));
    }
  });
  for (const candidate of candidates) {
    if (candidate !== undefined) found = worse(found, candidate);
  }
  return found;
}

/**
 * How deep the shallowest expiry of `tag` after `begunAt` is: 0 for a write
 * (this process's or another instance's), `d` for a re-expiry at depth `d`,
 * `undefined` when none came after it.
 */
function staleDepth(
  view: ViewState,
  tag: string,
  begunAt: number
): number | undefined {
  // Another instance's expiry, on the database's clock, has no order with
  // this process's events: at or after, since an entry begun in the same
  // millisecond may hold the old value, and regenerating it costs one read.
  const recorded = recordedExpiry(view, tag);
  if (recorded > 0 && recorded >= begunAt + offsetOf(view)) return 0;
  // This process's own expiry is ordered with its entries by `localNow`, so
  // strictly after: an entry begun once the expiry was made is fresh.
  const own = view.own.get(tag);
  if (own !== undefined && own > begunAt) return 0;
  const depths = view.again?.get(tag) ?? [];
  const index = depths.findIndex(at => at > begunAt);
  return index === -1 ? undefined : index + 1;
}

/**
 * How many `use cache` fills deep a stale value is followed: a fill that drew
 * a stale fill, and one that drew that, and so on. Each level is one more
 * re-expiry; past this depth a stale fill is still refused, but expires
 * nothing more, so the re-expiries end however steady the traffic.
 */
const JOINED_FILL_DEPTH = 3;

/**
 * Expires again, in this process and now, the tags of a `use cache` fill that
 * began before one of them expired: the fill holds the value from before the
 * expiry. Answers whether the fill must not be stored.
 *
 * A fill that began before a stale mark, and before no expiry, is stored: it
 * is read as stale, so it is served while it refreshes, as any entry under the
 * mark is. Its tags are marked stale again here instead, with the window of
 * the mark it followed, so a page that joined it is served stale and
 * refreshed rather than kept with the old value; the same depth bound holds.
 *
 * The fill itself is refused when stored, but Next.js shares an in-flight
 * fill between concurrent requests, so a page whose render began after the
 * write may have joined it and drawn the old value. That page began after the
 * expiry, so by its own start it would look fresh and be kept old for its
 * whole lifetime; expired again as the fill finishes, after the page began, it
 * is refused and rendered again. Local only: a fill is shared only within the
 * process that runs it. Asks nothing; `refreshTagExpiries` first.
 *
 * A fill begun before a re-expiry may have drawn the stale fill too (an outer
 * `use cache` function around it), so it is refused and expires its tags one
 * level deeper. Only up to `JOINED_FILL_DEPTH`: otherwise, with fills of a
 * shared tag always overlapping, each refused fill's re-expiry would refuse
 * the next, and nothing carrying the tag would be stored until traffic paused.
 */
export function expireAgainAfterStaleFill(
  tags: Iterable<string>,
  begunAt: number
): boolean {
  const view = state();
  const now = localNow();
  let refused = false;
  for (const tag of new Set(tags)) {
    const found = markedSince(view, tag, begunAt);
    if (found === undefined) continue;
    if (found.verdict === "gone") refused = true;
    if (found.depth >= JOINED_FILL_DEPTH) continue;
    if (found.verdict === "gone") {
      view.again ??= new Map();
      const depths = view.again.get(tag) ?? [];
      depths[found.depth] = now;
      view.again.set(tag, depths);
    } else {
      view.againStale ??= new Map();
      const marks = view.againStale.get(tag) ?? [];
      // Joined to the re-mark this depth already holds, as a new mark joins
      // a tag's row: a window that has ended stays ended (`goneBefore`), so
      // a page that joined a fill under it, and holds that fill's old value,
      // is not served stale again under a later window.
      marks[found.depth] = mergeStaleMark(
        marks[found.depth],
        now,
        Math.max(0, found.until - now)
      );
      view.againStale.set(tag, marks);
    }
  }
  return refused;
}

/**
 * The latest expiry among `tags`, on this process's clock; 0 when none expired.
 * A stale mark counts only where it has made entries gone: an ended window,
 * and a window past its end. One still open does not, since Next.js discards
 * every entry begun before what this answers, where a stale one is served.
 */
export function latestExpiry(tags: Iterable<string>): number {
  const view = state();
  let latest = 0;
  for (const tag of tags) {
    const expiredAt = expiryOf(view, tag);
    if (expiredAt > 0) latest = Math.max(latest, expiredAt - offsetOf(view));
    latest = Math.max(latest, staleGoneBefore(view, tag));
  }
  return latest;
}

/** Before when `tag`'s stale marks have made entries gone, on this process's clock; 0 for none. */
function staleGoneBefore(view: ViewState, tag: string): number {
  const now = Date.now();
  const offset = offsetOf(view);
  // Judged on the mark's own clock, as `staleVerdict` judges an entry, and
  // brought back to this process's.
  const goneBefore = (mark: StaleMark, clockOffset: number): number => {
    const before = markGoneBefore(mark, now + clockOffset);
    return before > 0 ? before - clockOffset : 0;
  };
  return Math.max(
    0,
    ...staleMarksOf(view, tag).map(({ mark, onDatabaseClock }) =>
      goneBefore(mark, onDatabaseClock ? offset : 0)
    ),
    ...(view.againStale?.get(tag) ?? []).map(mark =>
      mark === undefined ? 0 : goneBefore(mark, 0)
    )
  );
}

/**
 * What became of an expiry outside this process: recorded in the ledger; no
 * ledger published; no table yet (a migration not run, so no instance shares
 * expiries yet); or a write the database refused, which a retry may get past.
 */
export type ExpiryRecord = "recorded" | "no-ledger" | "no-table" | "failed";

/**
 * Expires `tags` now: in this process at once, so this instance never serves
 * its own write stale, and in the ledger for every other instance. A refused
 * write is warned about once. This instance stays correct whatever the
 * answer; a caller that must reach other instances decides from it whether to
 * keep the tags.
 */
export async function expireTags(
  tags: readonly string[]
): Promise<ExpiryRecord> {
  const view = state();
  const now = localNow();
  for (const tag of tags) view.own.set(tag, now);
  return record(view, tags, false);
}

/**
 * What became of a stale mark outside this process: recorded; no stale marks
 * published (with or without a ledger); no table yet; or a write the database
 * refused or did not answer, which a retry may get past. Each but the first
 * leaves the caller to expire the tags at once, or to retry the mark.
 */
export type StaleRecord =
  | "recorded"
  | "no-store"
  | "no-table"
  | "failed"
  | "ended";

/**
 * Marks `tags` stale now with the window `expireSeconds` asks for: in this
 * process at once (`ownStale`), so its own entries are served stale and
 * refreshed from the next read, and in the stale marks for every other
 * instance. With no stale marks published nothing is marked, and the caller
 * expires the tags at once instead.
 */
export async function markTagsStale(
  tags: readonly string[],
  expireSeconds: number
): Promise<StaleRecord> {
  const view = state();
  if (view.ledger === undefined || view.staleMarks === undefined) {
    return "no-store";
  }
  const windowMs = staleWindowMs(expireSeconds);
  const now = localNow();
  view.ownStale ??= new Map();
  const made = new Map<string, StaleMark>();
  for (const tag of tags) {
    const mark = mergeStaleMark(view.ownStale.get(tag), now, windowMs);
    view.ownStale.set(tag, mark);
    made.set(tag, mark);
    // Not in the shared row until this record lands.
    view.ownStaleLanded?.delete(tag);
    view.ownStaleLandedAt?.delete(tag);
  }
  const { outcome, at } = await recordStale(
    view,
    tags,
    { ms: windowMs },
    false
  );
  if (outcome === "recorded") noteOwnMarksLanded(view, made, at);
  return outcome;
}

/**
 * Records a stale mark of `tags` again, for other instances, without marking
 * them in this process a second time: a retry of a refused record. Its window
 * runs to `until`, the refused mark's own end on this process's clock, worked
 * out once the record has a slot, so neither a late retry nor a wait for a
 * slot opens a window past the one the mark asked for. Answers `"ended"` when
 * none of it is left.
 */
export async function recordStaleMarksAgain(
  tags: readonly string[],
  until: number
): Promise<StaleRecord> {
  const view = state();
  const owned = new Map(tags.map(tag => [tag, view.ownStale?.get(tag)]));
  const { outcome } = await recordStale(view, tags, { until }, true);
  // A retry keeps no database time: its join is not exact (see `staleMarksOf`).
  if (outcome === "recorded") noteOwnMarksLanded(view, owned, undefined);
  return outcome;
}

/**
 * Notes that this process's own marks `owned`, as they were when a record of
 * them began, are in the stale marks now, and, for a first record, the
 * database's time `writtenAt` they were written at. A mark made meanwhile is
 * not.
 */
function noteOwnMarksLanded(
  view: ViewState,
  owned: ReadonlyMap<string, StaleMark | undefined>,
  writtenAt: number | undefined
): void {
  const landedAt = Date.now();
  for (const [tag, mark] of owned) {
    if (mark === undefined || view.ownStale?.get(tag) !== mark) continue;
    view.ownStaleLanded ??= new Map();
    view.ownStaleLanded.set(tag, landedAt);
    if (writtenAt === undefined) {
      view.ownStaleLandedAt?.delete(tag);
    } else {
      view.ownStaleLandedAt ??= new Map();
      view.ownStaleLandedAt.set(tag, writtenAt);
    }
  }
}

/** What a stale record answers when the window it was to carry had ended. */
const WINDOW_ENDED: unique symbol = Symbol("stale mark window ended");

/**
 * Writes a stale mark of `tags` to the stale marks, within the same bound as
 * the ledger's records; `again` marks a retry, which says nothing more.
 */
async function recordStale(
  view: ViewState,
  tags: readonly string[],
  window: { ms: number } | { until: number },
  again: boolean
): Promise<{ outcome: StaleRecord; at?: number }> {
  const marks = view.staleMarks;
  if (view.ledger === undefined || marks === undefined) {
    return { outcome: "no-store" };
  }
  let failure: unknown;
  try {
    // A retry is recorded as one: it never lengthens a newer mark's window.
    const answer = await withinLedgerBound(
      view,
      "record",
      (): Promise<StaleMarkWritten | false | typeof WINDOW_ENDED> => {
        const windowMs = "ms" in window ? window.ms : window.until - Date.now();
        if (!(windowMs > 0)) return Promise.resolve(WINDOW_ENDED);
        return marks.record(tags, windowMs, { retried: again });
      }
    );
    if (answer === WINDOW_ENDED) return { outcome: "ended" };
    if (answer === false) return { outcome: "no-table" };
    // The database's time the mark was written at, for its own marks' order.
    if (typeof answer === "object") {
      return { outcome: "recorded", at: answer.at };
    }
    failure =
      answer === NO_ANSWER
        ? `no answer within ${LEDGER_CALL_TIMEOUT_MS} ms`
        : "an earlier record has not answered";
  } catch (error) {
    failure = error;
  }
  warnOnce("the cache tag stale marks could not record a mark", failure);
  if (!again) {
    getNextlyLogger().warn({
      kind: "cache-tag-stale-mark-failed",
      message: `the cache tag stale marks refused the stale mark of ${tags.join(", ")}; it is retried, and the tags expire at once if it keeps failing`,
      tags: [...tags],
      error: failure instanceof Error ? failure.message : String(failure),
    });
  }
  return { outcome: "failed" };
}

/**
 * Records `tags` again, for other instances, without expiring them in this
 * process a second time: their expiry here is the one made when they were
 * written, and an entry regenerated since then is fresh.
 */
export function recordExpiredTagsAgain(
  tags: readonly string[]
): Promise<ExpiryRecord> {
  return record(state(), tags, true);
}

/** Writes `tags` to the ledger; `again` marks a retry of an earlier expiry. */
async function record(
  view: ViewState,
  tags: readonly string[],
  again: boolean
): Promise<ExpiryRecord> {
  const ledger = view.ledger;
  if (ledger === undefined) return "no-ledger";
  // Numbered as it starts, so a refusal is ordered with the records that
  // land; see TURNED_AWAY below for one that never starts.
  let seq = 0;
  const begin = () => {
    view.recordSeq += 1;
    seq = view.recordSeq;
    return seq;
  };
  try {
    // What a record that lands stores, even one given up on: a late one is
    // the expiry this process judges by, and a retry need not make it again.
    const answer = await withinLedgerBound(view, "record", () => {
      const attempt = begin();
      return ledger.record(tags).then(stored => {
        if (stored === false) return stored;
        for (const [tag, at] of stored) {
          // The time it replaces stays this process's while a lookup may
          // still hold it, whichever copy of this module recorded it.
          const before = view.mine.get(tag);
          if (before !== undefined && before !== at) {
            keepSupersededRecord(view, tag, before);
          }
          view.mine.set(tag, at);
          view.landedSeq.set(
            tag,
            Math.max(view.landedSeq.get(tag) ?? 0, attempt)
          );
        }
        return stored;
      });
    });
    if (answer === TURNED_AWAY) {
      // A retry that never started leaves the refusals as they were: the
      // stuck call it waited behind may still land and cover them. A write's
      // own record that never started is a refusal of its own, later than any
      // call under way, which an earlier one landing cannot cover.
      if (again) {
        warnOnce(
          "the cache tag expiry ledger could not record an expiry",
          "an earlier record has not answered"
        );
      } else {
        refused(
          view,
          tags,
          begin(),
          again,
          "an earlier record has not answered"
        );
      }
      return "failed";
    }
    if (answer === NO_ANSWER) {
      refused(
        view,
        tags,
        seq,
        again,
        `no answer within ${LEDGER_CALL_TIMEOUT_MS} ms`
      );
      return "failed";
    }
    return answer === false ? "no-table" : "recorded";
  } catch (error) {
    refused(view, tags, seq, again, error);
    return "failed";
  }
}

/**
 * Says that the ledger refused `tags`: once as the ledger's state, and for a
 * first attempt with its tags, so the content another instance may still
 * serve stale can be named. A retry of tags already said is not, since the
 * retry says when it begins and when it succeeds.
 */
function refused(
  view: ViewState,
  tags: readonly string[],
  seq: number,
  again: boolean,
  error: unknown
): void {
  const at = Date.now();
  for (const tag of tags) {
    const before = view.refusals.get(tag)?.seq ?? 0;
    view.refusals.set(tag, { seq: Math.max(before, seq), at });
  }
  warnOnce("the cache tag expiry ledger could not record an expiry", error);
  if (again) return;
  getNextlyLogger().warn({
    kind: "cache-tag-record-failed",
    message: `the cache tag expiry ledger refused the expiry of ${tags.join(", ")}; it is retried until recorded`,
    tags: [...tags],
    error: error instanceof Error ? error.message : String(error),
  });
}

/**
 * Whether the latest refused record of `tag` is covered by one that landed
 * since: that attempt itself, answering after it was given up on, or a later
 * one. An earlier attempt landing late covers nothing: it read the database's
 * time before the refused write's, which it may not have followed.
 */
export function refusalLanded(tag: string): boolean {
  const view = state();
  const refusal = view.refusals.get(tag);
  return refusal !== undefined && (view.landedSeq.get(tag) ?? 0) >= refusal.seq;
}

/**
 * Forgets the refusals a landed record covers, once the retry has acted on
 * them, so tags another flush recorded leave nothing behind. Those not yet
 * covered stay, and age out with the ledger's retention.
 */
export function forgetLandedRefusals(): void {
  const view = state();
  for (const [tag, refusal] of view.refusals) {
    if ((view.landedSeq.get(tag) ?? 0) >= refusal.seq) {
      view.refusals.delete(tag);
    }
  }
}
