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
 *   warm-up and at the reload;
 * - a table remembered missing is looked for again while it is missing, by one
 *   listing for every missing one, at most once per read of the stored schema
 *   version, and by none once nothing is missing.
 *
 * In production, with the probes faked: a probe paused part way is the case,
 * and no database pauses one on demand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  // A companion found there carries the columns its translated fields are kept in.
  companionTableColumnNames: async () => ["_parent", "_locale", "title"],
}));

/** What a statement reaches, as the catalogue's listing answers: a case sets it. */
const catalogue = {
  listed: vi.fn<() => Promise<string[]>>(),
};
vi.mock("../../../schema/pipeline/diff/start-catalog", () => ({
  readStartCatalog: () => ({
    relations: catalogue.listed().then(names =>
      names.map(name => ({
        name,
        baseTable: true,
        listed: true,
        reachable: true,
      }))
    ),
    caseRules: Promise.resolve({ tables: "preserve", columns: "fold-unicode" }),
  }),
}));

const {
  cachedCompanionReadiness,
  isCompanionReady,
  recordStartReadiness,
  replaceCompanionReadiness,
  resolveCompanionReadiness,
  resolveCompanionsReady,
  resolveCompanionWriteReadiness,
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
    adapter: {
      dialect: "postgresql",
      listTables,
      getDrizzle: () => ({}),
    } as unknown as Adapter,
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
  catalogue.listed.mockReset();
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

describe("a translation table remembered missing in production", () => {
  const OTHER = "dc_pages_locales";
  /** How often the tables may be listed, as the stored schema version is read. */
  const INTERVAL_MS = 2_000;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A server whose start found both tables missing. */
  function startedWithout() {
    const { adapter } = database();
    recordStartReadiness(adapter, COMPANION, false);
    recordStartReadiness(adapter, OTHER, false);
    return adapter;
  }

  it("is found by one listing for every missing one, however many reads ask, and none is made after", async () => {
    const adapter = startedWithout();
    const readBoth = () =>
      Promise.all(
        Array.from({ length: 10 }, (_, at) =>
          isCompanionReady(adapter, at % 2 === 0 ? COMPANION : OTHER)
        )
      );

    // Within the interval of the start's own listing: answered from memory.
    vi.advanceTimersByTime(INTERVAL_MS - 1);
    expect(new Set(await readBoth())).toEqual(new Set([false]));
    expect(catalogue.listed).not.toHaveBeenCalled();

    // Due, with one of the two made: one listing answers for both.
    vi.advanceTimersByTime(1);
    catalogue.listed.mockResolvedValue([COMPANION]);
    await readBoth();
    await readBoth();
    expect(catalogue.listed).toHaveBeenCalledTimes(1);
    expect(await isCompanionReady(adapter, COMPANION)).toBe(true);
    expect(await isCompanionReady(adapter, OTHER)).toBe(false);

    // Due again, with the other made: nothing is missing, so nothing is listed any more.
    vi.advanceTimersByTime(INTERVAL_MS);
    catalogue.listed.mockResolvedValue([COMPANION, OTHER]);
    expect(await isCompanionReady(adapter, OTHER)).toBe(true);
    vi.advanceTimersByTime(INTERVAL_MS * 10);
    expect(new Set(await readBoth())).toEqual(new Set([true]));
    expect(catalogue.listed).toHaveBeenCalledTimes(2);
    // And no read asked for either by name.
    expect(probes.companionTableExists).not.toHaveBeenCalled();
  });

  // The table made from the main table's values between two listings: a write that went by what is
  // remembered would go to the main table, which is no longer read.
  it("is asked for by a write between two listings, which finds the one made since", async () => {
    const adapter = startedWithout();
    vi.advanceTimersByTime(INTERVAL_MS);
    catalogue.listed.mockResolvedValue([]);
    probes.mainTableHasColumns.mockResolvedValue(true);
    expect(await resolveCompanionReadiness(adapter, ARGS)).toBe(
      "pre-migration"
    );

    // Made right after that listing, and saved to well before the next is due.
    probes.companionTableExists.mockImplementation(table =>
      Promise.resolve(table === COMPANION)
    );
    vi.advanceTimersByTime(1);
    expect(await resolveCompanionReadiness(adapter, ARGS)).toBe(
      "pre-migration"
    );
    expect(await resolveCompanionWriteReadiness(adapter, ARGS)).toBe("ready");

    // The write's answer is every read's from there, with nothing listed again.
    expect(await isCompanionReady(adapter, COMPANION)).toBe(true);
    expect(catalogue.listed).toHaveBeenCalledTimes(1);
    // A read asked for none by name: the write asked for its own, once.
    expect(probes.companionTableExists.mock.calls).toEqual([[COMPANION]]);
  });

  it("stays as remembered where the listing fails, and is listed again after the interval", async () => {
    const adapter = startedWithout();
    vi.advanceTimersByTime(INTERVAL_MS);
    catalogue.listed.mockRejectedValueOnce(new Error("Connection terminated"));
    expect(await isCompanionReady(adapter, COMPANION)).toBe(false);
    expect(await isCompanionReady(adapter, COMPANION)).toBe(false);
    expect(catalogue.listed).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(INTERVAL_MS);
    catalogue.listed.mockResolvedValue([COMPANION]);
    expect(await isCompanionReady(adapter, COMPANION)).toBe(true);
  });

  it("is not listed for by a read inside a transaction, which could wait for its own connection", async () => {
    const adapter = startedWithout();
    vi.advanceTimersByTime(INTERVAL_MS);
    const inTransaction: Adapter = Object.assign(adapter, {
      transactionOpenInFlow: () => true,
    });

    expect(await isCompanionReady(inTransaction, COMPANION)).toBe(false);
    expect(catalogue.listed).not.toHaveBeenCalled();
  });

  it("keeps a reload's answer over a listing that began before it", async () => {
    const adapter = startedWithout();
    vi.advanceTimersByTime(INTERVAL_MS);
    const listing = paused<string[]>();
    catalogue.listed.mockReturnValueOnce(listing.promise);
    const asked = isCompanionReady(adapter, COMPANION);
    await vi.waitFor(() => expect(catalogue.listed).toHaveBeenCalledTimes(1));

    // The reload finds the table gone, after the listing had named it.
    probes.companionTableExists.mockResolvedValue(false);
    (
      adapter as unknown as { listTables: ReturnType<typeof vi.fn> }
    ).listTables.mockResolvedValueOnce([]);
    await replaceCompanionReadiness(adapter, [COMPANION]);
    listing.settle([COMPANION]);

    expect(await asked).toBe(false);
    expect(cachedCompanionReadiness(adapter, COMPANION)).toBeUndefined();
  });
});
