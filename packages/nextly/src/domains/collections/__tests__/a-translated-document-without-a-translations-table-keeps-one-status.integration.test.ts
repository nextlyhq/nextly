/**
 * A document marked translated whose every value is either shared or kept in a localized field
 * group has no translations table, and so no status of its own in any language: its one status
 * is every language's. Publishing it, taking it down, or publishing a shared change over it is
 * judged told every language, on every configured dialect and in both storage layouts, for
 * entries and Singles, through a save, the publish and unpublish routes and publish-all.
 *
 * Each case is labelled with the layout it runs in: drafts kept by part (per-language storage) is
 * what every installation runs and is production-reachable; drafts kept whole is reachable in
 * tests only.
 *
 * The rules: a French-only publisher may act where English is not among the languages a write
 * involves, an English-only one where French is not, and a field-bound one everywhere but may not
 * change the price where French is involved. Each refusal is read off what an English and a
 * French reader see, beside a control an every-language publisher passes.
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
import { hasTranslationsTable } from "../../i18n/migration/derive-companion-spec";

type Doc = Record<string, unknown>;

const FR_ONLY = "fr-only";
const EN_ONLY = "en-only";
const FIELD_BOUND = "field-bound";
const EVERYWHERE = "everywhere";
/** Publishers whose rule reads the language it is asked in alone: one refusing French, one German. */
const LOCALE_NOT_FR = "locale-not-fr";
const LOCALE_NOT_DE = "locale-not-de";
const USERS = [
  FR_ONLY,
  EN_ONLY,
  FIELD_BOUND,
  EVERYWHERE,
  LOCALE_NOT_FR,
  LOCALE_NOT_DE,
] as const;

/** The update, publish and unpublish rule, told the languages a write involves. */
function rule(args: {
  user?: { id?: unknown } | null;
  locale?: string;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  const locales = args.locales ?? [];
  if (id === EVERYWHERE || id === FIELD_BOUND) return true;
  // Keyed on the language the rule is asked in, not on the languages the write involves.
  if (id === LOCALE_NOT_FR) return args.locale !== "fr";
  if (id === LOCALE_NOT_DE) return args.locale !== "de";
  if (id === FR_ONLY) return locales.length > 0 && !locales.includes("en");
  if (id === EN_ONLY) return locales.length > 0 && !locales.includes("fr");
  return false;
}

/** The price's field rule: the field-bound publisher may not change it where French is involved. */
function priceRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  return args.user?.id !== FIELD_BOUND || !(args.locales ?? []).includes("fr");
}

/** Table names of this file's own, so files sharing these slugs never share a table. */
const PAGES = "ts_pages";
const SINGLE_CASES = 16;
const singleSlug = (slot: number) => `ts_home${slot}`;
const SINGLES = Array.from({ length: SINGLE_CASES }, (_, slot) =>
  singleSlug(slot)
);

/** Translated, with Draft/Published, but nothing kept in a translations table. */
const fields = [
  number({ name: "price", access: { update: priceRule } }),
  text({ name: "code", localized: false }),
  fieldGroup({ name: "blurb", component: "ts_blurb" }),
];
const shape = {
  localized: true,
  status: true,
  access: { read: () => true, update: rule, publish: rule, unpublish: rule },
} as const;

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [true, false].map(byPart => [dialect, byPart] as const)
  )
)(
  "a translated document without a translations table keeps one status (%s, drafts kept by part: %s)",
  (dialect, byPart) => {
    /** What every case here is labelled with. */
    const reach = byPart ? "production-reachable" : "kept-whole only";
    let t: TestNextly;
    let nextSingle = 0;
    const keys = new Map<string, string>();

    beforeAll(async () => {
      // The fixture reaches the condition: by its definition it has no translations table.
      expect(hasTranslationsTable({ localized: true, fields })).toBe(false);
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        seedPublic: true,
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "ts_blurb",
            localized: true,
            fields: [text({ name: "note" })],
          }),
        ],
        collections: [
          defineCollection({
            slug: PAGES,
            ...shape,
            fields: [...fields],
            access: { ...shape.access, create: () => true },
          }),
        ],
        singles: SINGLES.map(slug =>
          defineSingle({ slug, ...shape, fields: [...fields] })
        ),
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [PAGES, ...SINGLES];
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
      nextSingle = 0;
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

    /** A document priced 10, published unless `draft`, written by trusted set-up code. */
    async function documentOf(
      kind: "collection" | "single",
      status: "published" | "draft"
    ): Promise<Live> {
      const data = {
        price: 10,
        code: "C1",
        blurb: { note: "English note" },
        status,
      };
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PAGES, overrideAccess: true, locale: "en" },
          // An entry's own title, which a published entry needs.
          { ...data, title: "Title" }
        );
        if (!created.success) {
          throw new Error(`set-up create refused: ${created.message}`);
        }
        return { kind, slug: PAGES, id: String((created.data as Doc).id) };
      }
      if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
      const slug = singleSlug(nextSingle++);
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

    /** What a visitor reading `locale` sees live, or null where nothing is live. */
    async function seen(doc: Live, locale: string): Promise<Doc | null> {
      try {
        return (await (doc.kind === "collection"
          ? t.nextly.findByID({
              collection: doc.slug as never,
              id: doc.id,
              locale,
              fallbackLocale: false,
              overrideAccess: false,
            } as never)
          : t.nextly.findSingle({
              slug: doc.slug as never,
              locale,
              fallbackLocale: false,
              overrideAccess: false,
            } as never))) as Doc | null;
      } catch (error) {
        // Nothing live reads as not found; any other failure is the read breaking.
        if ((error as { code?: unknown }).code === "NOT_FOUND") return null;
        throw error;
      }
    }

    /** A save through the Direct API in `locale`, made for `who`; a refusal is read off after. */
    async function save(
      doc: Live,
      who: string,
      locale: string,
      data: Doc
    ): Promise<void> {
      const as = {
        locale,
        overrideAccess: false,
        user: { id: who, email: `${who}@example.test` },
      };
      const body = { ...data, _overwrite: true };
      await (
        doc.kind === "collection"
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
            } as never)
      ).catch(() => undefined);
    }

    /** A POST to a publish route of the document, made for `who` by its key. */
    async function route(
      doc: Live,
      who: string,
      action: "publish" | "unpublish" | "publish-all",
      body: Doc
    ): Promise<number> {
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
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ params: path.split("/") }) }
      );
      await response.text();
      return response.status;
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      describe(`${reach}: taking it down`, () => {
        it(`[${reach}] a French-only publisher's French save naming draft does not take English down`, async () => {
          const doc = await documentOf(kind, "published");
          await save(doc, FR_ONLY, "fr", { status: "draft" });
          expect(await seen(doc, "en")).not.toBeNull();
          expect(await seen(doc, "fr")).not.toBeNull();
        });

        // The document is taken down whole (`locales: "all"`), so the unpublish rule is asked; a
        // request naming French alone would be refused before it, as naming languages.
        it(`[${reach}] a French-only publisher's unpublish through the route does not take English down`, async () => {
          const doc = await documentOf(kind, "published");
          const status = await route(doc, FR_ONLY, "unpublish", {
            locales: "all",
            _overwrite: true,
          });
          expect(status).toBeGreaterThanOrEqual(400);
          expect(await seen(doc, "en")).not.toBeNull();
        });

        it(`[${reach}] control: an every-language publisher's unpublish of every language takes it down`, async () => {
          const doc = await documentOf(kind, "published");
          // One status for every language: the document is taken down whole, never by naming its
          // languages one at a time.
          const status = await route(doc, EVERYWHERE, "unpublish", {
            locales: "all",
            _overwrite: true,
          });
          expect(status).toBe(200);
          expect(await seen(doc, "en")).toBeNull();
        });

        it(`[${reach}] control: an every-language publisher's French save naming draft takes it down`, async () => {
          const doc = await documentOf(kind, "published");
          await save(doc, EVERYWHERE, "fr", { status: "draft" });
          expect(await seen(doc, "en")).toBeNull();
        });
      });

      describe(`${reach}: putting it live`, () => {
        it(`[${reach}] a French-only publisher's French save naming published does not put English live`, async () => {
          const doc = await documentOf(kind, "draft");
          await save(doc, FR_ONLY, "fr", { status: "published" });
          expect(await seen(doc, "en")).toBeNull();
        });

        it(`[${reach}] a French-only publisher's publish through the route does not put English live`, async () => {
          const doc = await documentOf(kind, "draft");
          const status = await route(doc, FR_ONLY, "publish", {
            locales: "all",
            _overwrite: true,
          });
          expect(status).toBeGreaterThanOrEqual(400);
          expect(await seen(doc, "en")).toBeNull();
        });

        it(`[${reach}] a French-only publisher's publish of every language does not put English live`, async () => {
          const doc = await documentOf(kind, "draft");
          await route(doc, FR_ONLY, "publish-all", { _overwrite: true });
          expect(await seen(doc, "en")).toBeNull();
        });

        // A publish of every language asks the rule once in each language: a rule keyed on the
        // language it is asked in judges French there, and refuses; one refusing a language the
        // site does not have lets it through.
        it(`[${reach}] a publisher whose rule refuses the French it is asked in may not publish every language`, async () => {
          const doc = await documentOf(kind, "draft");
          const status = await route(doc, LOCALE_NOT_FR, "publish-all", {
            _overwrite: true,
          });
          expect(status).toBe(403);
          expect(await seen(doc, "en")).toBeNull();
          expect(await seen(doc, "fr")).toBeNull();
        });

        it(`[${reach}] control: a publisher whose rule refuses only a language the site does not have publishes every language`, async () => {
          const doc = await documentOf(kind, "draft");
          const status = await route(doc, LOCALE_NOT_DE, "publish-all", {
            _overwrite: true,
          });
          expect(status).toBe(200);
          expect(await seen(doc, "en")).not.toBeNull();
          expect(await seen(doc, "fr")).not.toBeNull();
        });

        it.each(["publish", "publish-all"] as const)(
          `[${reach}] control: an every-language publisher's %s puts it live`,
          async action => {
            const doc = await documentOf(kind, "draft");
            await route(
              doc,
              EVERYWHERE,
              action,
              // Published whole: its languages share the one status.
              action === "publish"
                ? { locales: "all", _overwrite: true }
                : { _overwrite: true }
            );
            expect(await seen(doc, "en")).not.toBeNull();
          }
        );

        it(`[${reach}] control: an every-language publisher's French save naming published puts it live`, async () => {
          const doc = await documentOf(kind, "draft");
          await save(doc, EVERYWHERE, "fr", { status: "published" });
          expect(await seen(doc, "en")).not.toBeNull();
        });
      });

      describe(`${reach}: re-publishing a shared change`, () => {
        it.each([
          { who: EN_ONLY, why: "its publish rule keeps French out" },
          {
            who: FIELD_BOUND,
            why: "its field rule keeps the price from French",
          },
        ])(
          `[${reach}] $who's English save of the price naming published leaves what French shows: $why`,
          async ({ who }) => {
            const doc = await documentOf(kind, "published");
            await save(doc, who, "en", { price: 9, status: "published" });
            expect((await seen(doc, "fr"))?.price).toBe(10);
            expect((await seen(doc, "en"))?.price).toBe(10);
          }
        );

        it(`[${reach}] control: an every-language publisher's English save of the price naming published changes it everywhere`, async () => {
          const doc = await documentOf(kind, "published");
          await save(doc, EVERYWHERE, "en", { price: 9, status: "published" });
          expect((await seen(doc, "fr"))?.price).toBe(9);
          expect((await seen(doc, "en"))?.price).toBe(9);
        });
      });
    });
  }
);
