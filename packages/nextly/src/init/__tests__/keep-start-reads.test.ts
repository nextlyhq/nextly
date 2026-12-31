/**
 * Keeping a production start's reads is never the start's precondition: a
 * registry the start could not read keeps no listing and the others are still
 * kept, and translated entities that cannot be listed leave readiness to be
 * resolved on use. In each case `keepStartReads` resolves, so the start goes
 * on as it did before anything was kept.
 *
 * The start's reads are faked here (`di/start-reads`): a read that fails is
 * the case, and no database makes a registry that exists fail its `SELECT *`
 * on demand.
 */
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A registry table as the schema registry holds one: its columns are what a kept row is shaped by. */
const registryTable = (name: string) =>
  sqliteTable(name, {
    slug: text("slug"),
    createdAt: integer("created_at", { mode: "timestamp" }),
  });

const reads = new Map<string, () => Promise<Record<string, unknown>[]>>();
const seeded: Array<{ table: string; rows: readonly unknown[] }> = [];
const recorded: string[] = [];
let entities: () => Promise<Array<{ companionTable: string }>>;

vi.mock("../../di/start-reads", () => ({
  startRegistryNow: () => ({
    read: async (table: string) => ({
      exists: reads.has(table),
      columns: undefined,
      rows: reads.get(table) ?? (async () => []),
    }),
  }),
}));
vi.mock("../../di/container", () => ({
  container: {
    has: () => true,
    get: () => ({ getTable: (name: string) => registryTable(name) }),
  },
}));
vi.mock("../../di/service-access", () => ({ getService: () => ({}) }));
vi.mock("../../domains/field-groups/storage/resolve-storage-names", () => ({
  resolveFieldGroupRegistryName: async () => "dynamic_components",
}));
vi.mock(
  "../../domains/dynamic-collections/services/collection-row-cache",
  () => ({
    seedRegistryListing: (
      _database: object,
      table: string,
      rows: readonly unknown[]
    ) => {
      seeded.push({ table, rows });
    },
  })
);
vi.mock("../../domains/i18n/runtime/translated-unique-boot-check", () => ({
  storedLocalizableEntities: () => entities(),
}));
vi.mock("../../domains/i18n/runtime/companion-readiness", () => ({
  recordStartReadiness: (_scope: object, table: string) => {
    recorded.push(table);
  },
}));
vi.mock("../../domains/schema/pipeline/diff/start-catalog-scope", () => ({
  tableExistsAtStart: async () => true,
}));

const { keepStartReads } = await import("../keep-start-reads");

const ADAPTER = {} as Parameters<typeof keepStartReads>[0];

beforeEach(() => {
  reads.clear();
  seeded.length = 0;
  recorded.length = 0;
  entities = async () => [{ companionTable: "dc_posts_locales" }];
});

describe("keeping a production start's reads", () => {
  it("keeps the registries the start read, and goes on past one it could not read", async () => {
    reads.set("dynamic_collections", async () => {
      throw new Error("no such table: dynamic_collections");
    });
    reads.set("dynamic_singles", async () => [
      { slug: "banner", created_at: 1_700_000_000 },
    ]);
    reads.set("dynamic_components", async () => [
      { slug: "hero", created_at: 1_700_000_000 },
    ]);

    await expect(keepStartReads(ADAPTER, 7)).resolves.toBeUndefined();

    // The unread registry keeps nothing; the two read are kept, shaped by
    // their table's columns, and readiness is still recorded from them.
    expect(seeded.map(kept => kept.table)).toEqual([
      "dynamic_singles",
      "dynamic_components",
    ]);
    expect(seeded[0]?.rows).toEqual([
      { slug: "banner", createdAt: new Date(1_700_000_000_000) },
    ]);
    expect(recorded).toEqual(["dc_posts_locales"]);
  });

  it("records no readiness, and goes on, when the translated entities cannot be listed", async () => {
    reads.set("dynamic_collections", async () => []);
    entities = async () => {
      throw new Error("no such table: dynamic_singles");
    };

    await expect(keepStartReads(ADAPTER, 7)).resolves.toBeUndefined();

    // The control: the registry read was still kept.
    expect(seeded.map(kept => kept.table)).toEqual(["dynamic_collections"]);
    expect(recorded).toEqual([]);
  });
});
