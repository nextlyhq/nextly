/**
 * A document not marked translated that keeps part of its content per language, a localized field
 * group, has its other values shared by every language: a save changing one of them changes what
 * every language shows. Its rules are told the language a save names, because part of what it
 * stores differs by language, so its shared values are judged told every language, on every
 * configured dialect and in both storage layouts, for entries and Singles.
 *
 * The document has Draft/Published with drafts, Draft/Published without drafts, or no lifecycle
 * at all. A save that changes the shared price of a live document is held where drafts keep it,
 * refused where nothing can keep it, and judged told every language where it goes live at once. A field group inside a group with no name is a registry shape the
 * code-first configuration refuses, so it is pinned by the predicate's own test
 * (`keeps-content-per-language.test.ts`), not here.
 *
 * The caller under test may update where English is not among the languages a write involves.
 * The plausible broken save judges the shared price in French alone and lets that caller change
 * what English shows; each case reads what English and French show afterwards.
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
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

/** Who may update what: one kept out of English, and one allowed every language. */
const FR_ONLY = "fr-only";
const EVERYWHERE = "everywhere";

/** The update and publish rule, told the languages a write involves. */
function rule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  if (id === EVERYWHERE) return true;
  const locales = args.locales ?? [];
  return id === FR_ONLY && locales.length > 0 && !locales.includes("en");
}

const LIFECYCLES = ["no drafts", "no lifecycle", "drafts"] as const;
type Lifecycle = (typeof LIFECYCLES)[number];

/** Table names of this file's own, so files sharing these slugs never share a table. */
const slugOf = (lifecycle: Lifecycle) =>
  `mx_${{ "no drafts": "nd", "no lifecycle": "nl", drafts: "dr" }[lifecycle]}`;
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 3;
const singleSlugOf = (lifecycle: Lifecycle, slot: number) =>
  `${slugOf(lifecycle)}_s${slot}`;

/** The price, every language's, beside a field group kept per language. */
const fields = [
  number({ name: "price" }),
  fieldGroup({ name: "blurb", component: "mx_blurb" }),
];

function lifecycleOf(lifecycle: Lifecycle) {
  if (lifecycle === "no lifecycle") return {};
  return lifecycle === "drafts"
    ? { status: true, versions: { drafts: true } }
    : { status: true };
}

const access = { read: () => true, update: rule, publish: rule };

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a mixed document judges its shared values in every language (%s, per-language storage: %s)",
  (dialect, byPart) => {
    let t: TestNextly;
    const nextSingle = new Map<string, number>();
    const singleSlugs = LIFECYCLES.flatMap(lifecycle =>
      Array.from({ length: SINGLE_CASES }, (_, slot) =>
        singleSlugOf(lifecycle, slot)
      )
    );

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "mx_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: LIFECYCLES.map(lifecycle =>
          defineCollection({
            slug: slugOf(lifecycle),
            fields: [...fields],
            ...lifecycleOf(lifecycle),
            access: { ...access, create: () => true },
          })
        ),
        singles: LIFECYCLES.flatMap(lifecycle =>
          Array.from({ length: SINGLE_CASES }, (_, slot) =>
            defineSingle({
              slug: singleSlugOf(lifecycle, slot),
              fields: [...fields],
              ...lifecycleOf(lifecycle),
              access,
            })
          )
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [...LIFECYCLES.map(slugOf), ...singleSlugs];
      for (const id of [FR_ONLY, EVERYWHERE]) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
        await grantTo(t, id, "publish", slugs);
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

    /** A live document priced 10, written by trusted set-up code. */
    async function documentOf(
      kind: "collection" | "single",
      lifecycle: Lifecycle
    ): Promise<Live> {
      const data = {
        price: 10,
        blurb: { note: "English note" },
        ...(lifecycle === "no lifecycle" ? {} : { status: "published" }),
      };
      if (kind === "collection") {
        const slug = slugOf(lifecycle);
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
      const family = slugOf(lifecycle);
      const slot = nextSingle.get(family) ?? 0;
      if (slot >= SINGLE_CASES) throw new Error("out of Singles");
      nextSingle.set(family, slot + 1);
      const slug = singleSlugOf(lifecycle, slot);
      await t.nextly.updateSingle({
        slug: slug as never,
        data: { ...data, _overwrite: true },
        locale: "en",
      } as never);
      const read = (await t.nextly.findSingle({
        slug: slug as never,
      } as never)) as Doc;
      return { kind, slug, id: String(read.id) };
    }

    /** A save of `data` in French through the Direct API, made for `who`. */
    async function saveInFrench(
      doc: Live,
      who: string,
      data: Doc
    ): Promise<void> {
      const as = {
        locale: "fr",
        overrideAccess: false,
        user: { id: who, email: `${who}@example.test` },
      };
      const body = { ...data, _overwrite: true };
      try {
        await (doc.kind === "collection"
          ? t.nextly.update({
              collection: doc.slug as never,
              id: doc.id,
              data: body,
              ...as,
            } as never)
          : t.nextly.updateSingle({
              slug: doc.slug as never,
              data: body,
              ...as,
            } as never));
      } catch {
        // Read off what each language shows below.
      }
    }

    /** The field group's note a reader of `locale` sees live. */
    async function noteIn(doc: Live, locale: string): Promise<unknown> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            locale,
            fallbackLocale: false,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            locale,
            fallbackLocale: false,
          } as never))) as Doc;
      return (read.blurb as Doc | undefined)?.note;
    }

    /** The price a reader of `locale` sees live. */
    async function priceIn(doc: Live, locale: string): Promise<unknown> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            locale,
            fallbackLocale: false,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            locale,
            fallbackLocale: false,
          } as never))) as Doc;
      return read.price;
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe.each(LIFECYCLES)("%s", lifecycle => {
        it("the French-only editor's French save of the shared price leaves what English and French show", async () => {
          const doc = await documentOf(kind, lifecycle);
          await saveInFrench(doc, FR_ONLY, { price: 5 });
          expect(await priceIn(doc, "en")).toBe(10);
          expect(await priceIn(doc, "fr")).toBe(10);
        });

        // The field group's text is each language's: the French-only editor changes French's, and
        // English keeps its own. Where drafts keep a save, it waits for a publish.
        if (lifecycle !== "drafts") {
          it("control: the French-only editor changes the field group's French text", async () => {
            const doc = await documentOf(kind, lifecycle);
            await saveInFrench(doc, FR_ONLY, {
              blurb: { note: "Note française" },
            });
            expect(await noteIn(doc, "fr")).toBe("Note française");
            expect(await noteIn(doc, "en")).toBe("English note");
            expect(await priceIn(doc, "en")).toBe(10);
          });
        }

        // With a lifecycle, a shared change of a live document goes live by a publish: an editor
        // allowed every language publishes it.
        it("control: an editor allowed every language changes the shared price", async () => {
          const doc = await documentOf(kind, lifecycle);
          await saveInFrench(doc, EVERYWHERE, {
            price: 5,
            ...(lifecycle === "no lifecycle" ? {} : { status: "published" }),
          });
          expect(await priceIn(doc, "en")).toBe(5);
          expect(await priceIn(doc, "fr")).toBe(5);
        });
      });
    });
  }
);
