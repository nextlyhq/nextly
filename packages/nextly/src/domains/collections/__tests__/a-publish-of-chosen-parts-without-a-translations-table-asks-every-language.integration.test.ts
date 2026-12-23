/**
 * A document that keeps its per-language values only in a localized field group has no
 * translations table, and so no status of its own in any language: its one status is every
 * language's, and its shared values show in every language once it is live. A publish of chosen
 * parts that moves the shared part over such a document puts a shared change live in every
 * language, so every language's field rules are asked of it, not only the chosen language's.
 *
 * Two shapes, as a site writes them: marked translated, and not marked translated with a
 * localized field group. Run on per-language storage, every installation's layout, so each case
 * is production-reachable: there the shared draft is promoted with the default language's change,
 * so English's rule is asked of it. Changes kept whole, a layout tests alone still run, are left
 * out here.
 *
 * The price's rule lets the French editor change it where English is not among the languages
 * asked, and an editor allowed everywhere always; both hold every publish permission, so only the
 * field rule can refuse. Each case reads what an English and a French reader see afterwards.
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

/** May change the price where English is not among the languages asked. */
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
}) => user?.id === EVERYWHERE || !(locales ?? []).includes("en");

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

const collectionOf = (shape: Shape) =>
  shape === "translated" ? "pc_pages_t" : "pc_pages_p";
/** One Single per shape and caller: a Single is one document. */
const singleOf = (shape: Shape, caller: string) =>
  `pc_home_${shape === "translated" ? "t" : "p"}_${caller === EVERYWHERE ? "e" : "f"}`;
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
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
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
          CALLERS.map(caller =>
            defineSingle({
              slug: singleOf(shape, caller),
              ...shapeOf(shape),
              access,
            })
          )
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [
        ...SHAPES.map(collectionOf),
        ...SHAPES.flatMap(shape => CALLERS.map(c => singleOf(shape, c))),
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
      caller: string
    ): Promise<string> {
      const everywhere = await documentRequests(t, EVERYWHERE);
      let path = `singles/${singleOf(shape, caller)}`;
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

    it.each(
      HOLDERS.flatMap(what =>
        SHAPES.flatMap(shape =>
          CALLERS.map(caller => ({ what, shape, caller }))
        )
      )
    )(
      "asks every language's rule when $caller publishes French with the shared part over $what ($shape)",
      async ({ what, shape, caller }) => {
        const path = await livePricedTen(what, shape, caller);
        const editor = await documentRequests(t, caller);
        const held = await editor.save(path, "fr", { price: 5 });
        const answer = await editor.publish(path, {
          locales: ["fr"],
          shared: true,
        });
        expect(held.status, JSON.stringify(held.json)).toBeLessThan(300);
        const named = (
          (
            answer.json.error as
              | { data?: { errors?: { path?: string; code?: string }[] } }
              | undefined
          )?.data?.errors ?? []
        ).map(issue => `${issue.path} ${issue.code}`);
        if (shape === "not translated") {
          // Languages of a document not marked translated are published together, never one at a
          // time, whoever asks.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(await priceIn(path, "en")).toBe(10);
          expect(await priceIn(path, "fr")).toBe(10);
          return;
        }
        if (caller === FR_EDITOR) {
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(named).toContain("price FORBIDDEN");
        } else {
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }
        const price = caller === EVERYWHERE ? 5 : 10;
        expect(await priceIn(path, "en")).toBe(price);
        expect(await priceIn(path, "fr")).toBe(price);
      }
    );
  }
);
