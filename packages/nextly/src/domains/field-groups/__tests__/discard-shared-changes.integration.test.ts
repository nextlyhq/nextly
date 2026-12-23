/**
 * Discarding the shared changes in a language's pending work, so the language can be published
 * alone by one who may publish it and not the shared part.
 *
 * A shared value saved while the document is live waits for a publish that includes the shared
 * part, which asks the every-language publish permission. One who may publish French alone is
 * refused while French's pending work holds a shared change; discarding the shared changes puts
 * each one they may write back to its live value, and French's own values, live and the other
 * languages stay as they were.
 *
 * An entry and a Single, kept whole and kept by part.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineSingle,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "discard-maker";
/** Holds update and publish, under a rule passing a publish of French alone. */
const FRENCH_PUBLISHER = "discard-french-publisher";

/** The publish rule: for the French publisher, where every language the publish involves is French. */
const frenchOnlyPublish = ({
  locales,
  user,
}: {
  locales?: readonly string[];
  user?: unknown;
}) => {
  const who = String((user as { id?: unknown } | undefined)?.id ?? "");
  return (
    who === FRENCH_PUBLISHER &&
    (locales ?? []).length > 0 &&
    (locales ?? []).every(locale => locale === "fr")
  );
};

const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("discarding the shared changes", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let french: Awaited<ReturnType<typeof documentRequests>>;
    let singles = 0;
    const SINGLES = 8;

    const shape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        text({ name: "sharedFlag", localized: false }),
        // A shared field the French publisher may not write.
        text({
          name: "guarded",
          localized: false,
          access: {
            update: ({ user }: { user?: unknown }) =>
              (user as { id?: unknown } | undefined)?.id !== FRENCH_PUBLISHER,
          },
        }),
        // A list keeping one structure in every language: its rows and tone every language's,
        // its caption each language's.
        repeater({
          name: "lines",
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
      ],
    };
    const access = {
      read: () => true,
      update: () => true,
      publish: frenchOnlyPublish,
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        collections: [
          defineCollection({
            slug: "discard_pages",
            ...shape,
            access: { create: () => true, ...access },
          }),
        ],
        singles: Array.from({ length: SINGLES }, (_, n) =>
          defineSingle({ slug: `discard_home_${n + 1}`, ...shape, access })
        ),
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
      const slugs = [
        "discard_pages",
        ...Array.from(
          { length: SINGLES },
          (_, n) => `discard_home_${n + 1}`
        ),
      ];
      await userWhoMay(t, FRENCH_PUBLISHER, "read", slugs);
      for (const action of ["update", "publish"]) {
        await grantTo(t, FRENCH_PUBLISHER, action, slugs);
      }
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
      french = await documentRequests(t, FRENCH_PUBLISHER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A document live in English and French, its shared values "live". */
    async function liveInBoth(what: Holder): Promise<string> {
      let path: string;
      const values = {
        sharedFlag: "live",
        guarded: "live",
        lines: [{ caption: "line en", tone: "calm" }],
      };
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            "collections/discard_pages/entries?locale=en&fallback-locale=none",
            { title: "one", ...values, status: "published" }
          )
        );
        path = `collections/discard_pages/entries/${String(created.id)}`;
      } else {
        path = `singles/discard_home_${++singles}`;
        await by.ok(
          by.save(path, "en", { title: "one", ...values, status: "published" })
        );
      }
      const lines = (await by.read(path, "en")).lines as Doc[];
      await by.ok(
        by.save(path, "fr", {
          title: "un",
          lines: [{ id: lines[0]?.id, caption: "ligne fr", tone: "calm" }],
          status: "published",
        })
      );
      return path;
    }

    const discard = (
      as: Awaited<ReturnType<typeof documentRequests>>,
      path: string
    ) =>
      as.send(
        "DELETE",
        `${path}/versions/working-draft/shared-changes?locale=fr&fallback-locale=none&_overwrite=true`
      );

    const frenchDraft = (path: string) =>
      by.read(path, "fr", "&status=all&draft=1");

    it.each(HOLDERS)(
      "lets one who may publish French alone publish %s once its shared changes are discarded",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(
          by.save(path, "fr", { title: "deux", sharedFlag: "held" })
        );
        // Held behind the shared change: a publish of French alone is refused.
        const refused = await french.save(path, "fr", { status: "published" });
        expect(
          refused.status,
          JSON.stringify(refused.json)
        ).toBeGreaterThanOrEqual(400);

        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: ["sharedFlag"],
          kept: [],
        });
        // French's own value stays; the shared one is live's again.
        expect(await frenchDraft(path)).toMatchObject({
          title: "deux",
          sharedFlag: "live",
        });

        const published = await french.save(path, "fr", {
          status: "published",
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        expect(await by.read(path, "fr")).toMatchObject({
          title: "deux",
          sharedFlag: "live",
        });
        expect(await by.read(path, "en")).toMatchObject({
          title: "one",
          sharedFlag: "live",
        });
      }
    );

    it.each(HOLDERS)(
      "leaves live and English's pending work on %s as they were",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "en", { title: "one, held" }));
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        expect((await discard(french, path)).status).toBe(200);
        expect(await by.read(path, "en", "&status=all&draft=1")).toMatchObject(
          { title: "one, held", sharedFlag: "live" }
        );
        expect(await by.read(path, "en")).toMatchObject({
          title: "one",
          sharedFlag: "live",
        });
      }
    );

    // Broken by putting back a value the caller may not write: they couldn't have overwritten it
    // by saving either.
    it.each(HOLDERS)(
      "keeps on %s a shared change the discarding person may not write",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(
          by.save(path, "fr", { sharedFlag: "held", guarded: "held" })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: ["sharedFlag"],
          kept: [{ field: "guarded", reason: "may-not-write" }],
        });
        expect(await frenchDraft(path)).toMatchObject({
          sharedFlag: "live",
          guarded: "held",
        });
      }
    );

    // Broken by copying the live list whole, which takes English's text with it, or by keeping
    // French's row structure.
    it.each(HOLDERS)(
      "puts back %s's list structure and keeps French's text on it",
      async what => {
        const path = await liveInBoth(what);
        const [row] = (await by.read(path, "en")).lines as Doc[];
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: row?.id, caption: "ligne fr, held", tone: "loud" }],
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.doc).toMatchObject({ discarded: ["lines"] });
        const lines = (await frenchDraft(path)).lines as Doc[];
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ id: row?.id, tone: "calm" });
        // Kept whole, French's held text stays on the live row; kept by part, French's text is
        // its own draft's, untouched by the shared part's.
        expect(lines[0]?.caption).toBe("ligne fr, held");
      }
    );

    it.each(HOLDERS)(
      "answers with nothing discarded where %s holds no shared change",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { title: "trois" }));
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({ discarded: [], kept: [] });
        expect(await frenchDraft(path)).toMatchObject({ title: "trois" });
      }
    );
  });
});
