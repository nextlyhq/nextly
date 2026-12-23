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
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import { seedBuilderSingle } from "../../../plugins/__tests__/seed-builder-entity";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, type Doc } from "./helpers/document-requests";

const MAKER = "discard-maker";
/** Holds update and publish, under a rule passing a publish of French alone. */
const FRENCH_PUBLISHER = "discard-french-publisher";
/** Holds update and publish, under a rule passing a publish of English alone. */
const ENGLISH_PUBLISHER = "discard-english-publisher";
/** May read the documents, and neither update nor publish them. */
const READER = "discard-reader";

/**
 * The publish rule: for the French publisher, where every language the publish involves is French;
 * for the English publisher, where every one is English.
 */
const frenchOnlyPublish = ({
  locales,
  user,
}: {
  locales?: readonly string[];
  user?: unknown;
}) => {
  const who = String((user as { id?: unknown } | undefined)?.id ?? "");
  const only =
    who === FRENCH_PUBLISHER
      ? "fr"
      : who === ENGLISH_PUBLISHER
        ? "en"
        : undefined;
  return (
    only !== undefined &&
    (locales ?? []).length > 0 &&
    (locales ?? []).every(locale => locale === only)
  );
};

const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("discarding the shared changes", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let french: Awaited<ReturnType<typeof documentRequests>>;
    let english: Awaited<ReturnType<typeof documentRequests>>;
    let reader: Awaited<ReturnType<typeof documentRequests>>;
    let singles = 0;
    const SINGLES = 11;

    const shape = {
      localized: true,
      status: true,
      versions: { drafts: true, maxPerDoc: false as const },
      fields: [
        text({ name: "title" }),
        text({ name: "sharedFlag", localized: false }),
        // A list keeping one structure in every language: its rows and tone every language's,
        // its caption each language's.
        repeater({
          name: "lines",
          fields: [
            text({ name: "caption" }),
            text({ name: "tone", localized: false }),
          ],
        }),
        // A field group kept per language, with a shared stamp: its instances can't be matched to
        // the live ones safely, so a discard leaves it.
        fieldGroup({ name: "hero", component: "discard_hero" }),
      ],
    };
    // With a shared field the French publisher may not write.
    const guardedShape = {
      ...shape,
      fields: [
        ...shape.fields,
        text({
          name: "guarded",
          localized: false,
          access: {
            update: ({ user }: { user?: unknown }) =>
              (user as { id?: unknown } | undefined)?.id !== FRENCH_PUBLISHER,
          },
        }),
      ],
    };
    const access = {
      read: () => true,
      update: () => true,
      publish: frenchOnlyPublish,
    };
    // A save that only takes the document down to a draft also stamps a shared value, as a hook
    // keeping an archive date would.
    const archiveHooks = {
      beforeChange: [
        ({ data }: { data?: unknown }): unknown => {
          const sent = (data ?? {}) as Record<string, unknown>;
          const statusOnly = Object.keys(sent).every(
            key => key === "status" || key.startsWith("_")
          );
          return sent.status === "draft" && statusOnly
            ? { ...sent, sharedFlag: "archived" }
            : sent;
        },
      ],
    };

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "discard_hero",
            localized: true,
            fields: [
              text({ name: "heading" }),
              text({ name: "stamp", localized: false }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "discard_pages",
            ...shape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "discard_guarded",
            ...guardedShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "discard_archive",
            ...shape,
            access: { create: () => true, ...access },
            hooks: archiveHooks,
          }),
        ],
        singles: [
          ...Array.from({ length: SINGLES }, (_, n) =>
            defineSingle({ slug: `discard_home_${n + 1}`, ...shape, access })
          ),
          defineSingle({
            slug: "discard_guarded_home",
            ...guardedShape,
            access,
          }),
          defineSingle({
            slug: "discard_archive_home",
            ...shape,
            access,
            hooks: archiveHooks,
          }),
        ],
        localization: { locales: ["en", "fr"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
      const slugs = [
        "discard_pages",
        "discard_archive",
        "discard_archive_home",
        "discard_guarded",
        "discard_guarded_home",
        ...Array.from({ length: SINGLES }, (_, n) => `discard_home_${n + 1}`),
      ];
      await userWhoMay(t, READER, "read", slugs);
      for (const publisher of [FRENCH_PUBLISHER, ENGLISH_PUBLISHER]) {
        await userWhoMay(t, publisher, "read", slugs);
        for (const action of ["update", "publish"]) {
          await grantTo(t, publisher, action, slugs);
        }
      }
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
      french = await documentRequests(t, FRENCH_PUBLISHER);
      english = await documentRequests(t, ENGLISH_PUBLISHER);
      reader = await documentRequests(t, READER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /**
     * A document live in English and French, its shared values "live"; of the collection and
     * Single with the guarded field where `guarded`.
     */
    async function liveInBoth(what: Holder, guarded = false): Promise<string> {
      let path: string;
      const values = {
        sharedFlag: "live",
        ...(guarded ? { guarded: "live" } : {}),
        lines: [{ caption: "line en", tone: "calm" }],
      };
      if (what === "an entry") {
        const slug = guarded ? "discard_guarded" : "discard_pages";
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${slug}/entries?locale=en&fallback-locale=none`,
            { title: "one", ...values, status: "published" }
          )
        );
        path = `collections/${slug}/entries/${String(created.id)}`;
      } else {
        path = guarded
          ? "singles/discard_guarded_home"
          : `singles/discard_home_${++singles}`;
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
        await by.ok(by.save(path, "fr", { title: "deux", sharedFlag: "held" }));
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
        expect(await by.read(path, "en", "&status=all&draft=1")).toMatchObject({
          title: "one, held",
          sharedFlag: "live",
        });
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
        const path = await liveInBoth(what, true);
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

    // Broken by resetting a field group kept per language, whose instances can't be matched to
    // the live ones safely: it is named as kept, to copy by hand.
    it.each(HOLDERS)(
      "keeps %s's field group kept per language, to copy by hand",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(
          by.save(path, "en", {
            hero: { heading: "Head", stamp: "first" },
            status: "published",
          })
        );
        const hero = (await by.read(path, "en")).hero as Doc;
        await by.ok(
          by.save(path, "fr", {
            hero: { id: hero.id, heading: "Tête", stamp: "first" },
            status: "published",
          })
        );
        await by.ok(
          by.save(path, "fr", {
            sharedFlag: "held",
            hero: { id: hero.id, heading: "Tête", stamp: "second" },
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: ["sharedFlag"],
          kept: [{ field: "hero", reason: "copy-by-hand" }],
        });
        expect((await frenchDraft(path)).hero).toMatchObject({
          stamp: "second",
        });
      }
    );

    // A Schema Builder Single laid out with a group with no name keeps its shared value at its own
    // level: the discard finds it there.
    it("puts back a builder Single's shared value laid out in a group with no name", async () => {
      const slug = `discard_display_${perLanguageStorage ? "parts" : "whole"}`;
      await seedBuilderSingle(t.adapter, {
        slug,
        status: true,
        localized: true,
        versions: {
          enabled: true,
          drafts: {
            enabled: true,
            autosave: { enabled: false, intervalMs: 2000 },
          },
          maxPerDoc: false,
        },
        fields: [
          { name: "headline", type: "text", localized: true },
          {
            type: "group",
            label: "Display",
            fields: [{ name: "showtitle", type: "checkbox", localized: false }],
          },
        ],
      });
      const path = `singles/${slug}`;
      await by.ok(
        by.save(path, "en", {
          headline: "one",
          showtitle: true,
          status: "published",
        })
      );
      await by.ok(by.save(path, "fr", { headline: "un", status: "published" }));
      await by.ok(by.save(path, "fr", { headline: "deux", showtitle: false }));
      const discarded = await discard(by, path);
      expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
      expect(discarded.doc).toMatchObject({ discarded: ["showtitle"] });
      expect(await frenchDraft(path)).toMatchObject({
        headline: "deux",
        showtitle: true,
      });
      expect((await by.read(path, "en")).showtitle).toBe(true);
    });

    // A guard on the rule a publish of one language follows, beside the discard it needs: every
    // language taken down at once lets a hook's shared stamp be written, and the next publish of
    // French alone carries it, so it is asked as a publish of every language.
    it.each(HOLDERS)(
      "asks every language for the next publish of French alone after %s is taken down with a shared stamp",
      async what => {
        let path = "singles/discard_archive_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/discard_archive/entries?locale=en&fallback-locale=none",
              { title: "one", status: "published" }
            )
          );
          path = `collections/discard_archive/entries/${String(created.id)}`;
        }
        await by.ok(
          by.save(path, "en", {
            title: "one",
            sharedFlag: "live",
            status: "published",
          })
        );
        await by.ok(by.save(path, "fr", { title: "un", status: "published" }));
        await by.ok(by.save(path, "*", { status: "draft" }));
        const published = (locale: string) =>
          by.send("GET", `${path}?locale=${locale}&fallback-locale=none`);
        // The publish route asks the shared part, which French alone may not publish.
        const alone = await french.publish(path, { locales: ["fr"] });
        expect(alone.status, JSON.stringify(alone.json)).toBe(400);
        expect(JSON.stringify(alone.json)).toContain("VALIDATION_ERROR");
        expect(JSON.stringify(alone.json)).toContain("The shared part:");
        // A save naming French published answers, and puts nothing live: no language reads.
        const saved = await french.save(path, "fr", { status: "published" });
        expect(saved.status, JSON.stringify(saved.json)).toBe(200);
        for (const locale of ["en", "fr"]) {
          expect((await published(locale)).status).toBe(404);
        }
        // French counts as live now, so a publish of English alone is asked of every language.
        const englishAlone = await english.publish(path, { locales: ["en"] });
        expect(
          englishAlone.status,
          JSON.stringify(englishAlone.json)
        ).toBeGreaterThanOrEqual(400);
      }
    );

    // Broken by authorizing the discard as a read: it rewrites pending work, so it asks for the
    // update a save of that work asks for.
    it.each(HOLDERS)(
      "refuses a discard on %s to one who may not update it, and changes nothing",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { title: "deux", sharedFlag: "held" }));
        const refused = await discard(reader, path);
        expect(refused.status, JSON.stringify(refused.json)).toBe(403);
        expect(await frenchDraft(path)).toMatchObject({
          title: "deux",
          sharedFlag: "held",
        });
      }
    );

    // A shared change saved from English. Kept by part it waits in the one shared draft every
    // language shares, so French's discard takes it out too (as the editor's confirmation says),
    // and English's own text stays. Kept whole it waits in English's own pending change, which
    // French's discard never touches.
    it.each(HOLDERS)(
      "on %s, discards a shared change saved from English only where it waits in the shared part",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(
          by.save(path, "en", { title: "one, held", sharedFlag: "from en" })
        );
        await by.ok(by.save(path, "fr", { title: "deux" }));
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: perLanguageStorage ? ["sharedFlag"] : [],
          kept: [],
        });
        expect(await by.read(path, "en", "&status=all&draft=1")).toMatchObject({
          title: "one, held",
          sharedFlag: perLanguageStorage ? "live" : "from en",
        });
        expect(await frenchDraft(path)).toMatchObject({
          title: "deux",
          sharedFlag: "live",
        });
        expect(await by.read(path, "en")).toMatchObject({
          title: "one",
          sharedFlag: "live",
        });
      }
    );

    // Broken by laying the live list back whole, or by rewriting another language's draft: the
    // text English holds on a row stays English's while French's discard puts the row back.
    it.each(HOLDERS)(
      "keeps the text English holds on %s's list row when French's discard puts the list back",
      async what => {
        const path = await liveInBoth(what);
        const [row] = (await by.read(path, "en")).lines as Doc[];
        await by.ok(
          by.save(path, "en", {
            lines: [{ id: row?.id, caption: "line en, held", tone: "calm" }],
          })
        );
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: row?.id, caption: "ligne fr, held", tone: "loud" }],
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({ discarded: ["lines"] });
        const enLines = (await by.read(path, "en", "&status=all&draft=1"))
          .lines as Doc[];
        expect(enLines).toHaveLength(1);
        expect(enLines[0]).toMatchObject({
          id: row?.id,
          caption: "line en, held",
          tone: "calm",
        });
        const frLines = (await frenchDraft(path)).lines as Doc[];
        expect(frLines[0]).toMatchObject({
          id: row?.id,
          caption: "ligne fr, held",
          tone: "calm",
        });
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
