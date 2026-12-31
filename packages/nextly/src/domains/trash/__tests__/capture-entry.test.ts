/**
 * The capture keeps the junction links of every many-to-many the entry's row
 * holds, one declared inside a group with no name as well: that group only
 * lays fields out, so its fields are the entry's own, as the schema and the
 * writes read them (`fieldsStoredOnRow`). A unit test over a transaction that
 * answers the capture's reads, since a collection can be declared with such a
 * group only by a definition stored before declaring one was refused.
 *
 * @module domains/trash/__tests__/capture-entry.test
 */
import { describe, expect, it } from "vitest";

import { captureEntry } from "../capture-entry";

/** A transaction holding one entry, and one junction row from it. */
function fakeTransaction() {
  const statements: string[] = [];
  const tx = {
    select: async (table: string) =>
      table === "dc_posts" ? [{ id: "entry-1" }] : [],
    queryStatement: async (statement: { queryChunks?: unknown[] }) => {
      statements.push(JSON.stringify(statement.queryChunks ?? statement));
      return [{ target_id: "tag-1" }];
    },
    getDrizzle: () => ({
      select: () => ({ from: () => ({ where: async () => [] }) }),
    }),
  };
  return { tx, statements };
}

describe("capturing an entry's own links", () => {
  it("keeps a many-to-many declared inside a group with no name", async () => {
    const { tx } = fakeTransaction();

    const captured = await captureEntry(tx as never, {
      collection: "posts",
      tableName: "dc_posts",
      entryId: "entry-1",
      fields: [
        {
          type: "group",
          fields: [
            {
              name: "tags",
              type: "relationship",
              options: { relationType: "manyToMany", target: "tags" },
            },
          ],
        } as never,
      ],
      fieldGroupTables: [],
      fieldGroups: [],
      tableExists: async () => true,
      dialect: "sqlite",
    });

    expect(captured?.links).toEqual([
      expect.objectContaining({ targetSlug: "tags", targetIds: ["tag-1"] }),
    ]);
  });
});
