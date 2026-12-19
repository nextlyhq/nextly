/**
 * A store waits for the editor's work to be ready before it writes: open
 * edits committed by a view's before-action handlers, tracked writes settled.
 * The editor can move to another document or language meanwhile, and then the
 * form holds that one's values: the store, bound to where it started, writes
 * nothing. A store that stops before its write says so itself.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@admin/components/ui", () => ({ toast }));

import { SERVER_UNREACHED } from "@admin/lib/api/no-answer";

import type {
  DocumentActionOutcome,
  StoreReadiness,
} from "../useDocumentActionBindings";
import { useStoringGate } from "../useStoringGate";

beforeEach(() => {
  vi.clearAllMocks();
});

const MOVED =
  "You moved to another language or document before this was saved; nothing was stored.";

/** A gate over one document and language, whose scope a test can move. */
function renderGate() {
  return renderHook(({ scope }: { scope: string }) => useStoringGate(scope), {
    initialProps: { scope: "authors:e1:en" },
  });
}

/** A before-action handler that commits when the test says. */
function slowHandler() {
  let commit: () => void = () => {};
  const handler = () =>
    new Promise<void>(resolve => {
      commit = resolve;
    });
  return { handler, commit: () => commit() };
}

describe("useStoringGate", () => {
  it("stores nothing once the editor moved to another language while the store readied", async () => {
    const { result, rerender } = renderGate();
    const slow = slowHandler();
    act(() => {
      result.current.registerBeforeAction(slow.handler);
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let storing: Promise<DocumentActionOutcome> | undefined;
    act(() => {
      storing = result.current.storing("save", perform)();
    });
    // A switch to a language already cached: the form now holds its values.
    rerender({ scope: "authors:e1:de" });
    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      slow.commit();
      outcome = await storing;
    });

    expect(perform).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      ok: false,
      reason: "refused",
      message: MOVED,
      beforeWrite: true,
      reported: true,
    });
    // The Save state answers for the language on screen, so the gate says
    // it once itself.
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(MOVED, expect.anything());
  });

  it("stores nothing once the editor went to another language and back while the store readied", async () => {
    const { result, rerender } = renderGate();
    const slow = slowHandler();
    act(() => {
      result.current.registerBeforeAction(slow.handler);
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let storing: Promise<DocumentActionOutcome> | undefined;
    act(() => {
      storing = result.current.storing("save", perform)();
    });
    // Away and back: the same language, but the form started afresh from
    // its cached values meanwhile.
    rerender({ scope: "authors:e1:de" });
    rerender({ scope: "authors:e1:en" });
    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      slow.commit();
      outcome = await storing;
    });

    expect(perform).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, message: MOVED });
  });

  it("says once itself why a store that settled after a move stopped", async () => {
    const { result, rerender } = renderGate();
    let refuse: (outcome: DocumentActionOutcome) => void = () => {};
    let writing = false;
    const perform = () =>
      new Promise<DocumentActionOutcome>(resolve => {
        writing = true;
        refuse = resolve;
      });

    let storing: Promise<DocumentActionOutcome> | undefined;
    act(() => {
      storing = result.current.storing("save", perform)();
    });
    // The write is under way when the editor moves.
    await vi.waitFor(() => expect(writing).toBe(true));
    rerender({ scope: "authors:e1:de" });
    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      refuse({ ok: false, reason: "refused", message: "Not this time." });
      outcome = await storing;
    });

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Not this time.",
      expect.anything()
    );
    expect(outcome).toMatchObject({ reported: true });
  });

  it("stores where the editor stayed on its document and language", async () => {
    const { result } = renderGate();
    const slow = slowHandler();
    act(() => {
      result.current.registerBeforeAction(slow.handler);
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let storing: Promise<DocumentActionOutcome> | undefined;
    act(() => {
      storing = result.current.storing("save", perform)();
    });
    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      slow.commit();
      outcome = await storing;
    });

    expect(perform).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ ok: true });
  });

  it("counts work stored by an action that then stopped to ask, and only where it stored it", async () => {
    const { result } = renderGate();
    const asks =
      (stored: boolean) => async (): Promise<DocumentActionOutcome> => ({
        ok: false,
        reason: "cancelled",
        message: "Choose what to publish.",
        ...(stored ? { stored: true as const } : {}),
      });
    const fails = async (): Promise<DocumentActionOutcome> => ({
      ok: false,
      reason: "failed",
      message: "The server is down.",
    });

    await act(async () => {
      await result.current.storing("publish", fails)();
    });
    // Nothing was stored, so the failure still stands.
    await act(async () => {
      await result.current.storing("publish", asks(false))();
    });
    expect(result.current.lastStore.kind).toBe("failed");

    await act(async () => {
      await result.current.storing("publish", asks(true))();
    });
    expect(result.current.lastStore.kind).toBe("stored");
  });

  it("marks a store a view's open edit stopped before its write", async () => {
    const { result } = renderGate();
    act(() => {
      result.current.registerBeforeAction(async () => {
        throw new Error("The block couldn't be committed.");
      });
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing("save", perform)();
    });

    expect(perform).not.toHaveBeenCalled();
    expect(outcome).toEqual({
      ok: false,
      reason: "failed",
      message: "The block couldn't be committed.",
      beforeWrite: true,
    });
  });

  it("says the server couldn't be reached where a check before the store, or a write it waits for, got no answer", async () => {
    // A publish asks the server what it needs before it stores anything, so
    // a lost connection is met there first.
    const { result } = renderGate();
    const lost = () => new TypeError("Failed to fetch");
    const withdraw = result.current.registerBeforeAction(async () => {
      throw lost();
    });
    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing("publish", async () => ({
        ok: true,
      }))();
    });
    expect(outcome).toMatchObject({ ok: false, message: SERVER_UNREACHED });

    withdraw();
    let verdict: unknown;
    await act(async () => {
      result.current.trackWrite("Site colours", Promise.reject(lost()));
      await Promise.resolve();
      verdict = await result.current.settleWrites();
    });
    expect(verdict).toMatchObject({ message: SERVER_UNREACHED });
  });

  /**
   * A handler that judges `work` and checks it before the write, and one
   * after it that changes the work `changes` times, as an author's edit
   * during a later handler's wait would.
   */
  function judgedThenChanged(changes: number) {
    let work = 0;
    let judged = 0;
    const judge = vi.fn((_action: string, store: StoreReadiness) => {
      const seen = work;
      judged += 1;
      store.checkBeforeWrite(() => work === seen);
    });
    const change = () => {
      if (judged <= changes) work += 1;
    };
    return { judge, change };
  }

  it("runs every handler again when a check before the write finds the work changed", async () => {
    const { result } = renderGate();
    const { judge, change } = judgedThenChanged(1);
    act(() => {
      result.current.registerBeforeAction(judge);
      result.current.registerBeforeAction(change);
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing("publish", perform)();
    });

    expect(judge).toHaveBeenCalledTimes(2);
    expect(perform).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({ ok: true });
  });

  it("refuses a store whose work keeps changing before its write", async () => {
    const { result } = renderGate();
    const { judge, change } = judgedThenChanged(Number.POSITIVE_INFINITY);
    act(() => {
      result.current.registerBeforeAction(judge);
      result.current.registerBeforeAction(change);
    });
    const perform = vi.fn(
      async (): Promise<DocumentActionOutcome> => ({ ok: true })
    );

    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing("publish", perform)();
    });

    expect(perform).not.toHaveBeenCalled();
    expect(judge).toHaveBeenCalledTimes(3);
    expect(outcome).toMatchObject({ ok: false, reason: "busy" });
  });
});

describe("useStoringGate: the tracked writes alone", () => {
  // What a second document stored from inside this editor waits for: the
  // same writes the editor's own store waits for, with nothing readied.
  it("waits for a tracked write on its way, then answers that all landed", async () => {
    const { result } = renderGate();
    let land: () => void = () => {};
    act(() => {
      result.current.trackWrite(
        "Site colours",
        new Promise<void>(resolve => {
          land = resolve;
        })
      );
    });

    let answered = false;
    let verdict: unknown = "unanswered";
    const settling = result.current.settleWrites().then(answer => {
      answered = true;
      verdict = answer;
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(answered).toBe(false);

    await act(async () => {
      land();
      await settling;
    });
    expect(verdict).toBeNull();
  });

  it("names a tracked write whose latest attempt failed", async () => {
    const { result } = renderGate();
    await act(async () => {
      result.current.trackWrite(
        "Site colours",
        Promise.reject(new Error("The server is down."))
      );
      await Promise.resolve();
    });

    let verdict: unknown;
    await act(async () => {
      verdict = await result.current.settleWrites();
    });

    expect(verdict).toEqual({
      kind: "failed",
      label: "Site colours",
      message: "The server is down.",
    });
  });
});

describe("steps run right before the work goes live", () => {
  /** A handler that gives `step` for a publish, as a plugin's question does. */
  function givesStep(step: (store: StoreReadiness) => void | Promise<void>) {
    return (action: string, store: StoreReadiness) => {
      if (action === "publish") store.beforeGoingLive(step);
    };
  }

  it("runs a step after the handlers and before an action that publishes at once", async () => {
    const { result } = renderGate();
    const order: string[] = [];
    act(() => {
      result.current.registerBeforeAction((_action, store) => {
        order.push("handler");
        store.beforeGoingLive(() => {
          order.push("step");
        });
      });
    });

    await act(async () => {
      await result.current.storing("publish", async goingLive => {
        order.push("publish");
        // Run already: handing them over again runs nothing twice.
        await goingLive();
        return { ok: true };
      })();
    });

    expect(order).toEqual(["handler", "step", "publish"]);
  });

  it("runs no step for an action that defers them and never goes live, as a choice opened instead", async () => {
    const { result } = renderGate();
    const step = vi.fn();
    act(() => {
      result.current.registerBeforeAction(givesStep(step));
    });
    const perform = vi.fn(async () => ({ ok: true }) as const);

    await act(async () => {
      await result.current.storing("publish", perform, {
        defersGoingLive: true,
      })();
    });

    expect(perform).toHaveBeenCalledTimes(1);
    expect(step).not.toHaveBeenCalled();
  });

  it("runs a deferred step once, when the action goes live", async () => {
    const { result } = renderGate();
    const order: string[] = [];
    act(() => {
      result.current.registerBeforeAction((_action, store) => {
        order.push("handler");
        store.beforeGoingLive(() => {
          order.push("step");
        });
      });
    });

    let refused: DocumentActionOutcome | null = null;
    await act(async () => {
      await result.current.storing(
        "publish",
        async goingLive => {
          order.push("stored");
          refused = await goingLive();
          order.push("publish");
          return { ok: true };
        },
        { defersGoingLive: true }
      )();
    });

    expect(order).toEqual(["handler", "stored", "step", "publish"]);
    expect(refused).toBeNull();
  });

  it("cancels the action when the author calls a step off", async () => {
    const { result } = renderGate();
    act(() => {
      result.current.registerBeforeAction(
        givesStep(() => {
          throw new DOMException("No.", "AbortError");
        })
      );
    });
    const perform = vi.fn(async () => ({ ok: true }) as const);

    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing("publish", perform)();
    });

    expect(perform).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, reason: "cancelled" });
  });

  it("answers a deferred step's refusal to the action, which then publishes nothing", async () => {
    const { result } = renderGate();
    act(() => {
      result.current.registerBeforeAction(
        givesStep(() => {
          throw new Error("The parts could not be published.");
        })
      );
    });
    const publish = vi.fn();

    let outcome: DocumentActionOutcome | undefined;
    await act(async () => {
      outcome = await result.current.storing(
        "publish",
        async goingLive => {
          const refused = await goingLive();
          if (refused !== null) return refused;
          publish();
          return { ok: true };
        },
        { defersGoingLive: true }
      )();
    });

    expect(publish).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({
      ok: false,
      reason: "failed",
      message: "The parts could not be published.",
    });
  });

  it("runs a step again when its check finds the work changed after it", async () => {
    const { result } = renderGate();
    let edits = 0;
    const asked: number[] = [];
    act(() => {
      result.current.registerBeforeAction(
        givesStep(store => {
          const askedAbout = edits;
          asked.push(askedAbout);
          // An edit lands while the first answer is on its way.
          if (asked.length === 1) edits++;
          store.checkBeforeWrite(() => edits === askedAbout);
        })
      );
    });
    const perform = vi.fn(async () => ({ ok: true }) as const);

    await act(async () => {
      await result.current.storing("publish", perform)();
    });

    expect(asked).toEqual([0, 1]);
    expect(perform).toHaveBeenCalledTimes(1);
  });
});
