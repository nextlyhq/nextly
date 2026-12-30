/**
 * How much content each language has, as `GET /api/languages?content=1` counts it for the caller,
 * on each dialect. Reading Settings opens the door and decides nothing else: a collection the
 * caller may not read, the rows a read rule withholds, and a language a rule refuses change no
 * number, neither what is translated nor what it is out of.
 */
import { afterEach, expect, it, vi } from "vitest";

// The person signed in, by id: the session is taken as verified, and everything after it (the
// Settings permission, each collection's read) is decided from the database as for any request.
const signedIn = vi.hoisted(() => ({ id: null as string | null }));
vi.mock("../../../auth/session", async importActual => {
  const actual = await importActual<typeof import("../../../auth/session")>();
  return {
    ...actual,
    readSession: vi.fn(
      async (
        ...args: Parameters<typeof actual.readSession>
      ): ReturnType<typeof actual.readSession> =>
        signedIn.id === null
          ? actual.readSession(...args)
          : {
              authenticated: true,
              user: {
                id: signedIn.id,
                email: `${signedIn.id}@example.test`,
                name: signedIn.id,
                image: null,
                roleIds: [],
              },
              sessionEpoch: 0,
            }
    ),
  };
});

import { userWhoMay } from "../../../__tests__/fixtures/permission-holders";
import { getLanguages } from "../../../api/languages";
import { defineCollection, defineSingle, text } from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

interface ContentAnswer {
  languages: Array<
    | { code: string; documents: number }
    | { code: string; translated: number; of: number }
  >;
  notCounted: string[];
}

describeEachDialect(
  "each language's content, counted for the caller",
  dialect => {
    let current: TestNextly | undefined;

    afterEach(async () => {
      signedIn.id = null;
      await current?.destroy();
      current = undefined;
    });

    async function boot(): Promise<TestNextly> {
      current = await createTestNextly({
        dialect,
        collections: [
          defineCollection({
            slug: "pages",
            localized: true,
            // The caller reads only the public pages.
            access: {
              read: () =>
                ({ team: { equals: "public" } }) as unknown as boolean,
            },
            fields: [
              text({ name: "title", localized: true }),
              text({ name: "team", localized: false }),
            ],
          }),
          // A collection the caller may not read at all.
          defineCollection({
            slug: "secrets",
            localized: true,
            fields: [text({ name: "title", localized: true })],
          }),
          // Readable, except in Arabic.
          defineCollection({
            slug: "guides",
            localized: true,
            access: {
              read: ({ locales }) => !(locales ?? []).includes("ar"),
            },
            fields: [text({ name: "title", localized: true })],
          }),
        ],
        singles: [
          defineSingle({
            slug: "banner",
            localized: true,
            fields: [text({ name: "headline", localized: true })],
          }),
          // Readable, except in Arabic: its document counts in English, and in no other language.
          defineSingle({
            slug: "promo",
            localized: true,
            access: {
              read: ({ locales }: { locales?: readonly string[] }) =>
                !(locales ?? []).includes("ar"),
            },
            fields: [text({ name: "headline", localized: true })],
          }),
        ],
        localization: { locales: ["en", "es", "ar"], defaultLocale: "en" },
      });
      return current;
    }

    /** The content answer, asked as `userId`. */
    async function content(userId: string): Promise<Response> {
      signedIn.id = userId;
      return getLanguages(
        new Request("http://localhost/api/languages?content=1")
      );
    }

    /** A document written in English, then in each of `also`. */
    async function written(
      t: TestNextly,
      collection: string,
      data: Record<string, unknown>,
      also: readonly string[]
    ): Promise<void> {
      const created = await t.nextly.create({
        collection,
        locale: "en",
        data,
      });
      for (const locale of also) {
        await t.nextly.update({
          collection,
          id: String(created.item.id),
          locale,
          data: {
            title: `${String(data.title)} (${locale})`,
            _overwrite: true,
          },
        });
      }
    }

    it("counts only what the caller may read, in every language", async () => {
      const t = await boot();
      // May read Settings, the pages (those the read rule lets through), the guides, the banner
      // and the promo; not the secrets.
      const reader = await userWhoMay(t, "reader", "read", [
        "settings",
        "pages",
        "guides",
        "banner",
        "promo",
      ]);
      await written(t, "pages", { title: "One", team: "public" }, ["es", "ar"]);
      await written(t, "pages", { title: "Two", team: "public" }, []);
      // Withheld by the pages' read rule, though translated into every language.
      await written(t, "pages", { title: "Hidden", team: "private" }, [
        "es",
        "ar",
      ]);
      await written(t, "guides", { title: "Guide" }, ["es", "ar"]);
      await t.nextly.updateSingle({
        slug: "banner",
        locale: "en",
        data: { headline: "Sale", _overwrite: true },
      } as never);
      await t.nextly.updateSingle({
        slug: "banner",
        locale: "es",
        data: { headline: "Rebajas", _overwrite: true },
      } as never);
      await t.nextly.updateSingle({
        slug: "promo",
        locale: "en",
        data: { headline: "Free shipping", _overwrite: true },
      } as never);

      const before = await content(reader);
      expect(before.status).toBe(200);
      const counted = (await before.json()) as ContentAnswer;
      // English: two public pages, the guide, the banner and the promo. The guides' and the
      // promo's rules refuse Arabic, and a read of translation states is told every language, so
      // they count in no other language: Spanish has one page and the banner of the two pages and
      // the banner, Arabic one page of the same three. The promo still counts in English, read
      // there alone. The hidden page and the secrets count nowhere.
      expect(counted).toEqual({
        languages: [
          { code: "en", documents: 5 },
          { code: "es", translated: 2, of: 3 },
          { code: "ar", translated: 1, of: 3 },
        ],
        notCounted: [],
      });

      // Someone who may also read the secrets: the control that a secret is counted where it is
      // readable, so its absence below is the reader's access and not the secrets going uncounted.
      const insider = await userWhoMay(t, "insider", "read", [
        "settings",
        "pages",
        "guides",
        "banner",
        "promo",
        "secrets",
      ]);
      const insiderBefore = (await (
        await content(insider)
      ).json()) as ContentAnswer;

      // A document in a collection the caller may not read changes neither what is translated
      // nor what it is out of, in any language.
      await written(t, "secrets", { title: "Secret" }, ["es", "ar"]);
      const after = (await (await content(reader)).json()) as ContentAnswer;
      expect(after).toEqual(counted);

      const insiderAfter = (await (
        await content(insider)
      ).json()) as ContentAnswer;
      expect(insiderAfter.languages).toEqual(
        insiderBefore.languages.map(language =>
          "documents" in language
            ? { ...language, documents: language.documents + 1 }
            : {
                ...language,
                translated: language.translated + 1,
                of: language.of + 1,
              }
        )
      );
    });

    it("refuses a caller who may not read Settings", async () => {
      const t = await boot();
      const reader = await userWhoMay(t, "outsider", "read", ["pages"]);
      expect((await content(reader)).status).toBe(403);
    });
  }
);
