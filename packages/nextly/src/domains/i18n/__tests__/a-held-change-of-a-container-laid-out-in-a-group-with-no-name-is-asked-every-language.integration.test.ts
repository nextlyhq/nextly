/**
 * A container laid out in a group with no name is stored whole on the shared row: its text is
 * every language's. A French change of it held as a draft, then put live by a French publish,
 * changes what English and German show, so each other live language's rules are asked of it with
 * its text, as of any shared change. The held change is stored as it was before this judgement
 * read the container whole: the French part holds the container, and that draft reads, shows and
 * publishes as it did.
 *
 * The collection is a site's own plain object, which may hold a group with no name (a definition
 * through `defineCollection` refuses one); the text sits in a field group defined in code, whose
 * rule refuses one editor wherever English is asked. Three languages, all live, per-language
 * storage, every installation's layout: production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  grantTo,
  superAdminUser,
  userWhoMay,
} from "../../../__tests__/fixtures/permission-holders";
import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import { defineFieldGroup, fieldGroup, group, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import {
  documentRequests,
  one,
} from "../../field-groups/__tests__/helpers/document-requests";
import { VersionsRepository } from "../../versions/versions-repository";

perLanguageStorageSuite();

/** May publish every language; its caption rule refuses wherever English is asked. */
const NOT_ENGLISH = "hwc-not-english";
/** May change the caption and publish in every language. */
const EVERYWHERE = "hwc-everywhere";
const MAKER = "hwc-maker";
const SLUG = "hwc_pages";
const LANGUAGES = ["en", "fr", "de"] as const;

const captionRule = ({
  user,
  locale,
  locales,
}: {
  user?: { id?: unknown } | null;
  locale?: string;
  locales?: readonly string[];
}) =>
  user?.id !== NOT_ENGLISH ||
  (locale !== "en" && !(locales ?? []).includes("en"));

const card = defineFieldGroup({
  slug: "hwc_card",
  fields: [text({ name: "caption", access: { update: captionRule } })],
});

/** Written as a plain object, as a site's own may be, to hold a group with no name. */
const PAGES = {
  slug: SLUG,
  localized: true,
  status: true,
  versions: { drafts: true },
  access: {
    read: () => true,
    update: () => true,
    create: () => true,
    publish: () => true,
    unpublish: () => true,
  },
  fields: [
    text({ name: "title" }),
    {
      type: "group",
      fields: [
        group({
          name: "slides",
          fields: [fieldGroup({ name: "card", component: "hwc_card" })],
        }),
      ],
    },
  ],
};

describe.each(getConfiguredTestDialects())(
  "a held change of a container laid out in a group with no name is asked every language (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let maker: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: [...LANGUAGES], defaultLocale: "en" },
        fieldGroups: [card],
        collections: [PAGES as never],
      });
      expect(t.adapter.dialect).toBe(dialect);
      for (const person of [NOT_ENGLISH, EVERYWHERE]) {
        await userWhoMay(t, person, "read", [SLUG]);
        for (const action of ["update", "publish"]) {
          await grantTo(t, person, action, [SLUG]);
        }
      }
      await superAdminUser(t, MAKER);
      maker = await documentRequests(t, MAKER);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A page live in every language, its caption "old". */
    async function liveEverywhere(): Promise<{ path: string; id: string }> {
      const created = await maker.ok(
        maker.send("POST", `collections/${SLUG}/entries?locale=en`, {
          title: "one",
          slides: { card: { caption: "old" } },
          status: "published",
        })
      );
      const path = `collections/${SLUG}/entries/${String(created.id)}`;
      for (const locale of ["fr", "de"]) {
        await maker.ok(
          maker.save(path, locale, { title: locale, status: "published" })
        );
      }
      return { path, id: String(created.id) };
    }

    /** The caption a reader of `locale` sees live. */
    async function captionIn(path: string, locale: string) {
      const slides = (await maker.read(path, locale)).slides as
        | Record<string, unknown>
        | undefined;
      return (one(slides?.card) as Record<string, unknown> | undefined)
        ?.caption;
    }

    /** The working drafts the page holds, by the slot each is kept in, the container alone. */
    async function heldSlides(id: string) {
      const rows = await new VersionsRepository(t.adapter).findAllWorkingDrafts(
        {
          scopeKind: "collection",
          scopeSlug: SLUG,
          entryId: id,
        }
      );
      return Object.fromEntries(
        rows.map(row => {
          const snapshot = (
            typeof row.snapshot === "string"
              ? JSON.parse(row.snapshot)
              : row.snapshot
          ) as Record<string, unknown>;
          return [String(row.locale), snapshot.slides];
        })
      );
    }

    // SQLite reads such a container back as JSON text, which the first publish of another
    // language validates as text and refuses: a known gap, which fails closed. The held change
    // is asked of every language on the dialects that publish the page in every language.
    it.runIf(dialect === "sqlite")(
      "refuses the first French publish of the page on SQLite, the container read as text",
      async () => {
        const created = await maker.ok(
          maker.send("POST", `collections/${SLUG}/entries?locale=en`, {
            title: "one",
            slides: { card: { caption: "old" } },
            status: "published",
          })
        );
        const path = `collections/${SLUG}/entries/${String(created.id)}`;
        const answer = await maker.save(path, "fr", {
          title: "fr",
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain(
          "slides must be an object"
        );
      }
    );

    it.skipIf(dialect === "sqlite").each([NOT_ENGLISH, EVERYWHERE])(
      "asks every live language of %s's French held change of the caption when French publishes it",
      async who => {
        const { path, id } = await liveEverywhere();
        const editor = await documentRequests(t, who);
        const held = await editor.save(path, "fr", {
          slides: { card: { caption: "new" } },
        });
        expect(held.status, JSON.stringify(held.json)).toBeLessThan(300);
        // Held: nothing changed live.
        for (const locale of LANGUAGES) {
          expect(await captionIn(path, locale)).toBe("old");
        }
        // Stored exactly as before this judgement read the container whole: its structure in
        // the shared part, its text in the French part.
        expect(await heldSlides(id)).toEqual({
          null: { card: {} },
          fr: { card: { caption: "new" } },
        });
        // And it reads back as the French pending change.
        const draft = (await maker.read(path, "fr", "&status=all&draft=1"))
          .slides as Record<string, unknown>;
        expect((one(draft.card) as Record<string, unknown>).caption).toBe(
          "new"
        );

        const answer = await editor.save(path, "fr", { status: "published" });
        if (who === NOT_ENGLISH) {
          // English shows the change, and English's rule refuses it.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("slides.card.caption");
          for (const locale of LANGUAGES) {
            expect(await captionIn(path, locale)).toBe("old");
          }
          return;
        }
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        for (const locale of LANGUAGES) {
          expect(await captionIn(path, locale)).toBe("new");
        }
      }
    );
  }
);
