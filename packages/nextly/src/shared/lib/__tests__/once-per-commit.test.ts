/**
 * What the changes of one transaction owe at its commit is done once for all
 * of them, by the first change that stands, and not at all where none does.
 *
 * The adapter here runs no SQL: it says which transaction the flow is in and
 * keeps the effects held for it, so a case chooses which of them the commit
 * runs, as an adapter drops those of a part that was rolled back.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { oncePerCommit } from "../once-per-commit";

type HeldEffect = () => unknown;

class FakeAdapter {
  open: object | undefined;
  readonly held: HeldEffect[] = [];

  transactionInFlow() {
    if (this.open === undefined) return undefined;
    return {
      transaction: this.open,
      undone: () => false,
      madeHereUndone: () => false,
      runsOn: () => false,
    };
  }

  async afterCommit(effect: HeldEffect): Promise<void> {
    this.held.push(effect);
  }

  /** Commit, running the held effects `stands` keeps, in order. */
  async commit(stands: (index: number) => boolean = () => true) {
    this.open = undefined;
    const effects = this.held.splice(0);
    for (const [index, effect] of effects.entries()) {
      if (stands(index)) await effect();
    }
  }
}

describe("oncePerCommit", () => {
  const settle = vi.fn(async (_owed: readonly string[]) => undefined);
  let adapter: FakeAdapter;
  let hold: ReturnType<typeof oncePerCommit<string>>;

  beforeEach(() => {
    settle.mockClear();
    adapter = new FakeAdapter();
    hold = oncePerCommit<string>(settle);
  });

  it("holds nothing outside a transaction", async () => {
    expect(await hold(adapter, "a")).toBe(false);
    expect(adapter.held).toEqual([]);
    expect(settle).not.toHaveBeenCalled();
  });

  it("holds nothing on an adapter that records no transactions", async () => {
    const afterCommit = vi.fn(async () => undefined);
    expect(await hold({ afterCommit }, "a")).toBe(false);
    expect(afterCommit).not.toHaveBeenCalled();
  });

  it("settles every change once, after the commit", async () => {
    adapter.open = {};
    expect(await hold(adapter, "a")).toBe(true);
    expect(await hold(adapter, "b")).toBe(true);
    expect(settle).not.toHaveBeenCalled();

    await adapter.commit();

    expect(settle.mock.calls).toEqual([[["a", "b"]]]);
  });

  it("settles for a change that stands beside one that was rolled back", async () => {
    adapter.open = {};
    await hold(adapter, "undone");
    await hold(adapter, "kept");

    await adapter.commit(index => index === 1);

    expect(settle).toHaveBeenCalledTimes(1);
  });

  it("settles nothing when no change stands", async () => {
    adapter.open = {};
    await hold(adapter, "undone");

    await adapter.commit(() => false);

    expect(settle).not.toHaveBeenCalled();
  });

  it("settles each transaction's changes apart", async () => {
    adapter.open = {};
    await hold(adapter, "first");
    await adapter.commit();
    adapter.open = {};
    await hold(adapter, "second");
    await adapter.commit();

    expect(settle.mock.calls).toEqual([[["first"]], [["second"]]]);
  });
});
