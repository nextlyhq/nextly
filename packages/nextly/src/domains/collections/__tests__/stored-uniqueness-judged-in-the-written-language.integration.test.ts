/**
 * A stored uniqueness hook (the built-in `unique-validation`, set in the
 * admin) judges a value kept per language in the language the save writes,
 * and a shared value in every language:
 *
 * - a French save whose value only an English entry holds is saved;
 * - a French save whose value a French entry holds is refused, naming the
 *   field;
 * - a shared value another entry holds is refused, whatever the language;
 * - an update keeping its own value is saved.
 *
 * Both storage layouts, on a site with three languages.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { defineCollection, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

const SLUG = "uwl_members";

type Row = Record<string, unknown>;

const LAYOUTS = [
  { name: "translatable values on the main table", perLanguage: false },
  { name: "translatable values kept per language", perLanguage: true },
] as const;

/** The stored hooks a collection is given in the admin: one per field. */
const UNIQUE_HOOKS = ["handle", "code"].map(field => ({
  hookId: "unique-validation",
  hookType: "beforeChange",
  enabled: true,
  config: { field, errorMessage: `That ${field} is taken.` },
}));

describeEachDialect(
  "a stored uniqueness hook, in the language a save writes",
  dialect => {
    describe.each(LAYOUTS)("with $name", layout => {
      let t: TestNextly;

      beforeAll(async () => {
        t = await createTestNextly({
          dialect,
          perLanguageStorage: layout.perLanguage,
          localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
          collections: [
            defineCollection({
              slug: SLUG,
              localized: true,
              fields: [
                text({ name: "title" }),
                // Kept per language.
                text({ name: "handle" }),
                // Shared by every language.
                text({ name: "code", localized: false }),
              ],
            }),
          ],
        });
        await t.adapter.update(
          "dynamic_collections",
          { hooks: UNIQUE_HOOKS },
          { and: [{ column: "slug", op: "=", value: SLUG }] }
        );
      });

      afterAll(async () => {
        await t?.destroy();
      });

      async function made(data: Row, locale?: string): Promise<string> {
        const created = await t.nextly.create({
          collection: SLUG,
          data,
          overrideAccess: true,
          ...(locale === undefined ? {} : { locale }),
        });
        return String((created as { item: Row }).item.id);
      }

      /** The fields a refusal names, or null where the save went through. */
      async function refusedFields(
        save: () => Promise<unknown>
      ): Promise<string[] | null> {
        try {
          await save();
          return null;
        } catch (error) {
          const errors = (
            error as { publicData?: { errors?: { path?: string }[] } }
          ).publicData?.errors;
          return (errors ?? []).map(each => String(each.path));
        }
      }

      it("saves a French value only an English entry holds", async () => {
        await made({ title: "En", handle: "alpha-en", code: "A-1" });

        const refused = await refusedFields(() =>
          made({ title: "Fr", handle: "alpha-en", code: "A-2" }, "fr")
        );

        expect(refused).toBeNull();
      });

      it("refuses a French value a French entry holds, naming the field", async () => {
        await made({ title: "Fr", handle: "beta-fr", code: "B-1" }, "fr");

        const refused = await refusedFields(() =>
          made({ title: "Fr 2", handle: "beta-fr", code: "B-2" }, "fr")
        );

        expect(refused).toEqual(["handle"]);
      });

      it("refuses a shared value another entry holds, whatever the language", async () => {
        await made({ title: "En", handle: "gamma-en", code: "C-1" });

        const refused = await refusedFields(() =>
          made({ title: "De", handle: "gamma-de", code: "C-1" }, "de")
        );

        expect(refused).toEqual(["code"]);
      });

      it("saves an update that keeps its own value", async () => {
        const id = await made({ title: "En", handle: "delta-en", code: "D-1" });

        const refused = await refusedFields(() =>
          t.nextly.update({
            collection: SLUG,
            id,
            data: { title: "Renamed", handle: "delta-en", _overwrite: true },
            overrideAccess: true,
          })
        );

        expect(refused).toBeNull();
      });
    });
  }
);
