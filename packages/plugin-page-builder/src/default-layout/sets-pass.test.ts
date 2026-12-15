import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../layout-removal/settle", () => ({
  settleLayoutRemovals: vi.fn(async () => undefined),
}));
vi.mock("./ensure-default", async importOriginal => ({
  ...(await importOriginal<typeof import("./ensure-default")>()),
  ensureDefaultLayout: vi.fn(async () => "kept"),
}));
vi.mock("./empty-seed", async importOriginal => ({
  ...(await importOriginal<typeof import("./empty-seed")>()),
  moveEmptySeedPages: vi.fn(async () => ({ kind: "done-before" })),
}));
vi.mock("./carry-over", async importOriginal => ({
  ...(await importOriginal<typeof import("./carry-over")>()),
  carryOverSets: vi.fn(async () => ({ kind: "carried", pages: 2, sets: 1 })),
}));

import {
  carryOverSets,
  holdSetsCarryOverForTestHarness,
  SETS_RETIRING,
} from "./carry-over";
import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import { CARRY_OVER_UNFINISHED, setsPass } from "./sets-pass";

/** A pass's deps, with the carry-over's record answering `record`. */
function deps(record: string | null, warn = vi.fn()): EnsureDefaultDeps {
  return {
    nextly: {} as EnsureDefaultDeps["nextly"],
    slugs: { layouts: "layouts", settings: "settings" },
    pagesSlug: "pages",
    removals: {} as EnsureDefaultDeps["removals"],
    warn,
    emptySeed: {
      mark: { read: async () => null, write: async () => undefined },
      rewrite: vi.fn(),
    },
    carryOver: {
      mark: {
        read: async () => record,
        readOn: async () => record,
        write: async () => undefined,
      },
      retirement: { carried: false },
      components: "components",
      info: vi.fn(),
    },
  };
}

afterEach(() => {
  holdSetsCarryOverForTestHarness(false);
  vi.clearAllMocks();
});

describe("setsPass", () => {
  it("carries the sets over on every pass by default, with nothing asked to allow it", async () => {
    const outcome = await setsPass(deps(null));
    expect(carryOverSets).toHaveBeenCalledTimes(1);
    expect(outcome).toStrictEqual({ kind: "carried", pages: 2, sets: 1 });
  });

  it("keeps the default set's upkeep until the carry-over has started, then stops it", async () => {
    await setsPass(deps(null));
    expect(ensureDefaultLayout).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    await setsPass(deps(SETS_RETIRING));
    expect(ensureDefaultLayout).not.toHaveBeenCalled();
    expect(carryOverSets).toHaveBeenCalledTimes(1);
  });

  it("carries nothing over while the integration harness holds it", async () => {
    holdSetsCarryOverForTestHarness(true);
    expect(await setsPass(deps(null))).toBeNull();
    expect(carryOverSets).not.toHaveBeenCalled();
  });

  it("says in the log when the carry-over stopped part way", async () => {
    vi.mocked(carryOverSets).mockResolvedValueOnce({
      kind: "unfinished",
      pages: 1,
      waiting: 2,
    });
    const warn = vi.fn();
    await setsPass(deps(SETS_RETIRING, warn));
    expect(warn).toHaveBeenCalledWith(CARRY_OVER_UNFINISHED, {
      carried: 1,
      waiting: 2,
    });
  });

  it("says in the log when the carry-over failed, and lets the failure through", async () => {
    vi.mocked(carryOverSets).mockRejectedValueOnce(new Error("no database"));
    const warn = vi.fn();
    await expect(setsPass(deps(SETS_RETIRING, warn))).rejects.toThrow(
      "no database"
    );
    expect(warn).toHaveBeenCalledWith(CARRY_OVER_UNFINISHED, {
      error: "no database",
    });
  });
});
