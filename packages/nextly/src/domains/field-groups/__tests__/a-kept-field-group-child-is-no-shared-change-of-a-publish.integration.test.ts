/**
 * Whether a save changes the shared part is judged on the field groups as the field-group save
 * stores them: a child its writer may not set is kept at its stored value, so sending it changed is
 * no shared change. A publisher allowed to publish English alone, saving the English title and
 * sending back a field-group instance with a shared child it may not set changed, is answered as a
 * publish of English is, its title written and the child kept, rather than refused as a publish of
 * the shared part while French and German are live. A shared value the save does write is still
 * refused to that publisher.
 *
 * Three languages, all live. Entries and Singles, on per-language storage, every installation's
 * layout, so each case is production-reachable.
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
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { documentRequests, one } from "./helpers/document-requests";

/** May publish English alone, and may not set the card's shared child anywhere. */
const EN_ONLY = "kp-en-only";
const MAKER = "kp-maker";
const LANGUAGES = ["en", "fr", "de"] as const;

/** The publish rule: the English-only publisher where every language a write involves is English. */
function publishRule(args: {
  user?: { id?: unknown } | null;
  locales?: readonly string[];
}): boolean {
  if (args.user?.id !== EN_ONLY) return true;
  const locales = args.locales ?? [];
  return locales.length > 0 && locales.every(locale => locale === "en");
}

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    text({ name: "code", localized: false }),
    fieldGroup({ name: "card", component: "kp_card" }),
  ],
  access: {
    read: () => true,
    update: () => true,
    publish: publishRule,
    unpublish: () => true,
  },
};
const HOLDERS = ["an entry", "a Single"] as const;
type Holder = (typeof HOLDERS)[number];
const CASES = ["kept", "written"] as const;
const singleOf = (kind: string) => `kp_home_${kind}`;

describe.each(getConfiguredTestDialects())(
  "a kept field-group child is no shared change of a publish (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let maker: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: [...LANGUAGES], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "kp_card",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({
                name: "shared",
                localized: false,
                access: {
                  update: ({ user }: { user?: { id?: unknown } | null }) =>
                    user?.id !== EN_ONLY,
                },
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "kp_pages",
            ...shape,
            access: { ...shape.access, create: () => true },
          }),
        ],
        singles: CASES.map(kind =>
          defineSingle({ slug: singleOf(kind), ...shape })
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      const slugs = ["kp_pages", ...CASES.map(singleOf)];
      await userWhoMay(t, EN_ONLY, "read", slugs);
      for (const action of ["update", "publish"]) {
        await grantTo(t, EN_ONLY, action, slugs);
      }
      await superAdminUser(t, MAKER);
      maker = await documentRequests(t, MAKER);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what`, live in English, French and German, its card's shared child and its code at "live". */
    async function liveEverywhere(what: Holder, kind: string) {
      let path = `singles/${singleOf(kind)}`;
      if (what === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/kp_pages/entries?locale=en", {
            title: "one",
            status: "published",
          })
        );
        path = `collections/kp_pages/entries/${String(created.id)}`;
      }
      await maker.ok(
        maker.save(path, "en", {
          title: "one",
          code: "live",
          card: { words: "first", shared: "live" },
          status: "published",
        })
      );
      const id = one((await maker.read(path, "en")).card)?.id;
      for (const locale of ["fr", "de"]) {
        await maker.ok(
          maker.save(path, locale, {
            title: locale,
            card: { id, words: `words ${locale}` },
            status: "published",
          })
        );
      }
      return path;
    }

    const sharedIn = async (path: string, locale: string) =>
      one((await maker.read(path, locale)).card)?.shared;

    it.each(HOLDERS)(
      "answers the English-only publisher's English publish of %s's title with a card child it may not set sent changed",
      async what => {
        const path = await liveEverywhere(what, "kept");
        const editor = await documentRequests(t, EN_ONLY);
        const stored = one((await editor.read(path, "en", "&draft=1")).card);
        const answer = await editor.save(path, "en", {
          title: "changed",
          card: { ...stored, shared: "new" },
          status: "published",
        });
        // The save keeps the child, so nothing shared changes: a publish of English alone.
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect((await maker.read(path, "en")).title).toBe("changed");
        for (const locale of LANGUAGES) {
          expect(await sharedIn(path, locale)).toBe("live");
        }
        expect((await maker.read(path, "fr")).title).toBe("fr");
      }
    );

    it.each(HOLDERS)(
      "control: refuses the English-only publisher's English publish of %s's shared code while French and German are live",
      async what => {
        const path = await liveEverywhere(what, "written");
        const editor = await documentRequests(t, EN_ONLY);
        const answer = await editor.save(path, "en", {
          title: "changed",
          code: "new",
          status: "published",
        });
        expect(
          answer.status,
          JSON.stringify(answer.json)
        ).toBeGreaterThanOrEqual(400);
        expect(JSON.stringify(answer.json)).toContain("FORBIDDEN");
        for (const locale of LANGUAGES) {
          expect((await maker.read(path, locale)).code).toBe("live");
        }
        expect((await maker.read(path, "en")).title).toBe("one");
      }
    );
  }
);
