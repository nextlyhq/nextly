/**
 * A duplicate of an entry holding values its collection keeps unique: the
 * copy never collides with its source. An optional unique value is cleared;
 * a required unique text gets the first free copy of its value ("X (Copy)",
 * then "X (Copy 2)"), as a generated slug is de-duplicated; the source keeps
 * every value it had. And a create's hooks are told the entry a duplicate
 * copies, from the core's own read of it, never from what a caller sends.
 *
 * Each runs in both storage layouts, on a site with three languages:
 * translatable values on the main table, and kept per language in the
 * collection's `_locales` companion, as every installation now keeps them,
 * where a unique value is unique within each language. A duplicate writes
 * the default language, so its free value is judged there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineCollection, number, text } from "../../../config";
import type { HookContext } from "../../../hooks/types";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

const PRODUCTS = "dup_products";
const ACCOUNTS = "dup_accounts";
const NOTES = "dup_notes";
const POSTS = "dup_posts";
const RANKED = "dup_ranked";

type Row = Record<string, unknown>;

/** The two places a translatable value can be stored. */
const LAYOUTS = [
  { name: "translatable values on the main table", perLanguage: false },
  { name: "translatable values kept per language", perLanguage: true },
] as const;

/** What each create's hooks were told it copies, by phase, in order. */
const told: { phase: string; copiedFrom: HookContext["copiedFrom"] }[] = [];

/** A hook that records what a create says it copies, and changes nothing. */
const recording =
  (phase: string) =>
  (context: HookContext): unknown => {
    if (context.operation === "create") {
      told.push({ phase, copiedFrom: context.copiedFrom });
    }
    return context.data;
  };

describeEachDialect(
  "a duplicate of an entry holding unique values",
  dialect => {
    describe.each(LAYOUTS)("with $name", layout => {
      let t: TestNextly;

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage: layout.perLanguage,
          // Three languages: the default, and two a value may be held in alone.
          localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
          collections: [
            defineCollection({
              slug: PRODUCTS,
              fields: [
                text({ name: "title" }),
                text({ name: "code", unique: true }),
                number({ name: "position", unique: true }),
                text({ name: "colour" }),
              ],
            }),
            defineCollection({
              slug: ACCOUNTS,
              fields: [
                text({ name: "title" }),
                text({ name: "handle", unique: true, required: true }),
              ],
            }),
            defineCollection({
              slug: NOTES,
              fields: [text({ name: "title" })],
              hooks: {
                // `beforeValidate` runs as `beforeCreate` on a create.
                beforeValidate: [recording("beforeCreate")],
                beforeChange: [recording("beforeChange")],
              },
            }),
            // Draft/Published, with a required unique number a copy can't be
            // given a free value of.
            defineCollection({
              slug: RANKED,
              status: true,
              fields: [
                text({ name: "title" }),
                number({ name: "rank", unique: true, required: true }),
              ],
            }),
            // Its own slug, translatable, where the injected one is shared.
            defineCollection({
              slug: POSTS,
              fields: [
                text({ name: "title" }),
                text({ name: "slug", unique: true }),
              ],
            }),
          ],
        });
      });

      afterAll(async () => {
        await t?.destroy();
      });

      async function made(collection: string, data: Row): Promise<string> {
        const created = await t.nextly.create({
          collection,
          data,
          overrideAccess: true,
        });
        return String((created as { item: Row }).item.id);
      }

      async function stored(collection: string, id: string): Promise<Row> {
        return (await t.nextly.findByID({
          collection,
          id,
          overrideAccess: true,
          depth: 0,
        })) as Row;
      }

      async function duplicated(
        collection: string,
        id: string,
        overrides?: Row
      ): Promise<Row> {
        const copy = (await t.nextly.duplicate({
          collection,
          id,
          ...(overrides === undefined ? {} : { overrides }),
        })) as { item: Row };
        return copy.item;
      }

      it("clears an optional unique value in the copy and copies the rest", async () => {
        const id = await made(PRODUCTS, {
          title: "Drill",
          code: "D-1",
          position: 1,
          colour: "red",
        });

        const copy = await duplicated(PRODUCTS, id);

        expect(copy).toMatchObject({ title: "Drill (Copy)", colour: "red" });
        expect(copy.code ?? null).toBeNull();
        expect(copy.position ?? null).toBeNull();
        expect(await stored(PRODUCTS, id)).toMatchObject({
          code: "D-1",
          position: 1,
        });
      });

      it("copies the same entry twice, each copy free of its unique values", async () => {
        const id = await made(PRODUCTS, { title: "Saw", code: "S-1" });

        await duplicated(PRODUCTS, id);
        const second = await duplicated(PRODUCTS, id);

        expect(second.code ?? null).toBeNull();
      });

      it("gives a required unique text the first free copy of its value, twice over", async () => {
        const id = await made(ACCOUNTS, { title: "Ann", handle: "ann" });

        const first = await duplicated(ACCOUNTS, id);
        const second = await duplicated(ACCOUNTS, id);

        expect(first).toMatchObject({
          title: "Ann (Copy)",
          handle: "ann (Copy)",
        });
        expect(second.handle).toBe("ann (Copy 2)");
        expect((await stored(ACCOUNTS, id)).handle).toBe("ann");
      });

      it("judges the copy's value in the language it writes, where another language holds it", async () => {
        const id = await made(ACCOUNTS, { title: "Bea", handle: "bea" });
        // Another entry holds the first copy's value, in French only where
        // values are kept per language; on the main table, for every language.
        const other = await made(ACCOUNTS, { title: "Zed", handle: "zed" });
        await t.nextly.update({
          collection: ACCOUNTS,
          id: other,
          locale: "fr",
          data: { handle: "bea (Copy)", _overwrite: true },
          overrideAccess: true,
        });

        const copy = await duplicated(ACCOUNTS, id);

        expect(copy.handle).toBe(
          layout.perLanguage ? "bea (Copy)" : "bea (Copy 2)"
        );
      });

      it("derives a free slug for each copy, the slug its own and translatable", async () => {
        const id = await made(POSTS, { title: "Launch", slug: "launch" });

        const first = await duplicated(POSTS, id);
        const second = await duplicated(POSTS, id);

        expect(first.slug).toBe("launch-copy");
        expect(second.slug).toBe("launch-copy-2");
      });

      it("leaves a draft copy's required unique number empty for its editor to fill, and refuses a published copy by the field's name", async () => {
        const id = await made(RANKED, {
          title: "First",
          rank: 1,
          status: "published",
        });

        const draft = await duplicated(RANKED, id, { status: "draft" });
        expect(draft).toMatchObject({ status: "draft" });
        expect(draft.rank ?? null).toBeNull();

        // Without an override the copy keeps its source's state, published.
        const refused = await t.nextly
          .duplicate({ collection: RANKED, id })
          .then(
            () => null,
            (error: unknown) => error as { publicData?: unknown }
          );
        expect(JSON.stringify(refused?.publicData)).toContain('"rank"');
      });

      it("lets an override give the copy its own unique value", async () => {
        const id = await made(PRODUCTS, { title: "Plane", code: "P-1" });

        const copy = await duplicated(PRODUCTS, id, { code: "P-2" });

        expect(copy.code).toBe("P-2");
      });

      it("tells a duplicate's create hooks the entry it copies", async () => {
        const id = await made(NOTES, { title: "Minutes" });
        told.length = 0;

        await duplicated(NOTES, id);

        expect(told).toEqual([
          { phase: "beforeCreate", copiedFrom: { collection: NOTES, id } },
          { phase: "beforeChange", copiedFrom: { collection: NOTES, id } },
        ]);
      });

      it("never takes a copiedFrom a caller sends, in a create's arguments or hook context or a duplicate's", async () => {
        const id = await made(NOTES, { title: "Agenda" });
        const forged = { collection: NOTES, id: "not-the-source" };
        told.length = 0;

        // A value named in a write's data is a field the collection doesn't
        // have, refused by the store; the arguments and the hook context are
        // what a caller could otherwise hand a hook.
        await t.nextly.create({
          collection: NOTES,
          data: { title: "Forged" },
          context: { copiedFrom: forged },
          copiedFrom: forged,
          overrideAccess: true,
        } as never);
        expect(told.map(each => each.copiedFrom)).toEqual([
          undefined,
          undefined,
        ]);

        told.length = 0;
        await t.nextly.duplicate({
          collection: NOTES,
          id,
          context: { copiedFrom: forged },
          copiedFrom: forged,
        } as never);
        expect(told.map(each => each.copiedFrom)).toEqual([
          { collection: NOTES, id },
          { collection: NOTES, id },
        ]);
      });
    });
  }
);
