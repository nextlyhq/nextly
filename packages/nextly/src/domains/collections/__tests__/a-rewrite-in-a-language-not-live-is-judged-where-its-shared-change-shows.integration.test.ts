/**
 * A field rewrite that changes a shared value is judged where the change shows, whichever language
 * it is written in. While English alone is live and French holds an unpublished translation, a
 * rewrite of the banner in French that changes its shared tone changes what English shows: it is
 * judged as a publish of the shared part is, the person's publish told every language, and
 * English's field rules are asked of it. One changing only French's own caption is French's alone.
 * A rewrite in French is judged as shared even while French alone is live, as a French save of a
 * shared value is held and its publish asks every language; a rewrite in English, the default,
 * while English alone is live is judged by its own checks, as a save of it is.
 *
 * Three languages, so a language neither written nor live is configured too. Entries and Singles,
 * through the Direct API's rewrite. Run on per-language storage, every installation's layout, so
 * each case is production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { defineCollection, defineSingle, group, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";

type Doc = Record<string, unknown>;

const PAGES = "rnl_pages";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 6;
const singleSlug = (slot: number) => `rnl_home${slot}`;
const SINGLES = Array.from({ length: SINGLE_CASES }, (_, slot) =>
  singleSlug(slot)
);

/** Who may publish what. */
const FR_ONLY = "rnl-fr-only";
const EN_ONLY = "rnl-en-only";
const EVERYWHERE = "rnl-everywhere";
/** One who may publish every language, but whose field rule keeps the tone where English is asked. */
const TONE_BOUND = "rnl-tone-bound";
const CALLERS = [FR_ONLY, EN_ONLY, EVERYWHERE, TONE_BOUND];

/** Whether every language a write involves is `locale`. */
const onlyIn = (locales: readonly string[] | undefined, locale: string) =>
  (locales ?? []).length > 0 && (locales ?? []).every(each => each === locale);

/** The publish rule: each one-language publisher in its own language alone; the others everywhere. */
function publishRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  if (id === EVERYWHERE || id === TONE_BOUND) return true;
  if (id === FR_ONLY) return onlyIn(args.locales, "fr");
  if (id === EN_ONLY) return onlyIn(args.locales, "en");
  return false;
}

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", localized: true }),
    // One structure in every language with text inside: its shared tone is every language's, its
    // caption the language's.
    group({
      name: "banner",
      fields: [
        text({ name: "caption" }),
        text({
          name: "tone",
          localized: false,
          access: {
            update: (args: {
              user?: { id?: unknown } | null;
              locales?: readonly string[];
            }) =>
              args.user?.id !== TONE_BOUND ||
              !(args.locales ?? []).includes("en"),
          },
        }),
      ],
    }),
  ],
  access: { read: () => true, update: () => true, publish: publishRule },
} as const;

describe.each(getConfiguredTestDialects())(
  "a rewrite in a language not live is judged where its shared change shows (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let nextSingle = 0;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        collections: [
          defineCollection({
            slug: PAGES,
            ...shape,
            access: { ...shape.access, create: () => true },
          }),
        ],
        singles: SINGLES.map(slug =>
          defineSingle({ slug, ...shape, fields: [...shape.fields] })
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [PAGES, ...SINGLES];
      for (const id of CALLERS) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
        await grantTo(t, id, "publish", slugs);
      }
      nextSingle = 0;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    interface Held {
      kind: "collection" | "single";
      slug: string;
      id: string;
    }

    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    /** Writes `data` in `locale` with `status`, as trusted set-up code. */
    async function writeIn(doc: Held, locale: string, data: Doc) {
      const body = { ...data, _overwrite: true };
      if (doc.kind === "collection") {
        const saved = await handler().updateEntry(
          {
            collectionName: doc.slug,
            entryId: doc.id,
            overrideAccess: true,
            locale,
          },
          body
        );
        if (!saved.success)
          throw new Error(`set-up write refused in ${locale}`);
      } else {
        await t.nextly.updateSingle({
          slug: doc.slug as never,
          data: body,
          locale,
        } as never);
      }
    }

    /** A document live in English alone, French holding an unpublished translation. */
    async function liveInEnglishAlone(
      kind: "collection" | "single"
    ): Promise<Held> {
      let doc: Held;
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PAGES, overrideAccess: true },
          { title: "Title" }
        );
        doc = { kind, slug: PAGES, id: String((created.data as Doc).id) };
      } else {
        if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
        const slug = singleSlug(nextSingle++);
        await t.nextly.updateSingle({
          slug: slug as never,
          data: { title: "Title", _overwrite: true },
          locale: "en",
        } as never);
        const read = (await t.nextly.findSingle({
          slug: slug as never,
          status: "all",
        } as never)) as Doc;
        doc = { kind, slug, id: String(read.id) };
      }
      await writeIn(doc, "en", {
        title: "Title",
        banner: { caption: "en caption", tone: "live" },
        status: "published",
      });
      await writeIn(doc, "fr", {
        title: "Titre",
        banner: { caption: "fr caption", tone: "live" },
        status: "draft",
      });
      return doc;
    }

    /** A document live in French alone, English and German holding no published copy. */
    async function liveInFrenchAlone(
      kind: "collection" | "single"
    ): Promise<Held> {
      let doc: Held;
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PAGES, overrideAccess: true },
          { title: "Title" }
        );
        doc = { kind, slug: PAGES, id: String((created.data as Doc).id) };
      } else {
        if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
        const slug = singleSlug(nextSingle++);
        await t.nextly.updateSingle({
          slug: slug as never,
          data: { title: "Title", _overwrite: true },
          locale: "en",
        } as never);
        const read = (await t.nextly.findSingle({
          slug: slug as never,
          status: "all",
        } as never)) as Doc;
        doc = { kind, slug, id: String(read.id) };
      }
      await writeIn(doc, "fr", {
        title: "Titre",
        banner: { caption: "fr caption", tone: "live" },
        status: "published",
      });
      return doc;
    }

    /** The banner as stored in `locale`, whatever its status. */
    async function storedBannerIn(doc: Held, locale: string): Promise<Doc> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            status: "all",
            locale,
            fallbackLocale: false,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            status: "all",
            locale,
            fallbackLocale: false,
          } as never))) as Doc;
      const banner = (read.banner ?? {}) as Doc;
      return { caption: banner.caption, tone: banner.tone };
    }

    /** The banner a reader of `locale` sees live, or null where nothing is live there. */
    async function bannerIn(doc: Held, locale: string): Promise<Doc | null> {
      const read = (await (
        doc.kind === "collection"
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
            } as never)
      ).catch(() => null)) as Doc | null;
      if (!read) return null;
      const banner = (read.banner ?? {}) as Doc;
      return { caption: banner.caption, tone: banner.tone };
    }

    /** The version a read of `locale` names. */
    async function versionOf(doc: Held, locale: string): Promise<string> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            status: "all",
            locale,
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            status: "all",
            locale,
          } as never))) as Doc;
      return String(read._rev);
    }

    /** A rewrite of the banner in `locale` through the Direct API, made for `who`. */
    async function rewriteBanner(
      doc: Held,
      who: string,
      locale: string,
      value: Doc
    ) {
      return t.nextly.rewriteField({
        ...(doc.kind === "collection"
          ? { collection: doc.slug as never, id: doc.id }
          : { single: doc.slug as never }),
        field: "banner",
        locale,
        expectedVersion: await versionOf(doc, locale),
        set: { value },
        reason: "Correcting a value",
        overrideAccess: false,
        user: { id: who, email: `${who}@example.test` },
      } as never);
    }

    const ENGLISH_LIVE = { caption: "en caption", tone: "live" };

    describe.each(["collection", "single"] as const)("%s", kind => {
      it("the French-only publisher's French rewrite changing the shared tone is refused while English alone is live", async () => {
        const doc = await liveInEnglishAlone(kind);
        await expect(
          rewriteBanner(doc, FR_ONLY, "fr", {
            caption: "fr caption",
            tone: "changed",
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await bannerIn(doc, "en")).toEqual(ENGLISH_LIVE);
      });

      it("English's field rule is asked of a French rewrite changing the shared tone while English alone is live", async () => {
        const doc = await liveInEnglishAlone(kind);
        await expect(
          rewriteBanner(doc, TONE_BOUND, "fr", {
            caption: "fr caption",
            tone: "changed",
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await bannerIn(doc, "en")).toEqual(ENGLISH_LIVE);
      });

      it("control: one who may publish every language rewrites the shared tone in French, and English shows it", async () => {
        const doc = await liveInEnglishAlone(kind);
        await rewriteBanner(doc, EVERYWHERE, "fr", {
          caption: "fr caption",
          tone: "changed",
        });
        expect(await bannerIn(doc, "en")).toEqual({
          caption: "en caption",
          tone: "changed",
        });
      });

      it("control: the French-only publisher rewrites French's own caption alone while English alone is live", async () => {
        const doc = await liveInEnglishAlone(kind);
        await rewriteBanner(doc, FR_ONLY, "fr", {
          caption: "new fr caption",
          tone: "live",
        });
        expect(await bannerIn(doc, "en")).toEqual(ENGLISH_LIVE);
      });

      it("the French-only publisher's French rewrite changing the shared tone is refused while French alone is live", async () => {
        const doc = await liveInFrenchAlone(kind);
        expect(await bannerIn(doc, "fr")).toEqual({
          caption: "fr caption",
          tone: "live",
        });
        await expect(
          rewriteBanner(doc, FR_ONLY, "fr", {
            caption: "fr caption",
            tone: "changed",
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await bannerIn(doc, "fr")).toEqual({
          caption: "fr caption",
          tone: "live",
        });
        for (const locale of ["en", "de"]) {
          expect((await storedBannerIn(doc, locale)).tone).not.toBe("changed");
        }
      });

      it("control: the English-only publisher rewrites the shared tone in English, the one language live", async () => {
        const doc = await liveInEnglishAlone(kind);
        await rewriteBanner(doc, EN_ONLY, "en", {
          caption: "en caption",
          tone: "changed",
        });
        expect(await bannerIn(doc, "en")).toEqual({
          caption: "en caption",
          tone: "changed",
        });
      });
    });
  }
);
