/**
 * A row id no text keeps (a control character or half of a character pair), saved before such
 * ids were refused: the system's own, so a duplicate of its entry gives the copy's row a fresh
 * id, and a restore from the trash puts it back as it was, neither refused as a writer's own.
 */
import { afterAll, beforeAll, expect, it } from "vitest";

import { defineCollection, repeater, text } from "../../../config";
import { container } from "../../../di/container";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { isMalformedRowId } from "../../../shared/lib/row-pairing";

const SLUG = "odd_rows";
const ODD = "bell\u0007";

type Row = { id?: unknown; caption?: unknown };

describeEachDialect(
  "a row id no text keeps, saved before such ids were refused",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: SLUG,
            fields: [
              text({ name: "title" }),
              repeater({ name: "lines", fields: [text({ name: "caption" })] }),
            ],
          }),
        ],
      });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** An entry whose one row is stored under {@link ODD}, as an earlier release could store it. */
    async function entryWithOddRow(): Promise<string> {
      const made = await t.nextly.create({
        collection: SLUG,
        data: { title: "one", lines: [{ caption: "kept" }] },
      });
      const id = String(made.item.id);
      const registry = container.get<{
        getCollectionBySlug(
          slug: string
        ): Promise<{ tableName: string } | null>;
      }>("collectionRegistryService");
      const table = (await registry.getCollectionBySlug(SLUG))?.tableName;
      if (table === undefined) throw new Error(`no table for ${SLUG}`);
      await t.adapter.update(
        table,
        { lines: JSON.stringify([{ id: ODD, caption: "kept" }]) },
        { and: [{ column: "id", op: "=", value: id }] }
      );
      const read = (await t.nextly.findByID({ collection: SLUG, id })) as {
        lines: Row[];
      };
      // The fixture holds: the stored row carries the id no text keeps.
      expect(read.lines.map(row => row.id)).toEqual([ODD]);
      return id;
    }

    it("duplicates its entry, the copy's row given a fresh id", async () => {
      const id = await entryWithOddRow();
      const copy = (await t.nextly.duplicate({ collection: SLUG, id }))
        .item as {
        lines: Row[];
      };
      expect(copy.lines).toHaveLength(1);
      expect(copy.lines[0]?.caption).toBe("kept");
      expect(typeof copy.lines[0]?.id).toBe("string");
      expect(isMalformedRowId(copy.lines[0]?.id as string)).toBe(false);
    });

    it("restores its entry from the trash as it was", async () => {
      const id = await entryWithOddRow();
      await t.nextly.delete({ collection: SLUG, id });
      const restored = (await t.nextly.trash.restore({ id })).item;
      expect(restored).toMatchObject({ restored: true });
      const read = (await t.nextly.findByID({ collection: SLUG, id })) as {
        lines: Row[];
      };
      expect(read.lines).toEqual([{ id: ODD, caption: "kept" }]);
    });

    it("saves its entry again with the row sent back as it was read", async () => {
      const id = await entryWithOddRow();
      const updated = (
        await t.nextly.update({
          collection: SLUG,
          id,
          data: {
            title: "two",
            lines: [{ id: ODD, caption: "edited" }],
            _overwrite: true,
          },
        })
      ).item as { lines: Row[] };
      expect(updated.lines).toEqual([{ id: ODD, caption: "edited" }]);
    });
  }
);
