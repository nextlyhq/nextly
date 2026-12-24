/**
 * A translated document with no Draft/Published lifecycle shows every save at once in every
 * language, so a change to a value every language shares is judged in every language, on every
 * configured dialect and in both storage layouts, for entries and Singles.
 *
 * A field rewrite of a shared value asks every language's update and field rules, as an English
 * save of the same value does (the reference each rewrite case is held to). A save whose update
 * rule, told every language, answers a filter keeps that filter until the write is done: a save
 * that would move the entry out of it is refused, through the Direct API, a batch and a save on a
 * transaction its caller holds.
 *
 * Each refusal is observed as a reader sees it, in both languages, beside a control the same
 * door lets through.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, number, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

/** Table names of this file's own, so files sharing these slugs never share a table. */
const PAGES = "nl_pages";
const PLAIN = "nl_plain";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 4;
const PLAIN_SINGLE_CASES = 3;
const singleSlug = (slot: number) => `nl_home${slot}`;
const plainSingleSlug = (slot: number) => `nl_plain_home${slot}`;
const SINGLES = Array.from({ length: SINGLE_CASES }, (_, slot) =>
  singleSlug(slot)
);
const PLAIN_SINGLES = Array.from({ length: PLAIN_SINGLE_CASES }, (_, slot) =>
  plainSingleSlug(slot)
);

/** One whose update rule allows English alone. */
const EN_ONLY = "en-only";
/** One who may update in every language. */
const EVERYWHERE = "everywhere";
/** One who may update in every language, but whose field rule keeps `code` out of German's hands. */
const FIELD_BOUND = "field-bound";
/** One whose update rule allows English outright, and every language only on a public entry. */
const FILTERED = "filtered";

/** The update rule, told the languages a write involves. */
function updateRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  const locales = args.locales ?? [];
  if (id === EVERYWHERE || id === FIELD_BOUND) return true;
  if (id === EN_ONLY) {
    return locales.length > 0 && locales.every(locale => locale === "en");
  }
  if (id === FILTERED) {
    // A filter in place of a yes, passed through the rule's boolean type.
    return locales.includes("de")
      ? ({ audience: { equals: "public" } } as unknown as boolean)
      : true;
  }
  return false;
}

const shape = {
  localized: true,
  fields: [
    text({ name: "title", localized: true }),
    text({
      name: "code",
      localized: false,
      // The field-bound caller may change `code` only where German is not among the languages a
      // write involves; everyone else may.
      access: {
        update: (args: {
          user?: { id?: unknown } | null;
          locales?: readonly string[];
        }) =>
          args.user?.id !== FIELD_BOUND || !(args.locales ?? []).includes("de"),
      },
    }),
    text({ name: "audience", localized: false }),
  ],
  access: { read: () => true, update: updateRule },
} as const;

/**
 * Not marked translated, with no lifecycle: under per-language storage its title is kept per
 * language all the same, and its `price` is every language's.
 */
const plainShape = {
  fields: [
    text({ name: "title" }),
    number({
      name: "price",
      // The field-bound caller may change the price only where German is not among the
      // languages a write involves.
      access: {
        update: (args: {
          user?: { id?: unknown } | null;
          locales?: readonly string[];
        }) =>
          args.user?.id !== FIELD_BOUND || !(args.locales ?? []).includes("de"),
      },
    }),
  ],
  access: { read: () => true, update: updateRule },
} as const;

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a change without a lifecycle is judged in every language (%s, per-language storage: %s)",
  (dialect, byPart) => {
    let t: TestNextly;
    let nextSingle = 0;
    let nextPlainSingle = 0;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: PAGES,
            ...shape,
            fields: [...shape.fields],
            access: { ...shape.access, create: () => true },
          }),
          defineCollection({
            slug: PLAIN,
            ...plainShape,
            fields: [...plainShape.fields],
            access: { ...plainShape.access, create: () => true },
          }),
        ],
        singles: [
          ...SINGLES.map(slug =>
            defineSingle({ slug, ...shape, fields: [...shape.fields] })
          ),
          ...PLAIN_SINGLES.map(slug =>
            defineSingle({
              slug,
              ...plainShape,
              fields: [...plainShape.fields],
            })
          ),
        ],
      });
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [PAGES, PLAIN, ...SINGLES, ...PLAIN_SINGLES];
      for (const id of [EN_ONLY, EVERYWHERE, FIELD_BOUND, FILTERED]) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
      }
      nextSingle = 0;
      nextPlainSingle = 0;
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

    const callerOf = (who: string) => ({
      id: who,
      email: `${who}@example.test`,
    });

    /** A document with an English and a German title, written by trusted set-up code. */
    async function documentOf(kind: "collection" | "single"): Promise<Live> {
      const shared = { code: "live-code", audience: "public" };
      let doc: Live;
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PAGES, overrideAccess: true, locale: "en" },
          { title: "Title", ...shared }
        );
        doc = { kind, slug: PAGES, id: String((created.data as Doc).id) };
      } else {
        if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
        const slug = singleSlug(nextSingle++);
        await t.nextly.updateSingle({
          slug: slug as never,
          data: { title: "Title", ...shared, _overwrite: true },
          locale: "en",
        } as never);
        const read = (await t.nextly.findSingle({
          slug: slug as never,
        } as never)) as Doc;
        doc = { kind, slug, id: String(read.id) };
      }
      await save(doc, "de", { title: "Titel" }, null);
      return doc;
    }

    /** A save through the Direct API in `locale`, made for `who`, or trusted where `who` is null. */
    async function save(
      doc: Live,
      locale: string,
      data: Doc,
      who: string | null
    ): Promise<unknown> {
      const as =
        who === null
          ? { overrideAccess: true }
          : { overrideAccess: false, user: callerOf(who) };
      const body = { ...data, _overwrite: true };
      return doc.kind === "collection"
        ? t.nextly.update({
            collection: doc.slug as never,
            id: doc.id,
            data: body,
            locale,
            ...as,
          } as never)
        : t.nextly.updateSingle({
            slug: doc.slug as never,
            data: body,
            locale,
            ...as,
          } as never);
    }

    /** What a reader of `locale` sees. */
    async function seen(doc: Live, locale: string): Promise<Doc> {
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
      return { title: read.title, code: read.code, audience: read.audience };
    }

    /** The version a read names, in `locale` for a translated field, plainly for a shared one. */
    async function versionOf(doc: Live, locale?: string): Promise<string> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            ...(locale ? { locale } : {}),
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            ...(locale ? { locale } : {}),
          } as never))) as Doc;
      return String(read._rev);
    }

    /** A rewrite through the Direct API, made for `who`. */
    async function rewrite(
      doc: Live,
      who: string,
      field: "code" | "title" | "price",
      value: unknown
    ) {
      const locale = field === "title" ? "en" : undefined;
      return t.nextly.rewriteField({
        ...(doc.kind === "collection"
          ? { collection: doc.slug as never, id: doc.id }
          : { single: doc.slug as never }),
        field,
        ...(locale ? { locale } : {}),
        expectedVersion: await versionOf(doc, locale),
        set: { value },
        reason: "Correcting a value",
        overrideAccess: false,
        user: callerOf(who),
      } as never);
    }

    /** A document not marked translated, its price set by trusted set-up code. */
    async function plainDocumentOf(
      kind: "collection" | "single"
    ): Promise<Live> {
      const data = { title: "Title", price: 10 };
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PLAIN, overrideAccess: true, locale: "en" },
          data
        );
        return { kind, slug: PLAIN, id: String((created.data as Doc).id) };
      }
      if (nextPlainSingle >= PLAIN_SINGLE_CASES) {
        throw new Error("out of Singles");
      }
      const slug = plainSingleSlug(nextPlainSingle++);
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

    /** The price a reader of `locale` sees. */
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

    const untouched = {
      en: { title: "Title", code: "live-code", audience: "public" },
      de: { title: "Titel", code: "live-code", audience: "public" },
    };

    describe.each(["collection", "single"] as const)("%s", kind => {
      it.each([
        { who: EN_ONLY, why: "its update rule allows English alone" },
        { who: FIELD_BOUND, why: "German's field rule keeps the value" },
      ])(
        "a rewrite of a shared value by $who is refused, as an English save of it is: $why",
        async ({ who }) => {
          const doc = await documentOf(kind);
          await expect(
            rewrite(doc, who, "code", "rewritten-code")
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await seen(doc, "en")).toEqual(untouched.en);
          expect(await seen(doc, "de")).toEqual(untouched.de);
          // The reference: the same change saved in English is refused too.
          await expect(
            save(doc, "en", { code: "rewritten-code" }, who)
          ).rejects.toBeDefined();
          expect(await seen(doc, "de")).toEqual(untouched.de);
        }
      );

      it("control: one who may update every language rewrites a shared value", async () => {
        const doc = await documentOf(kind);
        await rewrite(doc, EVERYWHERE, "code", "rewritten-code");
        expect((await seen(doc, "en")).code).toBe("rewritten-code");
        expect((await seen(doc, "de")).code).toBe("rewritten-code");
      });

      it("control: the English-only caller rewrites the English title", async () => {
        const doc = await documentOf(kind);
        await rewrite(doc, EN_ONLY, "title", "Rewritten title");
        expect((await seen(doc, "en")).title).toBe("Rewritten title");
        expect(await seen(doc, "de")).toEqual(untouched.de);
      });

      // Content not marked translated keeps its title per language under per-language storage,
      // so its rules are told the language a write names: its shared price is every language's.
      it.each([
        { who: EN_ONLY, why: "its update rule allows English alone" },
        { who: FIELD_BOUND, why: "German's field rule keeps the price" },
      ])(
        "a rewrite of a shared value of content not marked translated by $who is refused, as an English save of it is: $why",
        async ({ who }) => {
          const doc = await plainDocumentOf(kind);
          await expect(rewrite(doc, who, "price", 99)).rejects.toMatchObject({
            code: "FORBIDDEN",
          });
          expect(await priceIn(doc, "de")).toBe(10);
          // The reference: the same change saved in English does not reach the price either,
          // refused, or kept from the caller by the field rule as a save keeps a denied value.
          await save(doc, "en", { price: 99 }, who).catch(() => undefined);
          expect(await priceIn(doc, "en")).toBe(10);
          expect(await priceIn(doc, "de")).toBe(10);
        }
      );

      it("control: one who may update every language rewrites the shared value of content not marked translated", async () => {
        const doc = await plainDocumentOf(kind);
        await rewrite(doc, EVERYWHERE, "price", 99);
        expect(await priceIn(doc, "en")).toBe(99);
        expect(await priceIn(doc, "de")).toBe(99);
      });
    });

    describe("collection: an every-language filter is kept until the write is done", () => {
      const DOORS = [
        "the Direct API",
        "a batch save",
        "a save on a held transaction",
      ] as const;

      /** A save of `data` in the default language for the filtered caller, through `door`. */
      async function saveThrough(
        door: (typeof DOORS)[number],
        doc: Live,
        data: Doc
      ): Promise<void> {
        const context = { user: callerOf(FILTERED) } as never;
        const service = t.getService("collectionService");
        const body = { ...data, _overwrite: true };
        try {
          if (door === "the Direct API") {
            await save(doc, "en", data, FILTERED);
          } else if (door === "a batch save") {
            await service.updateMany(
              doc.slug,
              [{ id: doc.id, data: body }],
              context
            );
          } else {
            await service.withTransaction(tx =>
              service.updateEntryInTransaction(
                tx,
                doc.slug,
                doc.id,
                body,
                context
              )
            );
          }
        } catch {
          // Read off what each language shows below.
        }
      }

      it.each(DOORS)(
        "%s may not move the entry out of the filter every language's rule answers",
        async door => {
          const doc = await documentOf("collection");
          await saveThrough(door, doc, { audience: "private" });
          expect(await seen(doc, "en")).toEqual(untouched.en);
          expect(await seen(doc, "de")).toEqual(untouched.de);
        }
      );

      it.each(DOORS)(
        "control: %s changes a shared value that leaves the entry inside the filter",
        async door => {
          const doc = await documentOf("collection");
          await saveThrough(door, doc, { code: "changed-code" });
          expect(await seen(doc, "en")).toEqual({
            ...untouched.en,
            code: "changed-code",
          });
          expect(await seen(doc, "de")).toEqual({
            ...untouched.de,
            code: "changed-code",
          });
        }
      );
    });
  }
);
