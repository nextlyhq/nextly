/**
 * Which translations table the description says an entity keeps its
 * translated values in.
 */
import { describe, expect, it } from "vitest";

import type { FieldConfig } from "../../../../collections/fields/types";
import { describeStoredContent } from "../describe-stored-content";

const f = (field: Record<string, unknown>): FieldConfig =>
  field as unknown as FieldConfig;

function servicesWith(fields: FieldConfig[]) {
  return {
    collections: {
      getAllCollections: () =>
        Promise.resolve([
          { slug: "posts", tableName: "dc_posts", fields, localized: true },
        ]),
    },
    singles: { getAllSingles: () => Promise.resolve([]) },
    fieldGroups: { getAllComponents: () => Promise.resolve([]) },
    tableExists: () => Promise.resolve(true),
  };
}

describe("describeStoredContent", () => {
  // A group with no name only lays its fields out; one translated inside it
  // is kept in the translations table like any other.
  it("names the translations table when the only translated field is inside a nameless group", async () => {
    const site = await describeStoredContent(
      servicesWith([
        f({
          type: "group",
          fields: [f({ type: "richText", name: "body", localized: true })],
        }),
      ])
    );
    expect(site.collections[0]?.translationsTable).toBe("dc_posts_locales");
  });

  it("names none for an entity with nothing translated", async () => {
    const site = await describeStoredContent(
      servicesWith([f({ type: "number", name: "count" })])
    );
    expect(site.collections[0]?.translationsTable).toBeUndefined();
  });
});
