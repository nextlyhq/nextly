/**
 * Where field groups declare create rules alone, an update still reads the field groups it judges
 * as they are stored, so an instance the document already holds is told as stored and updated, and
 * keeps a stored value its writer may not set on a new instance. Two places such an instance sits:
 * inline inside an instance stored in its own table, and inline in a container kept per language
 * (read from that language's translations). The writer sends the document back as they read it,
 * the instance under its stored id; each language's stored document is read after the save.
 * Three languages, entries and Singles, in both storage layouts.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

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

const MAKER = "inc-maker";
const WRITER = "inc-writer";
const LOCALES = ["en", "fr", "de"] as const;

// The only rule any field group declares: the writer sets no seal on a new chip.
const chip = defineFieldGroup({
  slug: "inc_chip",
  fields: [
    text({ name: "words" }),
    text({
      name: "seal",
      localized: false,
      access: {
        create: ({ user }: { user?: { id?: string } | null }) =>
          user?.id !== WRITER,
      },
    }),
  ],
});
// A field group stored in its own table, holding a chip inline in a group of its own.
const card = defineFieldGroup({
  slug: "inc_card",
  fields: [
    text({ name: "words" }),
    group({
      name: "box",
      fields: [fieldGroup({ name: "chip", component: "inc_chip" })],
    }),
  ],
});

const PLACES = [
  "inside an instance stored in its own table",
  "in a container kept per language",
] as const;
type Place = (typeof PLACES)[number];
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (n: number) => `inc_home_${String(n)}`;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "lead", component: "inc_card" }),
    // A container each language keeps its own copy of.
    group({
      name: "panel",
      fields: [fieldGroup({ name: "chip", component: "inc_chip" })],
    }),
  ],
};

describeEachDialectAndStorage(
  "a field group in a container keeps its stored values under create rules alone",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [chip, card],
        collections: [defineCollection({ slug: "inc_pages", ...shape })],
        singles: PLACES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const stored = { words: "c", seal: "s" };
    /** The content holding the chip where `place` puts it. */
    const holding = (place: Place, value: unknown): Doc =>
      place === "in a container kept per language"
        ? { panel: { chip: value } }
        : { lead: { words: "card", box: { chip: value } } };
    /** The chip where `place` puts it, as a document reads it. */
    const chipIn = (place: Place, read: Doc) =>
      place === "in a container kept per language"
        ? one((read.panel as Doc | null)?.chip)
        : one((one(read.lead)?.box as Doc | undefined)?.chip);

    it.each(
      HOLDERS.flatMap(holder =>
        PLACES.map((place, n) => ({ holder, place, n }))
      )
    )(
      "keeps a chip's stored seal $place, its writer sending it back, on $holder",
      async ({ holder, place, n }) => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(t, WRITER);
        let path = `singles/${singleOf(n)}`;
        const start = {
          title: "one",
          status: "published",
          ...holding(place, stored),
        };
        if (holder === "an entry") {
          const created = await maker.ok(
            maker.send("POST", "collections/inc_pages/entries?locale=en", start)
          );
          path = `collections/inc_pages/entries/${String(created.id)}`;
        } else {
          await maker.ok(maker.save(path, "en", start));
        }
        for (const [locale, title] of [
          ["fr", "un"],
          ["de", "eins"],
        ] as const) {
          await maker.ok(
            maker.save(path, locale, {
              title,
              status: "published",
              ...holding(place, stored),
            })
          );
        }
        const read = await writer.read(path, "en");
        const sent =
          place === "in a container kept per language"
            ? { panel: read.panel }
            : { lead: read.lead };
        await writer.ok(
          writer.save(path, "en", {
            title: "two",
            status: "published",
            ...sent,
          })
        );
        // The chip is the stored one, updated: its seal stays in every language.
        for (const locale of LOCALES) {
          expect(
            chipIn(place, await maker.read(path, locale))?.seal,
            locale
          ).toBe("s");
        }
        expect((await maker.read(path, "en")).title).toBe("two");
      }
    );
  }
);
