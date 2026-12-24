/**
 * A site restore keeps each language's waiting text whole in the document's history as it is
 * stored, the text it holds for a block that is no longer the one there included. A person is
 * shown of it what is laid on the block there, without what a rule of any field group keeps back;
 * an archive made with no person's limits holds all of it.
 *
 * In a list and in a field holding one block; the block it was written for still there, and
 * another one there.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { snapshotRedaction } from "../../data/archive/site/documents";
import { UNPLACED } from "../../i18n/shared-structure";

import { one, type Doc } from "./helpers/document-requests";
import { moveInVersion, storedVersion } from "./helpers/held-snapshots";
import { setAsideByARestore } from "./helpers/set-aside-by-a-restore";
import {
  FIRST,
  liveDocument,
  LOCALES,
  noteGroups,
  OTHERS,
  peopleOf,
  PLAIN,
  quote,
  QUOTE,
  requestsOf,
  waiting,
} from "./helpers/waiting-notes";

perLanguageStorageSuite();

const PAGES = "kept_whole_pages";
const FIELDS = ["items", "block"] as const;
const CASES = FIELDS.flatMap(field =>
  [false, true].map(replaced => ({
    field,
    replaced,
    how: replaced ? "another one there" : "still there",
  }))
);

describeEachDialect("a draft set aside by a site restore, whole", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    t = await createTestNextly({
      dialect,
      localization: { locales: [...LOCALES], defaultLocale: FIRST },
      fieldGroups: [
        ...noteGroups,
        defineFieldGroup({
          slug: "notes_tile",
          localized: true,
          fields: [text({ name: "words" }), text({ name: "note" })],
        }),
      ],
      collections: [
        defineCollection({
          slug: PAGES,
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({
              name: "items",
              components: [QUOTE, PLAIN],
              repeatable: true,
            }),
            fieldGroup({ name: "block", components: [QUOTE, PLAIN] }),
            // Offering no quote, its name open in both it offers.
            fieldGroup({ name: "plainer", components: [PLAIN, "notes_tile"] }),
          ],
        }),
      ],
    });
    await peopleOf(t, [PAGES]);
  }, 80_000);

  afterAll(async () => {
    await t?.destroy();
  });

  it.each(CASES)(
    "holds each language's text of the block in $field, $how",
    async ({ field, replaced }) => {
      const by = await requestsOf(t);
      const path = await liveDocument(by, { pages: PAGES });
      const held = (block: Doc | null): Doc => ({
        [field]: field === "items" ? (block === null ? [] : [block]) : block,
      });
      await by.maker.ok(by.maker.save(path, FIRST, held(quote(FIRST))));
      const id = one((await waiting(by.maker, path, FIRST))[field])?.id;
      for (const locale of OTHERS) {
        await by.maker.ok(by.maker.save(path, locale, held(quote(locale, id))));
      }
      if (replaced) {
        await by.maker.ok(by.maker.save(path, FIRST, held(null)));
        await by.maker.ok(
          by.maker.save(
            path,
            FIRST,
            held({ _componentType: PLAIN, id, words: "own" })
          )
        );
      }
      const kept = await setAsideByARestore(t, by, path, LOCALES);
      for (const locale of OTHERS) {
        const read = async (who: "maker" | "editor" | "writer") => {
          const version = await by[who].ok(
            by[who].send("GET", kept.get(locale)!)
          );
          return JSON.stringify((version.snapshot as Doc)[field]);
        };
        for (const who of ["maker", "editor", "writer"] as const) {
          const seen = await read(who);
          expect(seen.includes(`"words ${locale}"`), who).toBe(!replaced);
          // Kept under no id, one block's guarded text no longer tells whose it is.
          expect(seen.includes(`"kept back ${locale}"`), who).toBe(
            field === "items" && !replaced && who !== "writer"
          );
        }
        const archived = await storedVersion(t, kept.get(locale)!);
        const redact = snapshotRedaction({ overrideAccess: true });
        await redact(archived, "collection", PAGES);
        const whole = JSON.stringify(archived.snapshot[field]);
        expect(whole).toContain(`"words ${locale}"`);
        expect(whole).toContain(`"kept back ${locale}"`);
      }
    },
    60_000
  );

  // The version read where the field offers other field groups than the block's, its guarded name
  // open in each: as a field changed since reads it.
  it("shows nobody one block's guarded text where its field offers other field groups", async () => {
    const by = await requestsOf(t);
    const path = await liveDocument(by, { pages: PAGES });
    await by.maker.ok(by.maker.save(path, FIRST, { block: quote(FIRST) }));
    const id = one((await waiting(by.maker, path, FIRST)).block)?.id;
    for (const locale of OTHERS) {
      await by.maker.ok(
        by.maker.save(path, locale, { block: quote(locale, id) })
      );
    }
    const kept = await setAsideByARestore(t, by, path, LOCALES);
    for (const locale of OTHERS) {
      await moveInVersion(t, kept.get(locale)!, "block", "plainer");
      const read = async (who: "maker" | "editor" | "writer") => {
        const version = await by[who].ok(
          by[who].send("GET", kept.get(locale)!)
        );
        return JSON.stringify([
          (version.snapshot as Doc).plainer,
          version.withheld,
        ]);
      };
      for (const who of ["maker", "editor", "writer"] as const) {
        const shown = await read(who);
        expect(shown, who).toContain(`"words ${locale}"`);
        expect(shown, who).toContain("plainer.note");
        expect(shown, who).not.toContain("kept back");
        expect(shown, who).not.toContain(UNPLACED);
      }
    }
  }, 60_000);
});
