/**
 * A save keeps a field-group child its writer may not set at its stored value, and writes the rest:
 * the field-group save keeps it, as it keeps every denied child of an instance stored in a table of
 * its own. A kept value is no change, so the other languages that show the shared part are not
 * asked about it: a writer whose rule refuses a shared child, sending the instance back with that
 * child changed and the status published, is answered as the same save is with no other language
 * live, its own change written and the child left as stored. A change the save does write is still
 * asked of every other language.
 *
 * Three languages, French and German live as well as English. Entries and Singles, on
 * per-language storage, every installation's layout, so each case is production-reachable.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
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

/** Refused the shared child everywhere; refused it in German alone; allowed it everywhere. */
const REFUSED = "kc-refused";
const NOT_GERMAN = "kc-not-german";
const EVERYWHERE = "kc-everywhere";
const MAKER = "kc-maker";
const WRITERS = [REFUSED, NOT_GERMAN, EVERYWHERE] as const;

const sharedRule = ({
  user,
  locale,
}: {
  user?: { id?: string } | null;
  locale?: string;
}) => user?.id !== REFUSED && (user?.id !== NOT_GERMAN || locale !== "de");

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "card", component: "kc_card" }),
  ],
};
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (writer: string) => `kc_home_${writer.slice(3)}`;

describe.each(getConfiguredTestDialects())(
  "a field-group child the save keeps is no change elsewhere (%s, per-language storage, production-reachable)",
  dialect => {
    let t: TestNextly;
    let maker: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage: true,
        localization: { locales: ["en", "fr", "de"], defaultLocale: "en" },
        fieldGroups: [
          defineFieldGroup({
            slug: "kc_card",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({
                name: "shared",
                localized: false,
                access: { create: sharedRule, update: sharedRule },
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "kc_pages",
            ...shape,
            access: {
              create: () => true,
              read: () => true,
              update: () => true,
            },
          }),
        ],
        singles: WRITERS.map(writer =>
          defineSingle({ slug: singleOf(writer), ...shape })
        ),
      });
      expect(t.adapter.dialect).toBe(dialect);
      for (const person of [...WRITERS, MAKER]) {
        await superAdminUser(t, person);
      }
      maker = await documentRequests(t, MAKER);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** `what`, live in English, French and German, its card's shared child at "live". */
    async function liveEverywhere(
      what: (typeof HOLDERS)[number],
      writer: string
    ) {
      let path = `singles/${singleOf(writer)}`;
      if (what === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/kc_pages/entries?locale=en", {
            title: "one",
            status: "published",
          })
        );
        path = `collections/kc_pages/entries/${String(created.id)}`;
      }
      await maker.ok(
        maker.save(path, "en", {
          title: "one",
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

    it.each(HOLDERS.flatMap(what => WRITERS.map(writer => ({ what, writer }))))(
      "answers $writer's English save of $what's card with the shared child changed",
      async ({ what, writer }) => {
        const path = await liveEverywhere(what, writer);
        const editor = await documentRequests(t, writer);
        const stored = one((await editor.read(path, "en", "&draft=1")).card);
        const answer = await editor.save(path, "en", {
          title: "changed",
          card: { ...stored, shared: "new" },
          status: "published",
        });
        if (writer === NOT_GERMAN) {
          // The change is written, so German is asked, and its rule refuses.
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          expect(JSON.stringify(answer.json)).toContain("card.shared");
        } else {
          // REFUSED: the save keeps the child, so nothing shared changes and nobody else is
          // asked. EVERYWHERE: allowed in every language.
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect((await maker.read(path, "en")).title).toBe("changed");
        }
        const shared = writer === EVERYWHERE ? "new" : "live";
        for (const locale of ["en", "fr", "de"]) {
          expect(await sharedIn(path, locale)).toBe(shared);
        }
      }
    );
  }
);
