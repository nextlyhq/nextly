/**
 * Registry reloads are serialized, and a boot arriving mid-reload still gets
 * its own rows read.
 *
 * Both boot paths call this, and in a Next.js dev server several workers reach
 * it at once. Two reloads overlapping would let one register schemas from a
 * read the other has already superseded; handing a mid-reload caller the
 * running promise would serialize them and lose that caller's entities, since
 * the run already going may have read the metadata tables before those rows
 * were committed — which is the defect this module exists to close, arriving
 * through the fix for it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DynamicTableLoadResult } from "../../di/load-dynamic-tables";
import {
  cachedCompanionReadiness,
  recordStartReadiness,
} from "../../domains/i18n/runtime/companion-readiness";

import { reloadDynamicTables } from "../reload-dynamic-tables";

/**
 * The loader's real return shape.
 *
 * Spelled once, because a mock that resolves something the real function never
 * returns is the defect these tests exist to catch, one layer up.
 */
const ok = (registered = 0) => ({ registered, failures: [] });

const containerGet = vi.hoisted(() => vi.fn());
vi.mock("../../di/container", () => ({ container: { get: containerGet } }));

const loadDynamicTables = vi.hoisted(() => vi.fn());
vi.mock("../../di/load-dynamic-tables", () => ({ loadDynamicTables }));

vi.mock("../../domains/schema/services/runtime-schema-generator", () => ({
  generateRuntimeSchema: () => ({ table: {} }),
}));

/** Typed with its argument, so the recorded calls carry one to assert on. */
const registerDynamicEntitySchema = vi.hoisted(() =>
  vi.fn(async (_args: { kind: string; localized: boolean }) => undefined)
);
vi.mock("../../domains/schema/services/register-dynamic-entity", () => ({
  registerDynamicEntitySchema,
}));

const registerComponentSchemas = vi.hoisted(() => vi.fn(async () => 0));
vi.mock(
  "../../domains/field-groups/services/register-field-group-schemas",
  () => ({ registerComponentSchemas })
);

// The field groups' translation tables are made by their own pass, which reads
// the field group registry through the same loader. Stood in for here, so the
// loader's calls are the two entity passes these tests count, and the pass is
// observed by whether it was asked.
const ensureFieldGroupCompanions = vi.hoisted(() =>
  vi.fn(
    async (): Promise<DynamicTableLoadResult> => ({
      registered: 0,
      failures: [],
    })
  )
);
vi.mock("../field-group-companions", () => ({ ensureFieldGroupCompanions }));

// The in-flight and queued runs are pinned to `globalThis`, so one test's
// leftovers would otherwise be answered to the next test's callers.
const reloadGlobals = globalThis as unknown as {
  __nextly_registryReloadInFlight?: Promise<void>;
  __nextly_registryReloadQueued?: Promise<void>;
};

/** A container holding both services, so the reload reaches the loader. */
function ready(): void {
  containerGet.mockImplementation((name: string) =>
    name === "adapter"
      ? { getCapabilities: () => ({ dialect: "postgresql" as const }) }
      : { registerDynamicSchema: vi.fn() }
  );
}

/** Waits until the paused load has actually started, then releases it. */
async function releaseWhenStarted(get: () => (() => void) | undefined) {
  for (let i = 0; i < 200 && !get(); i += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const release = get();
  // 🔴 Refuses rather than returning: `release?.()` on an unset value is a
  // no-op, and the awaits below would then hang until the suite timed out --
  // reporting a fixture that never armed as a product defect.
  if (!release) throw new Error("the paused load never started");
  release();
}

afterEach(() => {
  delete reloadGlobals.__nextly_registryReloadInFlight;
  delete reloadGlobals.__nextly_registryReloadQueued;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  containerGet.mockReset();
  loadDynamicTables.mockReset();
  registerComponentSchemas.mockReset();
  registerComponentSchemas.mockResolvedValue(0);
  ensureFieldGroupCompanions.mockReset();
  ensureFieldGroupCompanions.mockResolvedValue({ registered: 0, failures: [] });
  registerDynamicEntitySchema.mockReset();
  registerDynamicEntitySchema.mockResolvedValue(undefined);
});

describe("reloadDynamicTables", () => {
  it("reads both metadata tables", () => {
    ready();
    loadDynamicTables.mockResolvedValue(ok());
    return reloadDynamicTables("[t]").then(() => {
      expect(loadDynamicTables.mock.calls.map(c => c[1])).toEqual([
        "dynamic_collections",
        "dynamic_singles",
      ]);
    });
  });

  it("makes the field groups' missing translation tables only where the reload may define structure", async () => {
    ready();
    loadDynamicTables.mockResolvedValue(ok());

    await reloadDynamicTables("[t]");
    expect(ensureFieldGroupCompanions).toHaveBeenCalledTimes(1);

    ensureFieldGroupCompanions.mockClear();
    await reloadDynamicTables("[t]", { createMissingCompanions: false });
    expect(ensureFieldGroupCompanions).not.toHaveBeenCalled();
  });

  it("reports a field group translation table it could not make", async () => {
    ready();
    loadDynamicTables.mockResolvedValue(ok());
    ensureFieldGroupCompanions.mockResolvedValue({
      registered: 0,
      failures: [
        { scope: "row", tableName: "comp_hero", error: new Error("disk full") },
      ],
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(reloadDynamicTables("[t]")).resolves.toBe(false);
  });

  it("gives a caller arriving mid-reload a run of its OWN", async () => {
    ready();
    let release: (() => void) | undefined;
    loadDynamicTables.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(ok());
        })
    );
    loadDynamicTables.mockResolvedValue(ok());

    const first = reloadDynamicTables("[a]");
    // Arrives while the first is still reading, which is the boot whose rows
    // that read may have been too early to see.
    const second = reloadDynamicTables("[b]");
    void first;
    expect(second).not.toBe(first);

    await releaseWhenStarted(() => release);
    await Promise.all([first, second]);

    // Two passes over two tables: the first run, then the trailing one.
    expect(loadDynamicTables).toHaveBeenCalledTimes(4);
  });

  it("coalesces every further caller onto the ONE trailing run", async () => {
    ready();
    let release: (() => void) | undefined;
    loadDynamicTables.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(ok());
        })
    );
    loadDynamicTables.mockResolvedValue(ok());

    const first = reloadDynamicTables("[a]");
    const second = reloadDynamicTables("[b]");
    const third = reloadDynamicTables("[c]");
    // They all want the state after the last of them, so one trailing run
    // serves them both -- otherwise a busy dev server queues a run per worker.
    expect(third).toBe(second);

    await releaseWhenStarted(() => release);
    await Promise.all([first, second, third]);
    expect(loadDynamicTables).toHaveBeenCalledTimes(4);
  });

  /*
   * 🔴 `loadDynamicTables` RESOLVES when the registry read fails -- it swallows
   * that for the fresh database it was written for -- so a test that mocks it
   * to REJECT asserts a behaviour the real dependency never produces, and the
   * silence this path has to notice would go unnoticed. The loader now tells
   * its caller, and this drives that channel rather than a rejection.
   */
  it("reports a swallowed read failure instead of claiming success", async () => {
    ready();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    // The real loader's shape: RESOLVE, carrying the failure it swallowed.
    loadDynamicTables.mockResolvedValue({
      registered: 0,
      failures: [
        { scope: "read", error: new Error("relation does not exist") },
      ],
    });

    await reloadDynamicTables("[t]");

    expect(warn.mock.calls.flat().join(" ")).toMatch(/INCOMPLETE/);
    // And it did NOT also claim the reload finished.
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/reloaded:/);
  });

  /*
   * 🔴 A ROW failure must reach the same warning a read failure does. The
   * loader skips a row whose stored `fields` will not parse or whose schema
   * will not generate, and the count merely comes back lower -- which is
   * indistinguishable from a database holding one fewer entity. Reported off
   * the count alone, the boot called the reload complete and opened the gate
   * while that collection stayed unqueryable.
   */
  it("reports a row that could not be registered, naming it", async () => {
    ready();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    loadDynamicTables.mockResolvedValue({
      registered: 2,
      failures: [
        {
          scope: "row",
          tableName: "dc_posts",
          error: new Error("stored `fields` is not an array"),
        },
      ],
    });

    await reloadDynamicTables("[t]");

    const warned = warn.mock.calls.flat().join(" ");
    expect(warned).toMatch(/INCOMPLETE/);
    // Names the entity, so an operator knows WHICH one is unqueryable rather
    // than that something is.
    expect(warned).toMatch(/dc_posts/);
    // And it did not also claim the reload finished, despite 2 registering.
    expect(log.mock.calls.flat().join(" ")).not.toMatch(/reloaded:/);
  });

  it("still reports success when nothing failed", async () => {
    // The control: a rule that warned unconditionally would satisfy the case
    // above while never reporting a healthy reload.
    ready();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "info").mockImplementation(() => undefined);
    loadDynamicTables.mockResolvedValue(ok());

    await reloadDynamicTables("[t]");

    expect(log.mock.calls.flat().join(" ")).toMatch(/reloaded:/);
    expect(warn).not.toHaveBeenCalled();
  });

  /*
   * 🔴 A migration generated from a UI manifest writes `dynamic_components`
   * rows beside the collection and single ones, and a `comp_` table missing
   * from the registry is unaddressable exactly as a collection would be.
   * Through `registerComponentSchemas` rather than a third read, because that
   * path also resolves the storage rename's type column per table and
   * registers the `_locales` companion for a localized group.
   */
  /*
   * 🔴 Registered through the SAME registrar `registerServices` uses, so a
   * localized entity's `<table>_locales` companion is refreshed with its main
   * table. Building a runtime schema here instead registered only the main one,
   * and nothing downstream repaired it: `ensureSingleRuntimeTable` ADOPTS an
   * existing registration when both tables are present rather than rebuilding,
   * so every read and write of a newly migrated localized field addressed a
   * table without those columns until the next restart.
   */
  it("registers each entity through the shared registrar, with its kind", async () => {
    ready();
    loadDynamicTables.mockImplementation(
      async (_adapter: unknown, table: string, register: never) => {
        await (register as unknown as (...a: unknown[]) => Promise<void>)(
          table === "dynamic_collections" ? "dc_posts" : "ds_settings",
          [],
          false,
          true,
          undefined
        );
        return ok(1);
      }
    );

    await reloadDynamicTables("[t]");

    const kinds = registerDynamicEntitySchema.mock.calls.map(c => c[0].kind);
    expect(kinds).toEqual(["collection", "single"]);
    // And the localization flag is carried, which is what decides whether the
    // companion is registered at all.
    expect(registerDynamicEntitySchema.mock.calls[0]?.[0].localized).toBe(true);
  });

  it("registers field groups through the component path", async () => {
    ready();
    loadDynamicTables.mockResolvedValue(ok());
    registerComponentSchemas.mockResolvedValue(2);

    // Every entity and group registered: answered as loaded.
    await expect(reloadDynamicTables("[t]")).resolves.toBe(true);

    expect(registerComponentSchemas).toHaveBeenCalledTimes(1);
  });

  it("keeps the entity reload when field groups cannot be registered", async () => {
    // One unregisterable group must not cost the collections and singles their
    // reload -- and the caller must still not see a throw, because it reloads
    // before the boot gate opens.
    ready();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    loadDynamicTables.mockResolvedValue(ok());
    registerComponentSchemas.mockRejectedValue(new Error("comp registry gone"));

    // Answered rather than thrown: incomplete, so a caller that must not act
    // on a partial reload can tell.
    await expect(reloadDynamicTables("[t]")).resolves.toBe(false);
    expect(warn.mock.calls.flat().join(" ")).toMatch(/field groups/);
  });

  it("does not throw when the registry is not in the container", async () => {
    containerGet.mockImplementation((name: string) =>
      name === "adapter" ? {} : undefined
    );
    // Answered as not loaded, rather than thrown.
    await expect(reloadDynamicTables("[t]")).resolves.toBe(false);
    // And it stopped rather than reading with a registry it could not write to.
    expect(loadDynamicTables).not.toHaveBeenCalled();
  });

  it("recovers after a failed reload rather than wedging", async () => {
    // The control for the two above: swallowing a failure must not leave the
    // in-flight latch set, or every later boot would be handed a dead promise.
    ready();
    loadDynamicTables.mockRejectedValueOnce(new Error("transient"));
    await reloadDynamicTables("[t]");

    loadDynamicTables.mockResolvedValue(ok());
    await reloadDynamicTables("[t]");
    expect(loadDynamicTables.mock.calls.map(c => c[1])).toContain(
      "dynamic_singles"
    );
  });
});

// A production process remembers that a translation table is missing until it learns of a schema
// change. The reload that change causes works the answer out again, and where it cannot, only a
// reload that says it was incomplete is tried again (`route-handler/schema-version`).
describe("reloadDynamicTables in production, once a migration made a translation table", () => {
  const COMPANION = "dc_posts_locales";

  /** Services whose read named by `failing` fails once, as a dropped connection does. */
  function servicesFailingOnce(failing: "catalogue" | "registry") {
    let failed = false;
    const failOnce = (at: typeof failing) => {
      if (failed || at !== failing) return;
      failed = true;
      throw new Error("Connection terminated unexpectedly");
    };
    const adapter = {
      getCapabilities: () => ({ dialect: "postgresql" as const }),
      listTables: async () => {
        failOnce("catalogue");
        return ["dc_posts", COMPANION];
      },
    };
    const services: Record<string, unknown> = {
      adapter,
      collectionRegistryService: {
        getAllCollectionsForRead: async () => {
          failOnce("registry");
          return [
            {
              slug: "posts",
              tableName: "dc_posts",
              localized: true,
              fields: [{ name: "title", type: "text" }],
            },
          ];
        },
      },
      singleRegistryService: { getAllSinglesForRead: async () => [] },
      fieldGroupRegistryService: { getAllComponentsForRead: async () => [] },
    };
    containerGet.mockImplementation(
      (name: string) => services[name] ?? { registerDynamicSchema: vi.fn() }
    );
    return adapter as unknown as Parameters<typeof recordStartReadiness>[0];
  }

  it.each(["catalogue", "registry"] as const)(
    "answers incomplete where the %s read fails, and the next reload finds the table",
    async failing => {
      vi.stubEnv("NODE_ENV", "production");
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      loadDynamicTables.mockResolvedValue(ok());
      const adapter = servicesFailingOnce(failing);
      recordStartReadiness(adapter, COMPANION, false);

      expect(await reloadDynamicTables("[t]")).toBe(false);
      // What was remembered before still answers, for work already under way.
      expect(cachedCompanionReadiness(adapter, COMPANION)).toBeUndefined();

      expect(await reloadDynamicTables("[t]")).toBe(true);
      expect(cachedCompanionReadiness(adapter, COMPANION)).toBe("ready");
    }
  );
});
