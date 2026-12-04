/**
 * A collection's `admin.group` is its Content menu group as shown, so the
 * service keeps it as written when a collection is created or updated: "Online
 * Shop" stays "Online Shop", with only its surrounding spaces dropped.
 *
 * @module domains/dynamic-collections/services/__tests__/content-menu-group-spelling
 */

import { beforeAll, describe, expect, it } from "vitest";

import { DynamicCollectionService } from "../dynamic-collection-service";

beforeAll(() => {
  process.env.DB_DIALECT ??= "sqlite";
  process.env.DATABASE_URL ??= "file::memory:";
});

const logger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {},
};

/**
 * A service over a database that answers every select with no rows: a create
 * finds its slug free, and nothing else is read.
 */
function service(): DynamicCollectionService {
  const emptySelect = {
    select: () => emptySelect,
    from: () => emptySelect,
    where: () => emptySelect,
    limit: async () => [] as unknown[],
  };
  const adapter = {
    getCapabilities: () => ({ dialect: "sqlite" as const }),
    getDrizzle: () => emptySelect,
    dialect: "sqlite" as const,
  } as unknown as ConstructorParameters<typeof DynamicCollectionService>[0];
  return new DynamicCollectionService(adapter, logger);
}

const FIELDS = [{ name: "title", type: "text" }];

describe("the Content menu group a stored collection keeps", () => {
  it("keeps the spelling a create gives it", async () => {
    const created = (await service().generateCollection({
      name: "products",
      fields: FIELDS,
      group: " Online Shop ",
    } as never)) as unknown as { migrationSQL: string };

    expect(created.migrationSQL).toContain('"group":"Online Shop"');
    expect(created.migrationSQL).not.toContain("online shop");
  });

  it("keeps the spelling an update gives it", async () => {
    const updating = service();
    // The stored collection the update starts from, as the registry answers it.
    Reflect.set(updating, "registryService", {
      getCollection: async () => ({
        slug: "products",
        tableName: "dc_products",
        labels: { singular: "Product", plural: "Products" },
        fields: FIELDS,
        admin: { group: "Shop" },
        status: false,
        localized: false,
      }),
    });

    const update = (await updating.generateCollectionUpdate("products", {
      group: "Online Shop ",
    })) as unknown as { metadataUpdates: { admin?: { group?: string } } };

    expect(update.metadataUpdates.admin?.group).toBe("Online Shop");
  });
});
