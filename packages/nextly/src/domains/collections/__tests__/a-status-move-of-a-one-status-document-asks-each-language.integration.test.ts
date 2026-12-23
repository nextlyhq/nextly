/**
 * A document whose content differs by language but whose one status is every language's moves
 * every language when one language's save, publish or unpublish moves its status. Such a move asks
 * the publish or unpublish rule once in each language it changes, told that one as `locale`, and
 * goes ahead only where every answer allows it, on every configured dialect and in both storage
 * layouts, for entries and Singles: a document marked translated with no translations table, and
 * one not marked translated that keeps a localized field group.
 *
 * Each case is labelled with the layout it runs in: drafts kept by part (per-language storage) is
 * what every installation runs and is production-reachable; drafts kept whole is reachable in
 * tests only.
 *
 * The rules: one publisher's rule reads the language it is asked in alone and allows French only;
 * another's reads the languages a write involves (the documented form) and allows them where
 * English is not among them; a third allows everything.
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
import { createDynamicHandlers } from "../../../routeHandler";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

/** Allows only where the language it is asked in is French. */
const FRENCH_ASKED = "french-asked";
/** Allows where English is not among the languages a write involves. */
const FRENCH_INVOLVED = "french-involved";
const EVERYWHERE = "everywhere";
const USERS = [FRENCH_ASKED, FRENCH_INVOLVED, EVERYWHERE] as const;

function rule(args: {
  user?: { id?: unknown } | null;
  locale?: string;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  if (id === EVERYWHERE) return true;
  if (id === FRENCH_ASKED) return args.locale === "fr";
  if (id === FRENCH_INVOLVED) {
    const locales = args.locales ?? [];
    return locales.length > 0 && !locales.includes("en");
  }
  return false;
}

const SHAPES = ["translated without a table", "not translated, mixed"] as const;
type Shape = (typeof SHAPES)[number];

/** Table names of this file's own, so files sharing these slugs never share a table. */
const slugOf = (shape: Shape) =>
  shape === "translated without a table" ? "os_tr" : "os_mx";
const SINGLE_CASES = 8;
const singleSlugOf = (shape: Shape, slot: number) =>
  `${slugOf(shape)}_s${slot}`;

const fields = [
  number({ name: "price" }),
  text({ name: "code", localized: false }),
  fieldGroup({ name: "blurb", component: "os_blurb" }),
];
const shapeOf = (shape: Shape) => ({
  ...(shape === "translated without a table" ? { localized: true } : {}),
  status: true,
  access: {
    read: () => true,
    update: () => true,
    publish: rule,
    unpublish: rule,
  },
});

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [true, false].map(byPart => [dialect, byPart] as const)
  )
)(
  "a status move of a one-status document asks each language (%s, drafts kept by part: %s)",
  (dialect, byPart) => {
    const reach = byPart ? "production-reachable" : "kept-whole only";
    let t: TestNextly;
    const nextSingle = new Map<Shape, number>();
    const keys = new Map<string, string>();

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "os_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: SHAPES.map(shape =>
          defineCollection({
            slug: slugOf(shape),
            ...shapeOf(shape),
            fields: [...fields],
            access: { ...shapeOf(shape).access, create: () => true },
          })
        ),
        singles: SHAPES.flatMap(shape =>
          Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: singleSlugOf(shape, slot),
              ...shapeOf(shape),
              fields: [...fields],
            })
          )
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = SHAPES.flatMap(shape => [
        slugOf(shape),
        ...Array.from({ length: SINGLE_CASES }, (_, slot) =>
          singleSlugOf(shape, slot)
        ),
      ]);
      for (const id of USERS) {
        await userWhoMay(t, id, "read", slugs);
        for (const action of ["update", "publish", "unpublish"]) {
          await grantTo(t, id, action, slugs);
        }
        const { key } = await t.getService("apiKeyService").createApiKey(id, {
          name: id,
          tokenType: "full-access",
          expiresIn: "unlimited",
        });
        keys.set(id, key);
      }
      nextSingle.clear();
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    interface Live {
      kind: "collection" | "single";
      slug: string;
      id: string;
    }

    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    async function documentOf(
      kind: "collection" | "single",
      shape: Shape,
      status: "published" | "draft"
    ): Promise<Live> {
      const data = {
        price: 10,
        code: "C1",
        blurb: { note: "English note" },
        status,
      };
      if (kind === "collection") {
        const slug = slugOf(shape);
        const created = await handler().createEntry(
          { collectionName: slug, overrideAccess: true, locale: "en" },
          // An entry's own title, which a published entry needs.
          { ...data, title: "Title" }
        );
        if (!created.success) {
          throw new Error(`set-up create refused: ${created.message}`);
        }
        return { kind, slug, id: String((created.data as Doc).id) };
      }
      const slot = nextSingle.get(shape) ?? 0;
      if (slot >= SINGLE_CASES) throw new Error("out of Singles");
      nextSingle.set(shape, slot + 1);
      const slug = singleSlugOf(shape, slot);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: { ...data, _overwrite: true },
        locale: "en",
      } as never);
      const read = (await t.nextly.findSingle({
        slug: slug as never,
        status: "all",
      } as never)) as Doc;
      return { kind, slug, id: String(read.id) };
    }

    /** Whether a visitor reading English finds the document live. */
    async function liveInEnglish(doc: Live): Promise<boolean> {
      try {
        const read = await (doc.kind === "collection"
          ? t.nextly.findByID({
              collection: doc.slug as never,
              id: doc.id,
              locale: "en",
              fallbackLocale: false,
              overrideAccess: false,
            } as never)
          : t.nextly.findSingle({
              slug: doc.slug as never,
              locale: "en",
              fallbackLocale: false,
              overrideAccess: false,
            } as never));
        return read !== null && read !== undefined;
      } catch (error) {
        // Nothing live reads as not found; any other failure is the read breaking.
        if ((error as { code?: unknown }).code === "NOT_FOUND") return false;
        throw error;
      }
    }

    /** A French save naming `status`, made for `who` through the Direct API. */
    async function frenchStatusSave(
      doc: Live,
      who: string,
      status: "published" | "draft"
    ): Promise<void> {
      const as = {
        locale: "fr",
        overrideAccess: false,
        user: { id: who, email: `${who}@example.test` },
      };
      const data = { status, _overwrite: true };
      await (
        doc.kind === "collection"
          ? t.nextly.update({
              collection: doc.slug as never,
              id: doc.id,
              data,
              ...as,
            } as never)
          : t.nextly.updateSingle({
              slug: doc.slug as never,
              data,
              ...as,
            } as never)
      ).catch(() => undefined);
    }

    /** A POST to the publish or unpublish route of French, made for `who` by its key. */
    async function frenchRoute(
      doc: Live,
      who: string,
      action: "publish" | "unpublish"
    ): Promise<void> {
      const path =
        doc.kind === "collection"
          ? `collections/${doc.slug}/entries/${doc.id}/${action}`
          : `singles/${doc.slug}/${action}`;
      const response = await createDynamicHandlers().POST(
        new Request(`http://localhost/api/${path}`, {
          method: "POST",
          headers: {
            origin: "http://localhost",
            "content-type": "application/json",
            authorization: `Bearer ${keys.get(who)}`,
          },
          body: JSON.stringify({
            locales: ["fr"],
            shared: true,
            _overwrite: true,
          }),
        }),
        { params: Promise.resolve({ params: path.split("/") }) }
      );
      await response.text();
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe.each(SHAPES)("%s", shape => {
        it(`[${reach}] a rule allowing only the French it is asked in may not take English down by a French save`, async () => {
          const doc = await documentOf(kind, shape, "published");
          await frenchStatusSave(doc, FRENCH_ASKED, "draft");
          expect(await liveInEnglish(doc)).toBe(true);
        });

        it(`[${reach}] a rule allowing only the French it is asked in may not put English live by a French save`, async () => {
          const doc = await documentOf(kind, shape, "draft");
          await frenchStatusSave(doc, FRENCH_ASKED, "published");
          expect(await liveInEnglish(doc)).toBe(false);
        });

        it(`[${reach}] a rule allowing only the French it is asked in may not take English down by unpublishing French`, async () => {
          const doc = await documentOf(kind, shape, "published");
          await frenchRoute(doc, FRENCH_ASKED, "unpublish");
          expect(await liveInEnglish(doc)).toBe(true);
        });

        it(`[${reach}] a rule allowing only the French it is asked in may not put English live by publishing French`, async () => {
          const doc = await documentOf(kind, shape, "draft");
          await frenchRoute(doc, FRENCH_ASKED, "publish");
          expect(await liveInEnglish(doc)).toBe(false);
        });

        it(`[${reach}] a rule reading the languages a write involves still may not take English down by a French save`, async () => {
          const doc = await documentOf(kind, shape, "published");
          await frenchStatusSave(doc, FRENCH_INVOLVED, "draft");
          expect(await liveInEnglish(doc)).toBe(true);
        });

        it(`[${reach}] control: one allowed every language takes it down by a French save and puts it live again`, async () => {
          const doc = await documentOf(kind, shape, "published");
          await frenchStatusSave(doc, EVERYWHERE, "draft");
          expect(await liveInEnglish(doc)).toBe(false);
          await frenchStatusSave(doc, EVERYWHERE, "published");
          expect(await liveInEnglish(doc)).toBe(true);
        });
      });
    });
  }
);
