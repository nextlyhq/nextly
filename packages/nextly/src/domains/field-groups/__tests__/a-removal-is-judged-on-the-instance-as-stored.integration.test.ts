/**
 * Whether an update may take a field-group instance away is judged by its update rules on the
 * instance as it is stored, empty values included: a rule that reads an empty sibling reads it as
 * it is.
 *
 * The card's `guard` may be changed by the writer only while its `settings.flag` is not empty.
 * With the flag empty, a clear of the card, or another kind put in its place, would take a guard
 * the writer may not change away, so the card stays; with the flag set, the writer may change the
 * guard, and the card goes. Asked of a card held inline in a named group and of one stored in its
 * own table, through a save that goes live; each language's document read after it. Three
 * languages, entries and Singles, in both storage layouts.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  group,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "ras-maker";
const WRITER = "ras-writer";
const LOCALES = ["en", "fr", "de"] as const;

const card = defineFieldGroup({
  slug: "ras_card",
  fields: [
    text({ name: "words" }),
    text({
      name: "guard",
      localized: false,
      access: {
        // The writer may change the guard only while the card's flag is set.
        update: ({
          user,
          data,
        }: {
          user?: { id?: string } | null;
          data?: Record<string, unknown>;
        }) =>
          user?.id !== WRITER ||
          (data?.settings as Record<string, unknown> | undefined)?.flag !==
            null,
      },
    }),
    group({
      name: "settings",
      localized: false,
      fields: [text({ name: "flag", localized: false })],
    }),
  ],
});
// The second kind, which may take the card's place.
const tile = defineFieldGroup({
  slug: "ras_tile",
  fields: [text({ name: "words" })],
});

const lead = (name: string) =>
  fieldGroup({ name, components: ["ras_card", "ras_tile"] });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    // Held inline, in a container every language shares.
    group({ name: "box", localized: false, fields: [lead("lead")] }),
    // Stored in its own table.
    lead("own"),
  ],
};

const PLACES = ["held inline", "in its own table"] as const;
type Place = (typeof PLACES)[number];
const TAKES = ["cleared", "replaced by another kind"] as const;
const FLAGS = ["empty", "set"] as const;
const HOLDERS = ["an entry", "a Single"] as const;
const CASES = PLACES.flatMap(place =>
  TAKES.flatMap(take => FLAGS.map(flag => ({ place, take, flag })))
);
const singleOf = (n: number) => `ras_home_${String(n)}`;

describeEachDialectAndStorage(
  "a removal is judged on the instance as stored",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [card, tile],
        collections: [defineCollection({ slug: "ras_pages", ...shape })],
        singles: CASES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The document's content with `value` where the place holds the card. */
    const at = (place: Place, value: unknown): Doc =>
      place === "held inline" ? { box: { lead: value } } : { own: value };
    /** The instance where the card stands, as a language reads it. */
    const where = (place: Place, read: Doc) =>
      one(place === "held inline" ? (read.box as Doc | null)?.lead : read.own);

    it.each(
      HOLDERS.flatMap(holder => CASES.map((c, n) => ({ holder, ...c, n })))
    )(
      "a card $place $take, its flag $flag, on $holder",
      async ({ holder, place, take, flag, n }) => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(t, WRITER);
        const stored = {
          id: randomUUID(),
          _componentType: "ras_card",
          words: "old",
          guard: "protected",
          settings: { flag: flag === "set" ? "on" : null },
        };
        const start = {
          title: "one",
          status: "published",
          ...at(place, [stored]),
        };
        let path = `singles/${singleOf(n)}`;
        if (holder === "an entry") {
          const created = await maker.ok(
            maker.send("POST", "collections/ras_pages/entries?locale=en", start)
          );
          path = `collections/ras_pages/entries/${String(created.id)}`;
        } else {
          await maker.ok(maker.save(path, "en", start));
        }
        for (const [locale, title] of [
          ["fr", "un"],
          ["de", "eins"],
        ] as const) {
          await maker.ok(
            maker.save(path, locale, { title, status: "published" })
          );
        }
        const value =
          take === "cleared"
            ? null
            : [{ id: randomUUID(), _componentType: "ras_tile", words: "t" }];
        await writer.ok(
          writer.save(path, "en", {
            title: "two",
            status: "published",
            ...at(place, value),
          })
        );
        for (const locale of LOCALES) {
          const now = where(place, await maker.read(path, locale));
          if (flag === "empty") {
            // The guard the writer may not change stays, with its card.
            expect(now, locale).toMatchObject({
              _componentType: "ras_card",
              guard: "protected",
            });
          } else if (take === "cleared") {
            expect(now, locale).toBeUndefined();
          } else {
            expect(now?._componentType, locale).toBe("ras_tile");
          }
        }
        expect((await maker.read(path, "en")).title).toBe("two");
      }
    );
  }
);
