/**
 * What an action that stores the editor's work waits for, and what the last
 * one came to.
 *
 * Before Save or Publish stores anything, every surface holding work outside
 * the form commits it (`registerBeforeAction`), and every write the document
 * depends on but does not contain settles (`trackWrite`); a failed one refuses
 * the store, naming it. What the last store came to is kept for the save state.
 *
 * Held in refs where an action reads them after awaiting, when the render it
 * started from is already stale, and where a registration made by an effect
 * must count before the next render.
 *
 * @module components/features/entries/EntryForm/useStoringGate
 */
import { useCallback, useRef, useState } from "react";

import { toast } from "@admin/components/ui";
import { apiErrorMessage } from "@admin/lib/api/parseApiError";

import { MOVED_MESSAGE, submitBusy } from "./submit-outcome";
import type {
  BeforeDocumentAction,
  DocumentActionOutcome,
  GoingLive,
  GoingLiveStep,
  StoreReadiness,
} from "./useDocumentActionBindings";
import type { ConflictSettled } from "./useVersionConflict";

/** What the last storing action came to. */
export type LastStore =
  | { kind: "none" }
  | { kind: "stored"; at: Date }
  | { kind: "failed"; message: string; action: string };

/**
 * What the tracked writes came to once none is on its way: null when every
 * one landed, the label and message of one whose latest attempt failed, or
 * `still-writing` when writes kept starting past the bound a store waits.
 */
export type TrackedWritesVerdict =
  | null
  | {
      readonly kind: "failed";
      readonly label: string;
      readonly message: string;
    }
  | { readonly kind: "still-writing" };

export interface StoringGate {
  registerBeforeAction: (handler: BeforeDocumentAction) => () => void;
  trackWrite: (label: string, write: Promise<unknown>) => void;
  /**
   * Waits for the tracked writes alone, as a store waits for them, readying
   * nothing: for a second document stored from inside this editor, which
   * depends on the same writes (a site-wide style change) but is not this
   * document's store.
   */
  settleWrites: () => Promise<TrackedWritesVerdict>;
  /**
   * Wraps an action that stores the editor's work: it runs once that work is
   * ready. `perform` is handed the going-live steps the handlers gave
   * (`StoreReadiness.beforeGoingLive`): run already, unless
   * `defersGoingLive`, where `perform` runs them itself right before it
   * publishes the language on screen.
   */
  storing: (
    action: string,
    perform: (goingLive: GoingLive) => Promise<DocumentActionOutcome>,
    options?: { readonly defersGoingLive?: boolean }
  ) => () => Promise<DocumentActionOutcome>;
  lastStore: LastStore;
  /** Whether a storing action is readying the work or a tracked write is in flight. */
  inFlight: boolean;
  /**
   * The storing action under way (`save`, `publish`), or null when none is:
   * a tracked write alone is in flight then, or nothing is.
   */
  storingAction: string | null;
  /** Whether a tracked write is still on its way. */
  writesPending: boolean;
  /** The label and message of a tracked write whose latest attempt failed. */
  trackedFailure: { label: string; message: string } | null;
}

/**
 * @param scope Which document, in which language, the gate stores for. What
 *   the last store came to belongs to that scope alone: a failed Publish of one
 *   translation offers its Retry only while that translation is on screen, and
 *   a Retry that ran in another would store, or publish, the wrong one.
 * @param conflictSettled How the form's last refused save was settled. The
 *   author's choices there store or replace the work without a storing
 *   action, so a failure kept from the refusal is no longer about anything:
 *   its Retry would store the document again.
 */
/**
 * How many rounds of tracked writes a store waits through. Each round awaits
 * every write pending at its start; a write that starts during one is caught
 * by the next. Writes still starting after this many are a surface that keeps
 * writing, and the store is refused rather than held.
 */
const MAX_WRITE_PASSES = 5;

/**
 * How many times a store readies the work, a handler having found it changed
 * just before the write. Work still changing after this many is refused.
 */
const MAX_READY_PASSES = 3;

const stillWriting: DocumentActionOutcome = {
  ok: false,
  reason: "busy",
  message: "Changes on this page are still being saved. Try again in a moment.",
  beforeWrite: true,
};

/**
 * A store whose editor moved to another document or language while it
 * readied: the form now holds that one's values, and the store would write
 * them into the one it started in, so it writes nothing.
 */
const moved: DocumentActionOutcome = {
  ok: false,
  reason: "refused",
  message: MOVED_MESSAGE,
  beforeWrite: true,
};

/**
 * A store's refusal said by the gate itself, once: it settled after the
 * editor moved, so the Save state, which answers for what is on screen now,
 * doesn't show it.
 */
function reportedAfterMove(
  outcome: Exclude<DocumentActionOutcome, { ok: true }>
): DocumentActionOutcome {
  toast.error(outcome.message, { id: "store-after-move" });
  return { ...outcome, reported: true };
}

/**
 * A storing action started while another readies or stores: it would run the
 * handlers again over the first one's question, and store the work twice.
 */
const storeBusy: DocumentActionOutcome = {
  ok: false,
  reason: "busy",
  message: submitBusy.ok ? "" : submitBusy.message,
  beforeWrite: true,
};

/** What an action comes to when a before-action handler called it off. */
const BEFORE_CANCELLED: DocumentActionOutcome = {
  ok: false,
  reason: "cancelled",
  message: "Cancelled.",
};

/** Whether `error` is an `AbortError`, however it was raised. */
function isAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

export function useStoringGate(
  scope: string,
  conflictSettled: ConflictSettled | null = null
): StoringGate {
  const beforeActions = useRef(new Set<BeforeDocumentAction>());
  const registerBeforeAction = useCallback((handler: BeforeDocumentAction) => {
    beforeActions.current.add(handler);
    return () => {
      beforeActions.current.delete(handler);
    };
  }, []);

  const writes = useRef({
    next: 0,
    pending: new Map<number, Promise<unknown>>(),
    // The latest attempt of each change, so an older attempt settling late
    // cannot overrule a newer one.
    latest: new Map<string, number>(),
    failed: new Map<string, string>(),
  });
  // Re-rendered when a tracked write starts or settles, for what reads them.
  const [, setWritesChanged] = useState(0);
  const trackWrite = useCallback((label: string, write: Promise<unknown>) => {
    const tracked = writes.current;
    const key = tracked.next++;
    tracked.pending.set(key, write);
    tracked.latest.set(label, key);
    setWritesChanged(n => n + 1);
    const isLatest = () => tracked.latest.get(label) === key;
    void write
      .then(
        () => {
          if (isLatest()) tracked.failed.delete(label);
        },
        (error: unknown) => {
          if (isLatest()) {
            tracked.failed.set(
              label,
              apiErrorMessage(error, "it couldn't be saved.")
            );
          }
        }
      )
      .finally(() => {
        tracked.pending.delete(key);
        setWritesChanged(n => n + 1);
      });
  }, []);

  /**
   * Every tracked write settled, including one started while an earlier one
   * was being waited for, and what they came to. Bounded, so writes that keep
   * starting are answered as still writing rather than waited for forever.
   */
  const settleWrites = useCallback(async (): Promise<TrackedWritesVerdict> => {
    for (let pass = 0; writes.current.pending.size > 0; pass++) {
      if (pass === MAX_WRITE_PASSES) return { kind: "still-writing" };
      await Promise.allSettled([...writes.current.pending.values()]);
    }
    const failure = firstFailure(writes.current.failed);
    return failure === null ? null : { kind: "failed", ...failure };
  }, []);

  /**
   * The tracked writes settled and none failed: the store's refusal when one
   * did or they kept starting, or null.
   */
  const writesSettled = async (): Promise<DocumentActionOutcome | null> => {
    const verdict = await settleWrites();
    if (verdict === null) return null;
    if (verdict.kind === "still-writing") return stillWriting;
    return {
      ok: false,
      reason: "refused",
      message: `${verdict.label} wasn't saved, so this page wasn't either: ${verdict.message}`,
      beforeWrite: true,
    };
  };

  /**
   * Runs `steps` over one store, as an action's handlers and its going-live
   * steps both run: in order, each awaited, with the store's checks
   * collected into `checks`. Answers the refusal a step or the tracked
   * writes gave, or null when they all went through. The one place either
   * kind is run, so a handler's refusal and a step's are said alike.
   */
  const runOver = async (
    steps: readonly ((store: StoreReadiness) => void | Promise<void>)[],
    checks: (() => boolean)[],
    goingLive: GoingLiveStep[]
  ): Promise<DocumentActionOutcome | null> => {
    let refused: DocumentActionOutcome | null = null;
    try {
      const store: StoreReadiness = {
        writesSettled: async () => {
          const outcome = await writesSettled();
          refused ??= outcome;
          return outcome === null;
        },
        checkBeforeWrite: check => {
          checks.push(check);
        },
        beforeGoingLive: step => {
          goingLive.push(step);
        },
      };
      for (const step of steps) {
        await step(store);
      }
    } catch (error) {
      // A handler that asked the author a question and was told no: the
      // action is cancelled, not failed, so the save state is left as it was
      // and nothing is announced. `AbortError` is the platform's own name for
      // an operation its caller called off.
      if (isAbort(error)) return BEFORE_CANCELLED;
      return {
        ok: false,
        reason: "failed",
        message: apiErrorMessage(error, "An open edit couldn't be committed."),
        beforeWrite: true,
      };
    }
    return refused;
  };

  /**
   * Readies the editor's work for an action that stores it: every open edit
   * committed, every tracked write settled and none failed. Answers with the
   * refusal when it is not ready, or null when it is.
   *
   * The handlers run first, so an open edit is committed at once, and the
   * tracked writes are settled after them. A handler that acts on the server
   * for the store (publishing what the document needs) waits for them itself,
   * through `writesSettled`, and does not act when one failed: the store is
   * then refused, and what it did would stand without it. That refusal is the
   * store's answer, though the writes have settled by the time it would ask
   * again: a write retried meanwhile must not let the store go ahead without
   * what the handler did not do.
   *
   * The going-live steps the handlers give are run after them, over the same
   * checks, unless the action defers them; deferred, they are collected into
   * `goingLive` for the action to run.
   */
  const readyOnce = async (
    action: string,
    checks: (() => boolean)[],
    goingLive: GoingLiveStep[],
    defersGoingLive: boolean
  ): Promise<DocumentActionOutcome | null> => {
    const handlers = [...beforeActions.current].map(
      before => (store: StoreReadiness) => before(action, store)
    );
    const refused = await runOver(handlers, checks, goingLive);
    if (refused !== null) return refused;
    if (!defersGoingLive && goingLive.length > 0) {
      const stepRefused = await runOver([...goingLive], checks, []);
      if (stepRefused !== null) return stepRefused;
    }
    return writesSettled();
  };

  /**
   * Readies the work, then makes each handler's check before the write, with
   * nothing awaited between them and the store: the handlers ran with awaits
   * between them, and a later one's write is settled after an earlier one has
   * judged the work, so the work may have changed since. A check that finds
   * it has runs every handler again, so each judges the work as stored. Work
   * still changing after a few rounds is refused rather than chased.
   *
   * Answers the going-live steps the last round's handlers gave, for an action
   * that defers them.
   */
  const readyToStore = async (
    action: string,
    defersGoingLive: boolean
  ): Promise<{
    outcome: DocumentActionOutcome | null;
    goingLive: readonly GoingLiveStep[];
  }> => {
    for (let pass = 0; pass < MAX_READY_PASSES; pass++) {
      const checks: (() => boolean)[] = [];
      const goingLive: GoingLiveStep[] = [];
      const outcome = await readyOnce(
        action,
        checks,
        goingLive,
        defersGoingLive
      );
      if (outcome !== null || checks.every(check => check())) {
        return { outcome, goingLive };
      }
    }
    return { outcome: stillWriting, goingLive: [] };
  };

  /**
   * Runs deferred going-live steps, as a round of readying runs its handlers:
   * each step's checks made right after, with nothing awaited before the
   * caller's write, and every step run again where one finds the work
   * changed, a few rounds at most.
   */
  const goingLiveOf =
    (steps: readonly GoingLiveStep[]): GoingLive =>
    async () => {
      if (steps.length === 0) return null;
      for (let pass = 0; pass < MAX_READY_PASSES; pass++) {
        const checks: (() => boolean)[] = [];
        const refused = await runOver(steps, checks, []);
        if (refused !== null) return refused;
        const settled = await writesSettled();
        if (settled !== null) return settled;
        if (checks.every(check => check())) return null;
      }
      return stillWriting;
    };

  const [lastStore, setLastStore] = useLastStore(scope, conflictSettled);
  const [readying, setReadying] = useState(0);
  // Which action is storing, for a surface that says so on that action's own
  // control ("Publishing…" rather than "Saving…").
  const [storingAction, setStoringAction] = useState<string | null>(null);
  // This visit to the document and language: a new one each time the scope
  // changes, so going away and coming back is a move too, as the form has
  // started afresh from that language's values in between.
  const currentVisit = useRef({ scope });
  if (currentVisit.current.scope !== scope) currentVisit.current = { scope };
  const record = (
    startedIn: { scope: string },
    action: string,
    outcome: DocumentActionOutcome
  ) => {
    // A store that settles after the scope changed answers for a document no
    // longer on screen.
    if (startedIn !== currentVisit.current) return;
    if (outcome.ok || outcome.stored === true) {
      setLastStore({ kind: "stored", at: new Date() });
    } else if (outcome.reason !== "busy" && outcome.reason !== "cancelled") {
      setLastStore({ kind: "failed", message: outcome.message, action });
    }
  };

  /*
   * Inside the performer, so the control and `run` cannot differ about what
   * a store waits for.
   */
  // One storing action at a time. The control is withheld while one is in
  // flight, but only once that renders, and `run` can be called twice before
  // it does.
  const storingNow = useRef(false);
  const storing =
    (
      action: string,
      perform: (goingLive: GoingLive) => Promise<DocumentActionOutcome>,
      options?: { readonly defersGoingLive?: boolean }
    ) =>
    async (): Promise<DocumentActionOutcome> => {
      const defersGoingLive = options?.defersGoingLive === true;
      if (storingNow.current) return storeBusy;
      storingNow.current = true;
      const startedIn = currentVisit.current;
      setReadying(n => n + 1);
      setStoringAction(action);
      try {
        // Readying awaits the editor's work, and the editor can move to
        // another document or language meanwhile: asked once it is ready.
        const ready = await readyToStore(action, defersGoingLive);
        // Run already, unless the action runs them itself.
        const goingLive = defersGoingLive
          ? goingLiveOf(ready.goingLive)
          : () => Promise.resolve(null);
        const outcome =
          ready.outcome ??
          (currentVisit.current === startedIn
            ? await perform(goingLive)
            : moved);
        record(startedIn, action, outcome);
        return saidOnceDone(outcome, currentVisit.current === startedIn);
      } finally {
        storingNow.current = false;
        setReadying(n => n - 1);
        setStoringAction(null);
      }
    };

  return {
    registerBeforeAction,
    trackWrite,
    settleWrites,
    storing,
    lastStore,
    inFlight: readying > 0 || writes.current.pending.size > 0,
    storingAction,
    writesPending: writes.current.pending.size > 0,
    trackedFailure: firstFailure(writes.current.failed),
  };
}

/**
 * What a store answers once done. Refused after a move, nothing on screen
 * shows it, so it is said here; a busy or cancelled store says nothing.
 */
function saidOnceDone(
  outcome: DocumentActionOutcome,
  stayed: boolean
): DocumentActionOutcome {
  if (stayed || outcome.ok) return outcome;
  if (outcome.reason === "busy" || outcome.reason === "cancelled") {
    return outcome;
  }
  return reportedAfterMove(outcome);
}

/**
 * What the last storing action came to, for the save state. Busy and
 * cancelled are not answers about the work, so they leave it as it was.
 *
 * Another document or language clears it, and coming back does not bring it
 * back: the answer was about the work as it stood, and that work has since
 * been replaced on screen. So does settling a refused save. Both are taken in
 * while rendering, so no render offers a stale Retry beside the document it
 * is no longer about.
 */
function useLastStore(
  scope: string,
  conflictSettled: ConflictSettled | null
): [LastStore, (lastStore: LastStore) => void] {
  const [lastStore, setLastStore] = useState<LastStore>({ kind: "none" });
  const [scopeShown, setScopeShown] = useState(scope);
  if (scopeShown !== scope) {
    setScopeShown(scope);
    setLastStore({ kind: "none" });
  }
  const [settledShown, setSettledShown] = useState(conflictSettled);
  if (settledShown !== conflictSettled) {
    setSettledShown(conflictSettled);
    setLastStore(storeAfter(conflictSettled));
  }
  return [lastStore, setLastStore];
}

/** What the last store came to, once a refused save has been settled. */
function storeAfter(settled: ConflictSettled | null): LastStore {
  return settled?.kind === "saved"
    ? { kind: "stored", at: settled.at }
    : { kind: "none" };
}

function firstFailure(
  failed: ReadonlyMap<string, string>
): { label: string; message: string } | null {
  const first = failed.entries().next();
  return first.done === true
    ? null
    : { label: first.value[0], message: first.value[1] };
}
