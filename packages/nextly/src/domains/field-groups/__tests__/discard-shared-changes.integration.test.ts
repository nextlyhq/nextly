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
  group,
  repeater,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  seedBuilderCollection,
  seedBuilderSingle,
} from "../../../plugins/__tests__/seed-builder-entity";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "discard-maker";
/** Holds update and publish, under a rule passing a publish of French alone. */
const FRENCH_PUBLISHER = "discard-french-publisher";
/** Holds update and publish, under a rule passing a publish of English alone. */
const ENGLISH_PUBLISHER = "discard-english-publisher";
/** May read the documents, and neither update nor publish them. */
const READER = "discard-reader";
/** May update the documents, and not read them. */
const UNREADER = "discard-unreader";
/** May update French alone, under the update rule of the collection keeping its editors to it. */
const FRENCH_EDITOR = "discard-french-editor";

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
    const SINGLES = 14;
    const LOCKED_SINGLES = 4;
    let lockedSingles = 0;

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
    // Rules reading a sibling: the shared flag refuses a change while the title reads "locked",
    // and a row's tone a change while its caption does, to all but the maker.
    const lockedShape = {
      ...shape,
      fields: [
        text({ name: "title" }),
        text({
          name: "sharedFlag",
          localized: false,
          access: {
            update: ({ data }: { data?: Record<string, unknown> }) =>
              data?.title !== "locked",
          },
        }),
        repeater({
          name: "lines",
          fields: [
            text({ name: "caption" }),
            text({
              name: "tone",
              localized: false,
              access: {
                update: ({
                  data,
                  user,
                }: {
                  data?: Record<string, unknown>;
                  user?: unknown;
                }) =>
                  (user as { id?: unknown } | undefined)?.id === MAKER ||
                  data?.caption !== "locked",
              },
            }),
          ],
        }),
      ],
    };
    // A group holding a field group inline, whose shared seal the French publisher may not change.
    const badgedShape = {
      ...shape,
      fields: [
        text({ name: "title" }),
        text({ name: "sharedFlag", localized: false }),
        group({
          name: "frame",
          fields: [fieldGroup({ name: "badge", component: "discard_badge" })],
        }),
      ],
    };
    // A shared field the French publisher may not read.
    const hiddenShape = {
      ...shape,
      fields: [
        ...shape.fields,
        text({
          name: "secretFlag",
          localized: false,
          access: {
            read: ({ user }: { user?: unknown }) =>
              (user as { id?: unknown } | undefined)?.id !== FRENCH_PUBLISHER,
          },
        }),
      ],
    };
    // Its editors may update French alone.
    const frenchEditing = {
      ...access,
      update: ({
        user,
        locales,
      }: {
        user?: unknown;
        locales?: readonly string[];
      }) =>
        (user as { id?: unknown } | undefined)?.id !== FRENCH_EDITOR ||
        ((locales ?? []).length > 0 &&
          (locales ?? []).every(locale => locale === "fr")),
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
          defineFieldGroup({
            slug: "discard_badge",
            fields: [
              text({
                name: "seal",
                localized: false,
                access: {
                  update: ({ user }: { user?: unknown }) =>
                    (user as { id?: unknown } | undefined)?.id !==
                    FRENCH_PUBLISHER,
                },
              }),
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
          defineCollection({
            slug: "discard_locked",
            ...lockedShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "discard_hidden",
            ...hiddenShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "discard_badged",
            ...badgedShape,
            access: { create: () => true, ...access },
          }),
          defineCollection({
            slug: "discard_french_editing",
            ...shape,
            access: { create: () => true, ...frenchEditing },
          }),
          // No languages: nothing shared with another language.
          defineCollection({
            slug: "discard_unlocalized",
            status: true,
            versions: { drafts: true },
            fields: [text({ name: "body" })],
            access: { create: () => true, ...access },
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
          ...Array.from({ length: LOCKED_SINGLES }, (_, n) =>
            defineSingle({
              slug: `discard_locked_home_${n + 1}`,
              ...lockedShape,
              access,
            })
          ),
          defineSingle({
            slug: "discard_french_editing_home",
            ...shape,
            access: frenchEditing,
          }),
          defineSingle({
            slug: "discard_hidden_home",
            ...hiddenShape,
            access,
          }),
          defineSingle({
            slug: "discard_badged_home",
            ...badgedShape,
            access,
          }),
          // Its update rule answers a filter, which a Single's rule may not.
          defineSingle({
            slug: "discard_filtered_home",
            ...shape,
            access: {
              ...access,
              update: () =>
                ({ sharedFlag: { equals: "live" } }) as unknown as boolean,
            },
          }),
          defineSingle({
            slug: "discard_unlocalized_home",
            status: true,
            versions: { drafts: true },
            fields: [text({ name: "body" })],
            access,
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
        "discard_locked",
        "discard_hidden",
        "discard_french_editing",
        "discard_unlocalized",
        "discard_unlocalized_home",
        "discard_french_editing_home",
        "discard_hidden_home",
        "discard_badged",
        "discard_badged_home",
        "discard_filtered_home",
        ...Array.from({ length: SINGLES }, (_, n) => `discard_home_${n + 1}`),
        ...Array.from(
          { length: LOCKED_SINGLES },
          (_, n) => `discard_locked_home_${n + 1}`
        ),
      ];
      await userWhoMay(t, READER, "read", slugs);
      await userWhoMay(t, UNREADER, "update", slugs);
      await userWhoMay(t, FRENCH_EDITOR, "read", slugs);
      await grantTo(t, FRENCH_EDITOR, "update", slugs);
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

    /** The working drafts of the document at `path` kept under `locale` (null: the shared part). */
    async function draftRows(path: string, locale: string | null) {
      const [, slug, , entryId] = path.split("/");
      const rows = await t.adapter.select<{
        scopeSlug: string;
        entryId: string;
        locale: string | null;
        versionNo: number | null;
        snapshot: unknown;
      }>("nextly_versions", {});
      return rows.filter(
        row =>
          row.versionNo === null &&
          row.locale === locale &&
          row.scopeSlug === slug &&
          (entryId === undefined || String(row.entryId) === entryId)
      );
    }

    /**
     * A document of `collection` (an entry) or the Single at `single`, live in English and French
     * with `values` (English) and `french` (French) saved as each language's publish.
     */
    async function publishedIn(
      what: Holder,
      at: { collection: string; single: string },
      values: Doc,
      french: (english: Doc) => Doc
    ): Promise<string> {
      let path = `singles/${at.single}`;
      if (what === "an entry") {
        const created = await by.ok(
          by.send(
            "POST",
            `collections/${at.collection}/entries?locale=en&fallback-locale=none`,
            { ...values, status: "published" }
          )
        );
        path = `collections/${at.collection}/entries/${String(created.id)}`;
      } else {
        await by.ok(by.save(path, "en", { ...values, status: "published" }));
      }
      const english = await by.read(path, "en");
      await by.ok(
        by.save(path, "fr", { ...french(english), status: "published" })
      );
      return path;
    }

    /** A document of the collection and Singles whose rules read a sibling, live in both. */
    const lockedLive = (what: Holder, french: Partial<Doc> = {}) =>
      publishedIn(
        what,
        {
          collection: "discard_locked",
          single:
            what === "the Single"
              ? `discard_locked_home_${++lockedSingles}`
              : "",
        },
        {
          title: "one",
          sharedFlag: "live",
          lines: [{ caption: "line en", tone: "calm" }],
        },
        english => {
          const [row] = english.lines as Doc[];
          return {
            title: "un",
            lines: [{ id: row?.id, caption: "ligne fr", tone: "calm" }],
            ...french,
          };
        }
      );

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
        // Kept by part, the shared part's draft is gone, nothing being left in it; French's own
        // draft stays.
        if (perLanguageStorage) {
          expect(await draftRows(path, null)).toEqual([]);
          expect(await draftRows(path, "fr")).toHaveLength(1);
        }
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

    /** The seal of the badge held inline in `frame`, whether the read gives it alone or in a list. */
    const sealOf = (document: Doc) =>
      one((document.frame as Doc | undefined)?.badge)?.seal;

    /** `frame` with its inline badge's seal set to `seal`, the badge in the shape it was read in. */
    const frameWithSeal = (frame: Doc, seal: string): Doc => {
      const badge = frame.badge;
      return {
        ...frame,
        badge: Array.isArray(badge)
          ? [{ ...(badge[0] as Doc), seal }]
          : { ...(badge as Doc), seal },
      };
    };

    // Broken by judging the entity's own field rules alone: a field group's own rule on a child
    // of an instance held inline in a group is never asked, and the discard puts back a value the
    // person may not change.
    it.each(HOLDERS)(
      "keeps on %s a field group's shared child held inline that the discarding person may not change",
      async what => {
        const path = await publishedIn(
          what,
          { collection: "discard_badged", single: "discard_badged_home" },
          {
            title: "one",
            sharedFlag: "live",
            frame: { badge: { seal: "live" } },
          },
          () => ({ title: "un" })
        );
        const frame = (await by.read(path, "fr")).frame as Doc;
        expect(sealOf({ frame })).toBe("live");
        await by.ok(
          by.save(path, "fr", {
            sharedFlag: "held",
            frame: frameWithSeal(frame, "held"),
          })
        );

        const kept = await discard(french, path);
        expect(kept.status, JSON.stringify(kept.json)).toBe(200);
        expect(kept.doc).toMatchObject({
          discarded: ["sharedFlag"],
          kept: [{ field: "frame", reason: "may-not-write" }],
        });
        expect(sealOf(await frenchDraft(path))).toBe("held");

        // One the field group's rule lets change the seal has it put back.
        const put = await discard(english, path);
        expect(put.status, JSON.stringify(put.json)).toBe(200);
        expect(put.doc).toMatchObject({ discarded: ["frame"], kept: [] });
        expect(sealOf(await frenchDraft(path))).toBe("live");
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

    // A guard on the rule a publish of one language follows, and on what the discard can and can't
    // lift: every language taken down at once lets a hook's shared stamp be written live, which no
    // discard reaches, and the next publish of French alone carries it, so it is asked as a publish
    // of every language.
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
        // The take-down wrote its stamp live, so no pending work holds it: a discard finds nothing
        // to put back, and French alone stays a publish of the shared part.
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({ discarded: [], kept: [] });
        expect(await by.read(path, "en", "&status=all")).toMatchObject({
          sharedFlag: "archived",
        });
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

    let builders = 0;
    /**
     * A Schema Builder collection, whose stored fields leave out the system `title` and `slug` its
     * rows carry, and one of its entries live in English and French.
     */
    async function builderEntryLive(): Promise<string> {
      const slug = `discard_builder_${perLanguageStorage ? "parts" : "whole"}_${++builders}`;
      await seedBuilderCollection(t.adapter, {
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
          { name: "flag", type: "text", localized: false },
        ],
      });
      const created = await by.ok(
        by.send(
          "POST",
          `collections/${slug}/entries?locale=en&fallback-locale=none`,
          { title: "one", headline: "one", flag: "live", status: "published" }
        )
      );
      const path = `collections/${slug}/entries/${String(created.id)}`;
      await by.ok(by.save(path, "fr", { headline: "un", status: "published" }));
      return path;
    }

    // Broken by judging the discard on the stored fields alone, which leave out the system
    // `title` and `slug`: a pending change holding only the title discarded nothing, so the title
    // went on with French's publish.
    it("discards a held system title of an entry whose stored fields leave it out", async () => {
      const path = await builderEntryLive();
      await by.ok(by.save(path, "fr", { headline: "deux", title: "Titre" }));
      const discarded = await discard(by, path);
      expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
      expect(discarded.doc).toMatchObject({ discarded: ["title"], kept: [] });
      expect(await frenchDraft(path)).toMatchObject({
        headline: "deux",
        title: "one",
      });
      await by.ok(by.save(path, "fr", { status: "published" }));
      expect(await by.read(path, "en")).toMatchObject({ title: "one" });
      expect(await by.read(path, "fr")).toMatchObject({
        title: "one",
        headline: "deux",
      });
    });

    // Broken as above: kept by part, a held system `slug` beside a shared value went with the
    // shared part's draft unjudged once that value was put back; kept whole, it stayed held.
    it("discards a held system slug of an entry with the shared value beside it", async () => {
      const path = await builderEntryLive();
      const { slug } = await by.read(path, "en");
      await by.ok(by.save(path, "fr", { slug: "un-autre", flag: "held" }));
      const discarded = await discard(by, path);
      expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
      expect([...((discarded.doc.discarded as string[]) ?? [])].sort()).toEqual(
        ["flag", "slug"]
      );
      expect(discarded.doc.kept).toEqual([]);
      if (perLanguageStorage) expect(await draftRows(path, null)).toEqual([]);
      expect(await frenchDraft(path)).toMatchObject({ slug, flag: "live" });
    });

    // Broken by laying the language's held text alone on the live rows: a row French took out came
    // back with no caption, and French's publish wrote that over its live one.
    it.each(HOLDERS)(
      "brings back a row French took out of %s's list with French's live text",
      async what => {
        const path = await publishedIn(
          what,
          {
            collection: "discard_pages",
            single: what === "the Single" ? `discard_home_${++singles}` : "",
          },
          {
            title: "one",
            sharedFlag: "live",
            lines: [
              { caption: "a", tone: "calm" },
              { caption: "b", tone: "calm" },
            ],
          },
          english => {
            const [r1, r2] = english.lines as Doc[];
            return {
              title: "un",
              lines: [
                { id: r1?.id, caption: "a fr", tone: "calm" },
                { id: r2?.id, caption: "b fr", tone: "calm" },
              ],
            };
          }
        );
        const [r1, r2] = (await by.read(path, "fr")).lines as Doc[];
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: r1?.id, caption: "a fr", tone: "calm" }],
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.doc).toMatchObject({ discarded: ["lines"] });
        const published = await french.save(path, "fr", {
          status: "published",
        });
        expect(published.status, JSON.stringify(published.json)).toBeLessThan(
          300
        );
        const lines = (await by.read(path, "fr")).lines as Doc[];
        expect(lines.map(row => [row.id, row.caption])).toEqual([
          [r1?.id, "a fr"],
          [r2?.id, "b fr"],
        ]);
      }
    );

    // Broken by judging the shared draft alone: a rule reading the language's held title saw none,
    // and the shared value was put back past it.
    it.each(HOLDERS)(
      "keeps on %s a shared value whose rule refuses it beside French's held title",
      async what => {
        const path = await lockedLive(what);
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        await by.ok(by.save(path, "fr", { title: "locked" }));
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: [],
          kept: [{ field: "sharedFlag", reason: "may-not-write" }],
        });
        expect(await frenchDraft(path)).toMatchObject({
          title: "locked",
          sharedFlag: "held",
        });
      }
    );

    // Broken by judging the live list whole: its live caption, which the discard does not keep,
    // refused a tone the saved row's caption allows.
    it.each(HOLDERS)(
      "puts back %s's list where its rule allows the caption the discard keeps",
      async what => {
        const path = await lockedLive(what);
        const [row] = (await frenchDraft(path)).lines as Doc[];
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: row?.id, caption: "locked", tone: "calm" }],
            status: "published",
          })
        );
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: row?.id, caption: "open", tone: "loud" }],
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({ discarded: ["lines"], kept: [] });
        expect(((await frenchDraft(path)).lines as Doc[])[0]).toMatchObject({
          caption: "open",
          tone: "calm",
        });
      }
    );

    // Broken as above, the other way: the live caption allowed a tone the saved row's caption
    // refuses, and the discard wrote it.
    it.each(HOLDERS)(
      "keeps %s's list where its rule refuses the caption the discard keeps",
      async what => {
        const path = await lockedLive(what);
        const [row] = (await frenchDraft(path)).lines as Doc[];
        // Set by the maker, whom the rule does not ask.
        await by.ok(
          by.save(path, "fr", {
            lines: [{ id: row?.id, caption: "locked", tone: "loud" }],
          })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: [],
          kept: [{ field: "lines", reason: "may-not-write" }],
        });
        expect(((await frenchDraft(path)).lines as Doc[])[0]).toMatchObject({
          caption: "locked",
          tone: "loud",
        });
      }
    );

    // Broken by answering a document with no languages as one with nothing to discard.
    it.each(HOLDERS)(
      "refuses a discard on %s that has no languages",
      async what => {
        const path =
          what === "an entry"
            ? `collections/discard_unlocalized/entries/${String(
                (
                  await by.ok(
                    by.send("POST", "collections/discard_unlocalized/entries", {
                      title: "one",
                      body: "live",
                      status: "published",
                    })
                  )
                ).id
              )}`
            : "singles/discard_unlocalized_home";
        if (what === "the Single") {
          await by.ok(
            by.send("PATCH", path, {
              body: "live",
              status: "published",
              _overwrite: true,
            })
          );
        }
        const refused = await discard(french, path);
        expect(refused.status, JSON.stringify(refused.json)).toBe(409);
      }
    );

    // Broken by writing pending work without the version it was read at: the discard would replace
    // a change saved since, unasked.
    it.each(HOLDERS)(
      "refuses a discard on %s that names no version, or a stale one",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        const at = `${path}/versions/working-draft/shared-changes?locale=fr&fallback-locale=none`;
        const unversioned = await french.send("DELETE", at);
        expect(unversioned.status, JSON.stringify(unversioned.json)).toBe(428);
        const read = (await frenchDraft(path))._rev as string;
        await by.ok(by.save(path, "fr", { sharedFlag: "held again" }));
        const stale = await french.send(
          "DELETE",
          `${at}&_rev=${encodeURIComponent(read)}`
        );
        expect(stale.status, JSON.stringify(stale.json)).toBe(409);
        expect(await frenchDraft(path)).toMatchObject({
          sharedFlag: "held again",
        });
      }
    );

    // Broken by asking the update rule in the language of the read rather than the discard's.
    it.each(HOLDERS)(
      "refuses a discard of English's shared changes on %s to one who may update French alone",
      async what => {
        const path = await publishedIn(
          what,
          {
            collection: "discard_french_editing",
            single: "discard_french_editing_home",
          },
          {
            title: "one",
            sharedFlag: "live",
            lines: [{ caption: "line en", tone: "calm" }],
          },
          () => ({ title: "un" })
        );
        await by.ok(by.save(path, "en", { sharedFlag: "held" }));
        const editor = await documentRequests(t, FRENCH_EDITOR);
        const inEnglish = await editor.send(
          "DELETE",
          `${path}/versions/working-draft/shared-changes?locale=en&fallback-locale=none&_overwrite=true`
        );
        expect(inEnglish.status, JSON.stringify(inEnglish.json)).toBe(403);
        expect(await by.read(path, "en", "&status=all&draft=1")).toMatchObject({
          sharedFlag: "held",
        });
        expect((await discard(editor, path)).status).toBe(200);
      }
    );

    // Broken by authorizing a key by its owner's grants alone: a key that may only read may not
    // discard.
    it.each(HOLDERS)(
      "refuses a discard on %s to a key that may only read",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        const readOnly = await documentRequests(
          t,
          FRENCH_PUBLISHER,
          "read-only"
        );
        const refused = await discard(readOnly, path);
        expect(refused.status, JSON.stringify(refused.json)).toBe(403);
        expect(await frenchDraft(path)).toMatchObject({ sharedFlag: "held" });
      }
    );

    // Broken by telling one who may not read the document that it exists.
    it.each(HOLDERS)(
      "answers a discard on %s the caller may not read as missing",
      async what => {
        const path = await liveInBoth(what);
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        const unreader = await documentRequests(t, UNREADER);
        const refused = await discard(unreader, path);
        expect(refused.status, JSON.stringify(refused.json)).toBe(404);
        expect(await frenchDraft(path)).toMatchObject({ sharedFlag: "held" });
      }
    );

    // Broken by naming a field the caller may not read: it is counted, never named.
    it.each(HOLDERS)(
      "counts a field discarded on %s the caller may not read, and names it nowhere",
      async what => {
        const path = await publishedIn(
          what,
          { collection: "discard_hidden", single: "discard_hidden_home" },
          {
            title: "one",
            sharedFlag: "live",
            secretFlag: "live",
            lines: [{ caption: "line en", tone: "calm" }],
          },
          () => ({ title: "un" })
        );
        await by.ok(
          by.save(path, "fr", { sharedFlag: "held", secretFlag: "held" })
        );
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        expect(discarded.doc).toMatchObject({
          discarded: ["sharedFlag"],
          kept: [],
          hiddenDiscarded: 1,
        });
        expect(JSON.stringify(discarded.json)).not.toContain("secretFlag");
      }
    );

    // A Single is one document: its rule may answer only true or false, so one answering a filter
    // refuses the discard, as it refuses any write of the Single.
    it("refuses a discard on a Single whose update rule answers a filter", async () => {
      const path = "singles/discard_filtered_home";
      await by.ok(
        by.save(path, "en", {
          title: "one",
          sharedFlag: "live",
          status: "published",
        })
      );
      await by.ok(by.save(path, "fr", { title: "un", status: "published" }));
      await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
      const refused = await discard(french, path);
      expect(refused.status, JSON.stringify(refused.json)).toBe(403);
      expect(await frenchDraft(path)).toMatchObject({ sharedFlag: "held" });
    });

    // The shared part shows in every language, so kept by part a value put back is asked of every
    // language's rules: refused where another language's document refuses it, though French's
    // allows it. Broken by judging the discarding language alone. Kept whole, French's own change is
    // the one document, and English's title is no part of it.
    it.each(HOLDERS)(
      "asks every language's rules about a shared value %s puts back, kept by part",
      async what => {
        const path = await lockedLive(what);
        // English's title reads "locked" live; French's does not.
        await by.ok(
          by.save(path, "en", { title: "locked", status: "published" })
        );
        await by.ok(by.save(path, "fr", { sharedFlag: "held" }));
        const discarded = await discard(french, path);
        expect(discarded.status, JSON.stringify(discarded.json)).toBe(200);
        if (perLanguageStorage) {
          expect(discarded.doc).toMatchObject({
            discarded: [],
            kept: [{ field: "sharedFlag", reason: "may-not-write" }],
          });
          expect(await frenchDraft(path)).toMatchObject({
            sharedFlag: "held",
          });
        } else {
          expect(discarded.doc).toMatchObject({
            discarded: ["sharedFlag"],
            kept: [],
          });
          expect(await frenchDraft(path)).toMatchObject({
            sharedFlag: "live",
          });
        }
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
