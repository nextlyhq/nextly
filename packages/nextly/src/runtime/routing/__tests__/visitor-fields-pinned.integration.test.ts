/**
 * What the anonymous visitor's field reader answers its callers, written out whole: the shapes a
 * binding on a published page is checked against, the shapes an editor may bind, and the judge
 * itself, path by path, as the list editor asks it. Public pages are drawn from these answers, so
 * a change of any of them is a change of what a visitor is shown, and is seen here.
 *
 * The schema holds every way a field is kept from a visitor: declared hidden, a password, and a
 * read rule that says no, asks who reads, needs the entry or throws, each at the top and inside a
 * group, a repeater and a field group.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runAsPrincipal } from "../../../auth/principal-scope";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { makePrincipal } from "../../../plugins/principals/principal";
import {
  bindingFieldShapes,
  declaredFieldShapes,
} from "../binding-field-shapes";
import { readAsVisitor } from "../read-as-visitor";
import { visitorFields } from "../visitor-fields";

import {
  BANNER,
  EVERYTHING,
  readableFieldsSite,
  UNREADABLE,
} from "./readable-fields-site";

/** Paths into `EVERYTHING`, and where one inside a field group sits in it. */
const PATHS: readonly (readonly [string, string?])[] = [
  ["title"],
  ["refused"],
  ["signedIn"],
  ["byEntry"],
  ["throwing"],
  ["hidden"],
  ["pin"],
  ["seo"],
  ["seo.summary"],
  ["seo.refused"],
  ["seo.hidden"],
  ["seo.nested"],
  ["seo.nested.deep"],
  ["seo.nested.refused"],
  ["parts"],
  ["parts.word"],
  ["parts.refused"],
  ["parts.hidden"],
  ["card"],
  ["card.heading", "rf_card"],
  ["card.refused", "rf_card"],
  ["card.signedIn", "rf_card"],
  ["card.hidden", "rf_card"],
  ["zone"],
  ["zone.#rf_card.heading", "rf_card"],
  ["zone.#rf_card.hidden", "rf_card"],
  ["zone.#rf_quote.line", "rf_quote"],
  ["zone.#rf_quote.refused", "rf_quote"],
  ["nowhere"],
];

describe.each(getConfiguredTestDialects())(
  "the visitor's field reader (%s)",
  dialect => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({ dialect, ...readableFieldsSite() });
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The paths the visitor may read, of `PATHS`. */
    const readablePaths = () =>
      readAsVisitor(async () => {
        const visible = await visitorFields({
          kind: "collection",
          slug: EVERYTHING,
        });
        const allowed: string[] = [];
        for (const [path, component] of PATHS) {
          const names = path.split(".");
          const within =
            component === undefined
              ? undefined
              : { component, path: [names.at(-1) ?? ""] };
          if (await visible?.readable(names, within)) allowed.push(path);
        }
        return allowed;
      });

    it("answers each path as it always has", async () => {
      expect(await readablePaths()).toEqual([
        "title",
        "seo",
        "seo.summary",
        "seo.nested",
        "seo.nested.deep",
        "parts",
        "parts.word",
        "card",
        "card.heading",
        "zone",
        "zone.#rf_card.heading",
        "zone.#rf_quote.line",
        "nowhere",
      ]);
    });

    it("answers the same inside another person's operation", async () => {
      const before = await readablePaths();
      const person = makePrincipal("accounts:account", "acc_1", {});
      expect(await runAsPrincipal(person, readablePaths)).toEqual(before);
    });

    it("gives a published page's bindings these shapes, whole", async () => {
      expect(await bindingFieldShapes({ collection: EVERYTHING })).toEqual([
        { name: "slug", type: "text" },
        { name: "title", type: "text" },
        {
          name: "kind",
          type: "select",
          options: ["news", "refused"],
        },
        {
          name: "author",
          type: "relationship",
          relationTo: [EVERYTHING, UNREADABLE],
        },
        {
          name: "seo",
          type: "group",
          fields: [
            { name: "summary", type: "text" },
            {
              name: "nested",
              type: "group",
              fields: [{ name: "deep", type: "text" }],
            },
          ],
        },
        { name: "parts", type: "repeater", hasMany: true },
        {
          name: "card",
          type: "component",
          fields: [{ name: "heading", type: "text" }],
        },
        { name: "zone", type: "component", hasMany: true },
      ]);
      expect(await bindingFieldShapes({ single: BANNER })).toEqual([
        { name: "title", type: "text" },
        { name: "slug", type: "text" },
        { name: "headline", type: "text" },
      ]);
    });

    it("gives a visitor who may read nothing of a source no fields at all", async () => {
      for (const slug of [UNREADABLE, "rf_nowhere"]) {
        expect(await bindingFieldShapes({ collection: slug })).toBeUndefined();
        expect(
          await readAsVisitor(() => visitorFields({ kind: "collection", slug }))
        ).toBeUndefined();
      }
    });

    it("gives an editor every declared field but a password, whoever may read it", async () => {
      const shapes = await declaredFieldShapes({ collection: EVERYTHING });
      expect(shapes?.map(shape => shape.name)).toEqual([
        "slug",
        "title",
        "kind",
        "author",
        "refused",
        "signedIn",
        "byEntry",
        "throwing",
        "hidden",
        "seo",
        "parts",
        "card",
        "zone",
        "createdAt",
        "updatedAt",
      ]);
      expect(
        shapes
          ?.find(shape => shape.name === "card")
          ?.fields?.map(shape => shape.name)
      ).toEqual(["heading", "refused", "signedIn", "hidden"]);
    });
  }
);
