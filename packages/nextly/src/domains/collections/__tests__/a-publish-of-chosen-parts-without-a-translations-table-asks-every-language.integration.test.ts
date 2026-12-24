/**
 * A document that keeps its per-language values only in a localized field group has no
 * translations table, and so no status of its own in any language: its one status is every
 * language's, and its shared values show in every language once it is live. A publish of chosen
 * parts that moves the shared part over such a document puts a shared change live in every
 * language, so every language's field rules are asked of it: not only the chosen language's, and
 * not only the default language's, through which the shared part's own promotion is judged. A site
 * with three languages tells the two apart: German is neither chosen nor the default.
 *
 * Two shapes, as a site writes them: marked translated, and not marked translated with a
 * localized field group. Run on per-language storage, every installation's layout, so each case
 * is production-reachable.
 *
 * The price's rule lets the French editor change it where German is not among the languages
 * asked, and an editor allowed everywhere always; both hold every publish permission, so only the
 * field rule can refuse. Each case reads what an English, a French and a German reader see
 * afterwards.
 *
 * Marked translated, a choice that includes the shared part publishes every language, as the
 * editor's "Choose what to publish" sends it (the language on screen, with the shared part); a
 * choice of languages alone is refused, since no language goes live by itself. Not marked
 * translated, the document has no languages to choose, so any language chosen is refused.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests } from "../../field-groups/__tests__/helpers/document-requests";

/** May change the price where German is not among the languages asked. */
const FR_EDITOR = "pc-fr-editor";
/** May change the price in every language. */
const EVERYWHERE = "pc-everywhere";
const CALLERS = [FR_EDITOR, EVERYWHERE] as const;

/** The price's update rule, written as a restriction on every language a write involves. */
const priceRule = ({
  user,
  locales,
}: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}) => user?.id === EVERYWHERE || !(locales ?? []).includes("de");

/** The price and a code every language shares, beside a field group kept per language. */
const fields = [
  number({ name: "price", access: { update: priceRule } }),
  text({ name: "code", localized: false }),
  fieldGroup({ name: "blurb", component: "pc_blurb" }),
];
const access = {
  read: () => true,
  update: () => true,
  publish: () => true,
  unpublish: () => true,
};
const SHAPES = ["translated", "not translated"] as const;
type Shape = (typeof SHAPES)[number];
const HOLDERS = ["an entry", "a Single"] as const;
type Holder = (typeof HOLDERS)[number];
/** French chosen with the shared part, French alone, or every language. */
const DOORS = [
  "French with the shared part",
  "French alone",
  "every language",
] as const;
type Door = (typeof DOORS)[number];

const collectionOf = (shape: Shape) =>
  shape === "translated" ? "pc_pages_t" : "pc_pages_p";
/** One Single per shape, caller and door: a Single is one document. */
const singleOf = (shape: Shape, caller: string, door: Door) =>
  `pc_home_${shape === "translated" ? "t" : "p"}_${caller === EVERYWHERE ? "e" : "f"}_${door === "every language" ? "a" : door === "French alone" ? "l" : "c"}`;
const shapeOf = (shape: Shape) => ({
  ...(shape === "translated" ? { localized: true } : {}),
  status: true,
  versions: { drafts: true },
  fields: [...fields],
});

describe.each(getConfiguredTestDialects())(
  "a publish of chosen parts without a translations table asks every language (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "pc_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: SHAPES.map(shape =>
          defineCollection({
            slug: collectionOf(shape),
            ...shapeOf(shape),
            access: { ...access, create: () => true },
          })
        ),
        singles: SHAPES.flatMap(shape =>
          CALLERS.flatMap(caller =>
            DOORS.map(door =>
              defineSingle({
                slug: singleOf(shape, caller, door),
                ...shapeOf(shape),
                access,
              })
            )
          )
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [
        ...SHAPES.map(collectionOf),
        ...SHAPES.flatMap(shape =>
          CALLERS.flatMap(c => DOORS.map(door => singleOf(shape, c, door)))
        ),
      ];
      for (const id of CALLERS) {
        await userWhoMay(t, id, "read", slugs);
        for (const action of ["create", "update", "publish", "unpublish"]) {
          await grantTo(t, id, action, slugs);
        }
      }
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what` live in every language, priced 10, each language with a note of its own. */
    async function livePricedTen(
      what: Holder,
      shape: Shape,
      caller: string,
      door: Door
    ): Promise<string> {
      const everywhere = await documentRequests(t, EVERYWHERE);
      let path = `singles/${singleOf(shape, caller, door)}`;
      if (what === "an entry") {
        const created = await everywhere.ok(
          everywhere.send(
            "POST",
            `collections/${collectionOf(shape)}/entries?locale=en&fallback-locale=none`,
            {
              // An entry's own title, which a published entry needs.
              title: "Title",
              price: 10,
              code: "c",
              blurb: { note: "English note" },
              status: "draft",
            }
          )
        );
        path = `collections/${collectionOf(shape)}/entries/${String(created.id)}`;
      }
      await everywhere.ok(
        everywhere.save(path, "en", {
          price: 10,
          blurb: { note: "English note" },
          status: "published",
        })
      );
      await everywhere.ok(
        everywhere.save(path, "fr", { blurb: { note: "Note" } })
      );
      return path;
    }

    const priceIn = async (path: string, locale: string) =>
      (await (await documentRequests(t, EVERYWHERE)).read(path, locale)).price;

    // A held price change, published. With one status for every language, the shared part moves
    // every language: French chosen with it is a publish of every language, which asks every
    // language's rule, German's included, as a publish of every language does. French chosen
    // without it, or any language of a document not marked translated, is refused whoever asks.
    it.each(
      HOLDERS.flatMap(what =>
        SHAPES.flatMap(shape =>
          CALLERS.flatMap(caller =>
            DOORS.map(door => ({ what, shape, caller, door }))
          )
        )
      )
    )(
      "asks every language's rule when $caller publishes $door over $what ($shape)",
      async ({ what, shape, caller, door }) => {
        const path = await livePricedTen(what, shape, caller, door);
        const editor = await documentRequests(t, caller);
        const held = await editor.save(path, "fr", { price: 5 });
        expect(held.status, JSON.stringify(held.json)).toBeLessThan(300);
        // As the editor's dialog sends its choice: the languages and whether the shared part.
        const answer = await editor.publish(path, {
          locales: door === "every language" ? "all" : ["fr"],
          shared: door !== "French alone",
        });
        const named = (
          (
            answer.json.error as
              | { data?: { errors?: { path?: string; code?: string }[] } }
              | undefined
          )?.data?.errors ?? []
        ).map(issue => `${issue.path} ${issue.code}`);
        if (
          door === "French alone" ||
          (door === "French with the shared part" && shape === "not translated")
        ) {
          // No language goes live by itself, whoever asks.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain(
            "publish the entry whole"
          );
          for (const locale of ["en", "fr", "de"]) {
            expect(await priceIn(path, locale)).toBe(10);
          }
          return;
        }
        if (caller === FR_EDITOR) {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(named).toContain("price FORBIDDEN");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        const price = caller === EVERYWHERE ? 5 : 10;
        for (const locale of ["en", "fr", "de"]) {
          expect(await priceIn(path, locale)).toBe(price);
        }
      }
    );
  }
);
