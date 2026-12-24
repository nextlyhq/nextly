/**
 * A production reload's replacement of every translation table's verdict
 * (`replaceCompanionReadiness`), and the one rule a verdict follows:
 *
 * - a transaction already under way, which reads only a remembered verdict,
 *   keeps reading the ones it began with while the reload works them out
 *   again, never none;
 * - a verdict a probe observed before the replacement records nothing among
 *   the verdicts put in place after it;
 * - a table the listing of the current schema does not name, which a
 *   statement naming it reaches on the search path, is ready, at the boot
 *   warm-up and at the reload.
 *
 * In production, with the probes faked: a probe paused part way is the case,
 * and no database pauses one on demand.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const probes = {
  companionTableExists: vi.fn<(table: string) => Promise<boolean>>(),
  mainTableHasColumns: vi.fn<(table: string) => Promise<boolean>>(),
};

vi.mock("../../../../init/production-start", () => ({
  isProductionStart: () => true,
}));
vi.mock("../companion-probes", () => ({
  companionTableExists: (_adapter: object, table: string) =>
    probes.companionTableExists(table),
  mainTableHasColumns: (_adapter: object, table: string) =>
    probes.mainTableHasColumns(table),
  companionHasColumn: async () => false,
}));

const {
  cachedCompanionReadiness,
  replaceCompanionReadiness,
  resolveCompanionReadiness,
  resolveCompanionsReady,
} = await import("../companion-readiness");

type Adapter = Parameters<typeof replaceCompanionReadiness>[0];

const COMPANION = "dc_posts_locales";
const ARGS = {
  companionTableName: COMPANION,
  mainTableName: "dc_posts",
  localizedColumns: ["title"],
};

/** A database of its own, whose listing of the current schema's tables the case sets. */
function database() {
  const listTables = vi.fn<() => Promise<string[]>>();
  return {
    listTables,
    adapter: { dialect: "postgresql", listTables } as unknown as Adapter,
  };
}

/** A promise the case settles when it chooses. */
function paused<T>() {
  let settle!: (value: T) => void;
  const promise = new Promise<T>(resolve => {
    settle = resolve;
  });
  return { promise, settle };
}

beforeEach(() => {
  probes.companionTableExists.mockReset();
  probes.mainTableHasColumns.mockReset();
});

describe("a production reload's translation-table verdicts", () => {
  it("leave a transaction under way reading the verdicts it began with while the reload works them out again", async () => {
    const { adapter, listTables } = database();
    listTables.mockResolvedValueOnce([COMPANION]);
    await resolveCompanionsReady(adapter, [COMPANION]);
    // The control: remembered before the reload.
    expect(cachedCompanionReadiness(adapter, COMPANION)).toBe("ready");

    const listing = paused<string[]>();
    listTables.mockReturnValueOnce(listing.promise);
    const reload = replaceCompanionReadiness(adapter, [COMPANION]);
    // While the reload still reads the catalogue: what a write inside a
    // transaction already under way reads, the only form it may read there.
    expect(cachedCompanionReadiness(adapter, COMPANION)).toBe("ready");

    listing.settle([COMPANION]);
    await reload;
    expect(cachedCompanionReadiness(adapter, COMPANION)).toBe("ready");
  });

  it("record nothing a probe observed before the reload replaced them", async () => {
    const { adapter, listTables } = database();
    probes.companionTableExists.mockResolvedValue(false);
    // A request telling pre-migration from broken, paused in its read of
    // the main table's columns.
    const columns = paused<boolean>();
    probes.mainTableHasColumns.mockReturnValueOnce(columns.promise);
    const before = resolveCompanionReadiness(adapter, ARGS);
    await vi.waitFor(() =>
      expect(probes.mainTableHasColumns).toHaveBeenCalledTimes(1)
    );

    // The reload, with the per-language table still missing.
    listTables.mockResolvedValueOnce([]);
    await replaceCompanionReadiness(adapter, [COMPANION]);

    // The request resumes with what it saw before the change: the main table
    // still carried the translated columns. That is its own answer.
    columns.settle(true);
    expect(await before).toBe("pre-migration");

    // Since the change, the main table no longer carries them. A request
    // after the reload reads them again, rather than the verdict from before.
    probes.mainTableHasColumns.mockResolvedValueOnce(false);
    expect(await resolveCompanionReadiness(adapter, ARGS)).toBe("broken");
  });

  it("take a table the current schema's listing does not name, which a statement reaches, as ready", async () => {
    // Kept in another schema on the search path: the listing does not name
    // it, and a statement naming it reaches it.
    probes.companionTableExists.mockResolvedValue(true);

    const atBoot = database();
    atBoot.listTables.mockResolvedValue([]);
    await resolveCompanionsReady(atBoot.adapter, [COMPANION]);
    expect(cachedCompanionReadiness(atBoot.adapter, COMPANION)).toBe("ready");

    const atReload = database();
    atReload.listTables.mockResolvedValue([]);
    await replaceCompanionReadiness(atReload.adapter, [COMPANION]);
    expect(cachedCompanionReadiness(atReload.adapter, COMPANION)).toBe("ready");
  });
});
