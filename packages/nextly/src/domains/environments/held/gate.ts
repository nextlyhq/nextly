/**
 * The held gate: whether the running site is held, asked in front of every
 * send core makes, and what a held site may do with what already waits.
 *
 * Held mode is a gate, not a queue of its own: an email stays in the email
 * queue and a webhook delivery in the delivery table, each recording "held"
 * as its state and its reason, and nothing sends it while it is held. Only
 * adopting the copy, or a deploy that agrees with the stamp again, ends held
 * mode, since the environment service decides it once per start from the
 * stamp and the deploy; time passing and restarts never do. What was held
 * stays held when held mode ends, until a person chooses what happens to it.
 *
 * What a held site holds:
 * - everything it sends or queues itself: an email is stored held, unsent;
 * - on a copy of a database (its fingerprint is not the one the stamp
 *   recorded), everything already waiting in it as well, since nobody else
 *   sends from a copy: the waiting emails and webhook deliveries become held;
 * - on the stamped database itself (a Vercel preview pointed at production's
 *   database), nothing already waiting: those rows are the stamped site's,
 *   which may be running and sending them now, so the held site leaves them
 *   alone and never sends them itself. Its webhook drain does not run, and an
 *   email job it picks up is handed back for the stamped site to run.
 *
 * @module domains/environments/held/gate
 * @experimental
 */

import { getService } from "../../../di/service-access";

/** The reason a held send records, in every table that keeps one. @experimental */
export const HELD_REASON = "held";

/** The state or status a held send is kept in, in every table. @experimental */
export const HELD_STATE = "held";

/** Whether the site is held, and what it may hold. @experimental */
export interface HeldMode {
  readonly held: boolean;
  /**
   * Whether the sends already waiting in the database are this site's to
   * hold: a held site on a copy of a database, or one whose database can't be
   * told apart from a copy. Never true for a site that is not held.
   */
  readonly holdsWaiting: boolean;
  /**
   * Whether the database is known to be a copy: the stamp's fingerprint and
   * this database's are both known, and differ. Narrower than `holdsWaiting`,
   * which takes a database that can't be told apart as a copy too; only a
   * known copy may leave a mark in its database that outlasts held mode
   * (`copy-mark`), since an unknown one may be the stamped database itself.
   */
  readonly knownCopy: boolean;
}

/** The answer for a site that is not held. */
const NOT_HELD: HeldMode = Object.freeze({
  held: false,
  holdsWaiting: false,
  knownCopy: false,
});

/**
 * The held gate a sender asks: the answer, decided on the first ask, and the
 * answer already decided, read without asking the database (for a sender
 * inside a transaction, which may not wait on another connection).
 *
 * @experimental
 */
export interface HeldGate {
  now(): Promise<HeldMode>;
  known(): HeldMode | undefined;
}

// Per database adapter, on `globalThis`, as the environment's own answer is
// kept: a Next.js server holds several copies of a module, and each must read
// the one answer. The `_v1` is raised with any change to the shape.
const globalForHeld = globalThis as unknown as {
  __nextly_heldMode_v1?: {
    deciding: WeakMap<object, Promise<HeldMode>>;
    decided: WeakMap<object, HeldMode>;
  };
};

function answers(): {
  deciding: WeakMap<object, Promise<HeldMode>>;
  decided: WeakMap<object, HeldMode>;
} {
  globalForHeld.__nextly_heldMode_v1 ??= {
    deciding: new WeakMap(),
    decided: new WeakMap(),
  };
  return globalForHeld.__nextly_heldMode_v1;
}

/**
 * Whether the database the site runs on is the one its stamp was written in:
 * both fingerprints known and the same. An unknown one is not the same, so a
 * database that can't be told apart is held as a copy is.
 */
function sameDatabase(stamped: string | null, current: string | null): boolean {
  return stamped !== null && current !== null && stamped === current;
}

/** Decide the held mode from the environment service's one answer. */
async function decideHeldMode(): Promise<HeldMode> {
  // Loaded on the first ask, as every caller of the environment service
  // loads it, so a module that imports the gate does not load the start.
  const { currentSiteEnvironment, thisDatabaseFingerprint } = await import(
    "../current"
  );
  const state = await currentSiteEnvironment();
  if (!state.held) {
    // What a held copy left in a database it marked is held before this
    // answer lets anything be sent: every sender asks it first. A failure
    // fails the answer, so nothing is sent and the next ask settles again.
    const { settleHeldCopy, siteHeldWork } = await import("./at-start");
    await settleHeldCopy(siteHeldWork());
    return NOT_HELD;
  }
  const stamped = state.stamp?.databaseFingerprint ?? null;
  const current = stamped === null ? null : await thisDatabaseFingerprint();
  const mode: HeldMode = Object.freeze({
    held: true,
    holdsWaiting: !sameDatabase(stamped, current),
    knownCopy: stamped !== null && current !== null && stamped !== current,
  });
  // A known copy is marked as it is found held, before anything it records
  // could wait on a drain (`copy-mark`).
  if (mode.knownCopy) {
    const { markHeldCopy } = await import("./copy-mark");
    await markHeldCopy(getService("metaService"), new Date());
  }
  return mode;
}

/**
 * The running site's held mode: decided once per database adapter and kept,
 * as the environment is. A decision that fails is not kept, and its failure
 * reaches the sender, which then sends nothing: a send never goes out before
 * the site knows whether it is held.
 */
function heldModeNow(): Promise<HeldMode> {
  const adapter = getService("adapter");
  const kept = answers().deciding.get(adapter);
  if (kept !== undefined) return kept;
  const deciding = decideHeldMode().then(mode => {
    answers().decided.set(adapter, mode);
    return mode;
  });
  answers().deciding.set(adapter, deciding);
  deciding.catch(() => {
    if (answers().deciding.get(adapter) === deciding) {
      answers().deciding.delete(adapter);
    }
  });
  return deciding;
}

/** The held mode already decided for the running site, or undefined. */
function heldModeKnown(): HeldMode | undefined {
  try {
    return answers().decided.get(getService("adapter"));
  } catch {
    // No adapter registered: nothing has been decided.
    return undefined;
  }
}

/**
 * The running site's held gate, as core's senders are given it.
 *
 * @experimental
 */
export const siteHeldGate: HeldGate = Object.freeze({
  now: heldModeNow,
  known: heldModeKnown,
});
