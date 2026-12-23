import { NextlyError } from "@nextlyhq/plugin-sdk";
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
  // A site holding sets, unless a case says it names none.
  namesAnySet: vi.fn(async () => true),
}));
vi.mock("./fresh-start", () => ({
  startWithOwnParts: vi.fn(async () => undefined),
}));

import {
  carryOverSets,
  holdSetsCarryOverForTestHarness,
  namesAnySet,
  SETS_RETIRING,
} from "./carry-over";
import { ensureDefaultLayout, type EnsureDefaultDeps } from "./ensure-default";
import { startWithOwnParts } from "./fresh-start";
import { CARRY_OVER_UNFINISHED, setsPass } from "./sets-pass";

/** Where a pass's deps record why it stopped, watched. */
function problems() {
  return {
    record: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
  };
}

/** A pass's deps, with the carry-over's record answering `record`. */
function deps(
  record: string | null,
  warn = vi.fn(),
  problem = problems()
): EnsureDefaultDeps {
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
      problem,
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

  it("starts a site that names no set with its own header and footer, with no set's upkeep and nothing carried", async () => {
    vi.mocked(namesAnySet).mockResolvedValueOnce(false);
    const run = deps(null);
    expect(await setsPass(run)).toStrictEqual({ kind: "fresh" });
    expect(startWithOwnParts).toHaveBeenCalledTimes(1);
    expect(ensureDefaultLayout).not.toHaveBeenCalled();
    expect(carryOverSets).not.toHaveBeenCalled();
  });

  it("asks whether anything names a set only while the carry-over never started", async () => {
    await setsPass(deps(SETS_RETIRING));
    expect(namesAnySet).not.toHaveBeenCalled();
    expect(startWithOwnParts).not.toHaveBeenCalled();
  });

  it("keeps the set seed for the integration harness's sites before the upgrade", async () => {
    holdSetsCarryOverForTestHarness(true);
    await setsPass(deps(null));
    // Not even asked: the harness's sites are sites before the upgrade.
    expect(namesAnySet).not.toHaveBeenCalled();
    expect(startWithOwnParts).not.toHaveBeenCalled();
    expect(ensureDefaultLayout).toHaveBeenCalledTimes(1);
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

  it("records why a pass stopped part way, for the admin's notice", async () => {
    vi.mocked(carryOverSets).mockResolvedValueOnce({
      kind: "unfinished",
      pages: 1,
      waiting: 2,
    });
    const problem = problems();
    await setsPass(deps(SETS_RETIRING, vi.fn(), problem));
    expect(problem.record).toHaveBeenCalledWith("changed-meanwhile");
    expect(problem.clear).not.toHaveBeenCalled();
  });

  it("records a database behind the release by its code, never the failure's own text", async () => {
    // Wrapped, as a write's own failure reaches the pass: the code is found
    // in the cause.
    vi.mocked(carryOverSets).mockRejectedValueOnce(
      new Error("the page could not be read", {
        cause: NextlyError.notMigrated({
          reason: "column",
          kind: "collection",
          slug: "pages",
          table: "dc_pages",
          field: "header",
        }),
      })
    );
    const problem = problems();
    await expect(
      setsPass(deps(SETS_RETIRING, vi.fn(), problem))
    ).rejects.toThrow();
    expect(problem.record).toHaveBeenCalledWith("database-behind");
  });

  it("records any other failure as a failure, and still lets it through", async () => {
    vi.mocked(carryOverSets).mockRejectedValueOnce(
      new Error('relation "dc_pages" does not exist')
    );
    const problem = problems();
    await expect(
      setsPass(deps(SETS_RETIRING, vi.fn(), problem))
    ).rejects.toThrow('relation "dc_pages" does not exist');
    expect(problem.record).toHaveBeenCalledWith("failed");
  });

  it("lets the carry-over's own failure through when the reason cannot be recorded either", async () => {
    vi.mocked(carryOverSets).mockRejectedValueOnce(new Error("no database"));
    const problem = problems();
    problem.record.mockRejectedValueOnce(new Error("options table locked"));
    const warn = vi.fn();
    await expect(setsPass(deps(SETS_RETIRING, warn, problem))).rejects.toThrow(
      "no database"
    );
    expect(warn).toHaveBeenCalledWith(CARRY_OVER_UNFINISHED, {
      error: "no database",
    });
  });

  it("forgets the reason once the carry-over finishes", async () => {
    const problem = problems();
    await setsPass(deps(SETS_RETIRING, vi.fn(), problem));
    expect(problem.clear).toHaveBeenCalledTimes(1);
    expect(problem.record).not.toHaveBeenCalled();
  });

  it("records a write refused because something changed under it as changed meanwhile", async () => {
    for (const code of ["STALE_VERSION", "CONFLICT"] as const) {
      vi.mocked(carryOverSets).mockRejectedValueOnce(
        new NextlyError({
          code,
          publicMessage: "Someone else saved this.",
          logContext: { reason: "test" },
        })
      );
      const problem = problems();
      await expect(
        setsPass(deps(SETS_RETIRING, vi.fn(), problem))
      ).rejects.toThrow();
      expect(problem.record).toHaveBeenCalledWith("changed-meanwhile");
    }
  });

  it("records a failure of the upkeep before the carry-over, which keeps it from running", async () => {
    vi.mocked(ensureDefaultLayout).mockRejectedValueOnce(
      NextlyError.notMigrated({
        reason: "column",
        kind: "collection",
        slug: "layouts",
        table: "dc_layouts",
        field: "areas",
      })
    );
    const problem = problems();
    await expect(setsPass(deps(null, vi.fn(), problem))).rejects.toThrow();
    expect(carryOverSets).not.toHaveBeenCalled();
    expect(problem.record).toHaveBeenCalledWith("database-behind");
  });

  it("still finishes, and says so, when the reason cannot be forgotten", async () => {
    const problem = problems();
    problem.clear.mockRejectedValueOnce(new Error("options table locked"));
    const run = deps(SETS_RETIRING, vi.fn(), problem);
    expect(await setsPass(run)).toStrictEqual({
      kind: "carried",
      pages: 2,
      sets: 1,
    });
    expect(run.carryOver?.info).toHaveBeenCalledTimes(1);
  });
});
