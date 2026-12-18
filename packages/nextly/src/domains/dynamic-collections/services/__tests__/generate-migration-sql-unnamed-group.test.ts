/**
 * The collection CREATE generator reads its localized names off the fields a row holds, so a
 * translated field inside a group with no name is companion-owned like a top-level one.
 *
 * Classified at the top level alone, the child stayed on the main table as a NOT NULL column
 * with no default, while every write routed its value to the companion — the table rejected
 * every insert.
 *
 * @module domains/dynamic-collections/services/__tests__/generate-migration-sql-unnamed-group.test
 */
import { describe, expect, it } from "vitest";

import { DynamicCollectionSchemaService } from "../dynamic-collection-schema-service";

describe("generateMigrationSQL over a group with no name (sqlite)", () => {
  it("keeps a required translated child off the main table", () => {
    const service = new DynamicCollectionSchemaService(undefined, "sqlite");
    const fields = [
      {
        type: "group",
        fields: [
          {
            name: "notice",
            type: "text",
            localized: true,
            required: true,
          },
        ],
      },
    ] as never;

    const ddl = service.generateMigrationSQL("dc_posts", fields, {
      localized: true,
    });

    // The companion owns the column; the main table neither names it nor carries a NOT NULL
    // constraint no insert could fill.
    expect(ddl).not.toMatch(/"notice"/);
  });

  it("keeps a shared child on the main table", () => {
    const service = new DynamicCollectionSchemaService(undefined, "sqlite");
    const fields = [
      {
        type: "group",
        fields: [{ name: "note", type: "text", localized: false }],
      },
    ] as never;

    const ddl = service.generateMigrationSQL("dc_posts", fields, {
      localized: true,
    });

    expect(ddl).toMatch(/"note"/);
  });
});
