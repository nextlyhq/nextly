/**
 * The field-group CREATE generator reads its localized names off the fields a row holds, so a
 * translated field inside a group with no name is companion-owned like a top-level one.
 *
 * Classified at the top level alone, the child stayed on the comp_ table as a NOT NULL column
 * with no default, while writes routed its value exclusively to the companion — the table
 * rejected every component insert.
 *
 * @module domains/field-groups/services/__tests__/generate-migration-sql-unnamed-group.test
 */
import { describe, expect, it } from "vitest";

import { FieldGroupSchemaService } from "../field-group-schema-service";

describe("the field-group CREATE over a group with no name (sqlite)", () => {
  it("keeps a required translated child off the comp_ table", () => {
    const service = new FieldGroupSchemaService("sqlite");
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

    const ddl = service.generateMigrationSQL("comp_parts", fields, {
      localized: true,
    });

    expect(ddl).not.toMatch(/"notice"/);
  });

  it("keeps a shared child on the comp_ table", () => {
    const service = new FieldGroupSchemaService("sqlite");
    const fields = [
      {
        type: "group",
        fields: [{ name: "note", type: "text", localized: false }],
      },
    ] as never;

    const ddl = service.generateMigrationSQL("comp_parts", fields, {
      localized: true,
    });

    expect(ddl).toMatch(/"note"/);
  });
});
