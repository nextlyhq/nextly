/**
 * A field rewrite of a value every language shares is judged as a publish of the shared part is:
 * while a language other than the default is live, the caller's update and publish rules are
 * told every language, and its field rules are judged so too, on every configured dialect and in
 * both storage layouts (drafts kept whole, and kept by part under per-language storage), for
 * entries and Singles, through the Direct API's rewrite.
 *
 * A rewrite of a translated value stays judged in the language it writes, and while the default
 * language alone is live a shared rewrite is judged in it alone, as a publish of the default
 * language is.
 *
 * The caller under test may publish when the languages a write involves are English alone. The
 * plausible broken rewrite judges every shared value in the default language and lets that
 * caller change what a live German page shows; each refusal is observed as a reader would see
 * it, in both languages, not only as an error.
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

/** Table names of this file's own, so files sharing these slugs never share a table. */
const PAGES = "sr_pages";
/** Singles are one document each, so every case gets a Single of its own. */
const SINGLE_CASES = 11;
const singleSlug = (slot: number) => `sr_home${slot}`;
const SINGLES = Array.from({ length: SINGLE_CASES }, (_, slot) =>
  singleSlug(slot)
);

/** Who may publish what: the English-only publisher, and one who may publish every language. */
const EN_ONLY = "en-only";
const EVERYWHERE = "everywhere";
/** One who may publish every language, but whose field rule keeps `code` out of German's hands. */
const FIELD_BOUND = "field-bound";
/** One who may publish every language, but whose field rule keeps German's banner caption. */
const CAPTION_BOUND = "caption-bound";
/** One who may publish every language, but whose field rule keeps the banner's tone from German. */
const TONE_BOUND = "tone-bound";

/**
 * The publish rule: the English-only publisher passes where the languages a write involves are
 * English alone; the other publisher passes everywhere. Update is everyone's who holds it.
 */
function publishRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  const id = args.user?.id;
  if (
    id === EVERYWHERE ||
    id === FIELD_BOUND ||
    id === CAPTION_BOUND ||
    id === TONE_BOUND
  ) {
    return true;
  }
  if (id !== EN_ONLY) return false;
  const locales = args.locales ?? [];
  return locales.length > 0 && locales.every(locale => locale === "en");
}

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title", localized: true }),
    text({
      name: "code",
      localized: false,
      // The field rule: the field-bound caller may change `code` only where German is not among
      // the languages a write involves; everyone else may.
      access: {
        update: (args: {
          user?: { id?: unknown } | null;
          locales?: readonly string[];
        }) =>
          args.user?.id !== FIELD_BOUND || !(args.locales ?? []).includes("de"),
      },
    }),
    // One structure in every language with text inside: its rows and shared values are every
    // language's, its text the language's.
    group({
      name: "banner",
      fields: [
        text({
          name: "caption",
          // The caption-bound caller may change the caption only where German is not among the
          // languages a write involves.
          access: {
            update: (args: {
              user?: { id?: unknown } | null;
              locales?: readonly string[];
            }) =>
              args.user?.id !== CAPTION_BOUND ||
              !(args.locales ?? []).includes("de"),
          },
        }),
        text({
          name: "tone",
          localized: false,
          // The tone-bound caller may change the tone only where German is not among them.
          access: {
            update: (args: {
              user?: { id?: unknown } | null;
              locales?: readonly string[];
            }) =>
              args.user?.id !== TONE_BOUND ||
              !(args.locales ?? []).includes("de"),
          },
        }),
      ],
    }),
  ],
  access: { read: () => true, update: () => true, publish: publishRule },
} as const;

describe.each(
  getConfiguredTestDialects().flatMap(dialect =>
    [false, true].map(byPart => [dialect, byPart] as const)
  )
)(
  "a shared field's rewrite asks every live language (%s, drafts kept by part: %s)",
  (dialect, byPart) => {
    let t: TestNextly;
    let nextSingle = 0;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: byPart,
        localization: { locales: ["en", "de"], defaultLocale: "en" },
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
      // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing about it.
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = [PAGES, ...SINGLES];
      for (const id of [
        EN_ONLY,
        EVERYWHERE,
        FIELD_BOUND,
        CAPTION_BOUND,
        TONE_BOUND,
      ]) {
        await userWhoMay(t, id, "read", slugs);
        await grantTo(t, id, "update", slugs);
        await grantTo(t, id, "publish", slugs);
      }
      nextSingle = 0;
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document, live in English, and in German where `germanLive`. */
    interface Live {
      kind: "collection" | "single";
      slug: string;
      id: string;
    }

    const handler = () =>
      t.getService("collectionsHandler") as CollectionsHandler;

    /** Writes `data` in `locale`, published, as trusted set-up code. */
    async function publishIn(doc: Live, locale: string, data: Doc) {
      const body = { ...data, status: "published", _overwrite: true };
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
          throw new Error(`set-up publish refused in ${locale}`);
      } else {
        await t.nextly.updateSingle({
          slug: doc.slug as never,
          data: body,
          locale,
        } as never);
      }
    }

    async function liveDocument(
      kind: "collection" | "single",
      germanLive: boolean
    ): Promise<Live> {
      let doc: Live;
      if (kind === "collection") {
        const created = await handler().createEntry(
          { collectionName: PAGES, overrideAccess: true },
          { title: "Title", code: "live-code" }
        );
        doc = { kind, slug: PAGES, id: String((created.data as Doc).id) };
      } else {
        if (nextSingle >= SINGLE_CASES) throw new Error("out of Singles");
        const slug = singleSlug(nextSingle++);
        await t.nextly.updateSingle({
          slug: slug as never,
          data: { title: "Title", code: "live-code", _overwrite: true },
          locale: "en",
        } as never);
        const read = (await t.nextly.findSingle({
          slug: slug as never,
          status: "all",
        } as never)) as Doc;
        doc = { kind, slug, id: String(read.id) };
      }
      await publishIn(doc, "en", { title: "Title", code: "live-code" });
      if (germanLive) await publishIn(doc, "de", { title: "Titel" });
      return doc;
    }

    /** What a reader of `locale` sees live. */
    async function liveIn(doc: Live, locale: string): Promise<Doc> {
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
      return { title: read.title, code: read.code };
    }

    /** The banner a reader of `locale` sees live: its caption and its tone. */
    async function bannerIn(doc: Live, locale: string): Promise<Doc> {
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
      const banner = (read.banner ?? {}) as Doc;
      return { caption: banner.caption, tone: banner.tone };
    }

    /**
     * Whether an English publish of `data` made for `who` is taken: the reference a rewrite of
     * the same change is held to. A refusal is a forbidden or refused-as-invalid answer.
     */
    async function publishedAs(
      doc: Live,
      who: string,
      data: Doc
    ): Promise<boolean> {
      const body = { ...data, status: "published", _overwrite: true };
      const as = {
        locale: "en",
        overrideAccess: false,
        user: { id: who, email: `${who}@example.test` },
      };
      return (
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
      ).then(
        () => true,
        (error: { code?: unknown }) => {
          if (error.code === "FORBIDDEN" || error.code === "VALIDATION_ERROR") {
            return false;
          }
          throw error;
        }
      );
    }

    /** The version a read names, in `locale` for a translated field, plainly for a shared one. */
    async function versionOf(doc: Live, locale?: string): Promise<string> {
      const read = (await (doc.kind === "collection"
        ? t.nextly.findByID({
            collection: doc.slug as never,
            id: doc.id,
            status: "all",
            ...(locale ? { locale } : {}),
          } as never)
        : t.nextly.findSingle({
            slug: doc.slug as never,
            status: "all",
            ...(locale ? { locale } : {}),
          } as never))) as Doc;
      return String(read._rev);
    }

    /** A rewrite through the Direct API, made for `who`. */
    async function rewrite(
      doc: Live,
      who: string,
      field: "code" | "title" | "banner",
      value: unknown
    ) {
      const locale = field === "code" ? undefined : "en";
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
        user: { id: who, email: `${who}@example.test` },
      } as never);
    }

    describe.each(["collection", "single"] as const)("%s", kind => {
      it("the English-only publisher may not rewrite a shared value while German is live", async () => {
        const doc = await liveDocument(kind, true);
        await expect(
          rewrite(doc, EN_ONLY, "code", "rewritten-code")
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await liveIn(doc, "en")).toEqual({
          title: "Title",
          code: "live-code",
        });
        expect(await liveIn(doc, "de")).toEqual({
          title: "Titel",
          code: "live-code",
        });
      });

      it("control: one who may publish every language rewrites a shared value while German is live", async () => {
        const doc = await liveDocument(kind, true);
        await rewrite(doc, EVERYWHERE, "code", "rewritten-code");
        expect((await liveIn(doc, "en")).code).toBe("rewritten-code");
        expect((await liveIn(doc, "de")).code).toBe("rewritten-code");
      });

      it("control: the English-only publisher rewrites a translated value in English while German is live", async () => {
        const doc = await liveDocument(kind, true);
        await rewrite(doc, EN_ONLY, "title", "Rewritten title");
        expect(await liveIn(doc, "en")).toEqual({
          title: "Rewritten title",
          code: "live-code",
        });
        expect(await liveIn(doc, "de")).toEqual({
          title: "Titel",
          code: "live-code",
        });
      });

      it("a field rule is told every language for a shared rewrite while German is live", async () => {
        const doc = await liveDocument(kind, true);
        await expect(
          rewrite(doc, FIELD_BOUND, "code", "rewritten-code")
        ).rejects.toBeDefined();
        expect((await liveIn(doc, "en")).code).toBe("live-code");
        expect((await liveIn(doc, "de")).code).toBe("live-code");
      });

      it("control: while English alone is live, the field rule lets the same rewrite through", async () => {
        const doc = await liveDocument(kind, false);
        await rewrite(doc, FIELD_BOUND, "code", "rewritten-code");
        expect((await liveIn(doc, "en")).code).toBe("rewritten-code");
      });

      it("control: while English alone is live, the English-only publisher rewrites a shared value", async () => {
        const doc = await liveDocument(kind, false);
        await rewrite(doc, EN_ONLY, "code", "rewritten-code");
        expect((await liveIn(doc, "en")).code).toBe("rewritten-code");
      });

      it("the English-only publisher may not rewrite a container's shared value in English while German is live", async () => {
        const doc = await liveDocument(kind, true);
        await publishIn(doc, "en", {
          banner: { caption: "en caption", tone: "live" },
        });
        await publishIn(doc, "de", {
          banner: { caption: "de caption", tone: "live" },
        });
        const tone = async (locale: string) =>
          (
            (
              (await (doc.kind === "collection"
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
                  } as never))) as Doc
            ).banner as { tone?: unknown } | undefined
          )?.tone;
        await expect(
          rewrite(doc, EN_ONLY, "banner", {
            caption: "en caption",
            tone: "changed",
          })
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
        expect(await tone("de")).toBe("live");
      });

      // The container keeps one structure in every language with text inside: a rewrite changing
      // only its English text is English's alone, one changing its shared tone too is every
      // language's.
      it.each([
        { tone: "live", allowed: true },
        { tone: "changed", allowed: false },
      ])(
        "the English-only publisher's rewrite of the banner's English caption with tone $tone while German is live is allowed: $allowed",
        async ({ tone, allowed }) => {
          const doc = await liveDocument(kind, true);
          await publishIn(doc, "en", {
            banner: { caption: "en caption", tone: "live" },
          });
          await publishIn(doc, "de", {
            banner: { caption: "de caption", tone: "live" },
          });
          const done = rewrite(doc, EN_ONLY, "banner", {
            caption: "new en caption",
            tone,
          });
          if (allowed) await done;
          else await expect(done).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await bannerIn(doc, "en")).toEqual({
            caption: allowed ? "new en caption" : "en caption",
            tone: "live",
          });
          expect(await bannerIn(doc, "de")).toEqual({
            caption: "de caption",
            tone: "live",
          });
        }
      );

      // A rewrite changing the banner's shared tone is judged in German on what German is shown:
      // German's own caption on the new structure, laid over German's own live document, as an
      // English publish of the same kind of change is.
      it.each([
        { who: CAPTION_BOUND, allowed: true },
        { who: TONE_BOUND, allowed: false },
      ])(
        "German judges $who's rewrite of the English caption and the shared tone on German's own caption: allowed $allowed",
        async ({ who, allowed }) => {
          const doc = await liveDocument(kind, true);
          await publishIn(doc, "en", {
            banner: { caption: "en caption", tone: "live" },
          });
          await publishIn(doc, "de", {
            banner: { caption: "de caption", tone: "live" },
          });
          const done = rewrite(doc, who, "banner", {
            caption: "new en caption",
            tone: "changed",
          });
          if (allowed) await done;
          else await expect(done).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(await bannerIn(doc, "en")).toEqual(
            allowed
              ? { caption: "new en caption", tone: "changed" }
              : { caption: "en caption", tone: "live" }
          );
          expect(await bannerIn(doc, "de")).toEqual({
            caption: "de caption",
            tone: allowed ? "changed" : "live",
          });
          // The reference: an English publish of a like change is judged the same way.
          expect(
            await publishedAs(doc, who, {
              banner: { caption: "newer en caption", tone: "again" },
            })
          ).toBe(allowed);
          expect((await bannerIn(doc, "de")).caption).toBe("de caption");
        }
      );
    });
  }
);
