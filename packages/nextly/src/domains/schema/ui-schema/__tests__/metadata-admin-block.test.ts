/**
 * A replayed definition's admin block replaces the stored one, and one the
 * definition leaves out leaves the stored block alone. A Content menu group
 * removed in development therefore reaches every copy of the site only by an
 * admin block without the group, which is what the Builder's definition
 * writes.
 */
import { describe, expect, it } from "vitest";

import type { UiSchemaEntity } from "../../../../schemas/_zod/ui-schema";
import {
  buildCollectionMetadataUpsert,
  buildSingleMetadataUpsert,
} from "../metadata-sql";

const entity = (admin?: object) =>
  ({
    slug: "products",
    labels: { singular: "Product", plural: "Products" },
    fields: [],
    ...(admin === undefined ? {} : { admin }),
  }) as unknown as UiSchemaEntity;

describe.each([
  ["collection", buildCollectionMetadataUpsert],
  ["Single", buildSingleMetadataUpsert],
] as const)("a %s's admin block in its metadata upsert", (_, build) => {
  it.each(["postgresql", "mysql", "sqlite"] as const)(
    "replaces the stored block with one that has no group (%s)",
    dialect => {
      const sql = build(entity({ icon: "Box" }), dialect);
      expect(sql).toContain('{"icon":"Box"}');
      expect(sql).not.toContain("group");
      // Written on the update as well as the insert.
      expect(sql.split("admin").length - 1).toBeGreaterThanOrEqual(3);
    }
  );

  it("leaves the stored block alone where the definition has none", () => {
    expect(build(entity(), "postgresql")).not.toContain("admin");
  });
});
