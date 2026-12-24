/**
 * A field-group instance stored inline, in a container (a repeater row or a named group), that
 * holds a value its field group's update rules keep from the writer stays where an update takes it
 * away: cleared, or another instance put in its place. It is put back as it is stored, as an
 * instance in its own table is, so the value stays. A writer the rules let change that value takes
 * the instance away.
 *
 * The card's `guard` may not be changed by the writer, in any language; the maker may change it.
 * Asked through a save that goes live at once, through a held change then published, and through a
 * held change of the card's words followed by one that takes the card away, then published: the
 * card kept is the one the held change holds, its words as that change edited them. The held
 * change and each language's live document are read after it. Three languages; the containers are
 * every language's, so each shows the same card. Entries and Singles, in both storage layouts.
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
  repeater,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "inr-maker";
const WRITER = "inr-writer";
const LOCALES = ["en", "fr", "de"] as const;

const card = defineFieldGroup({
  slug: "inr_card",
  localized: true,
  fields: [
    text({ name: "words" }),
    text({
      name: "guard",
      access: {
        // The writer may not change a card's guard, in any language; the maker may.
        update: ({ user }: { user?: { id?: string } | null }) =>
          user?.id !== WRITER,
      },
    }),
  ],
});
// The second kind, which may take the card's place.
const tile = defineFieldGroup({
  slug: "inr_tile",
  fields: [text({ name: "words" })],
});

const lead = () =>
  fieldGroup({ name: "lead", components: ["inr_card", "inr_tile"] });
const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    // Containers every language shares, so each language shows the same card.
    repeater({
      name: "lines",
      localized: false,
      fields: [text({ name: "words" }), lead()],
    }),
    group({ name: "box", localized: false, fields: [lead()] }),
  ],
};

const TAKES = [
  "cleared in a list row",
  "replaced by another kind in a list row",
  "cleared in a group",
  "replaced by another kind in a group",
] as const;
type Take = (typeof TAKES)[number];
const ROUTES = [
  "a save that goes live",
  "a held change, published",
  "a held edit of the card, then a held change, published",
] as const;
const WRITERS = ["the writer", "the maker"] as const;
const HOLDERS = ["an entry", "a Single"] as const;

const CASES = TAKES.flatMap(take =>
  ROUTES.flatMap(route => WRITERS.map(who => ({ take, route, who })))
);
const singleOf = (n: number) => `inr_home_${String(n)}`;

describeEachDialectAndStorage(
  "a field group in a container keeps a value its remover may not change",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [card, tile],
        collections: [defineCollection({ slug: "inr_pages", ...shape })],
        singles: CASES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const stored = { _componentType: "inr_card", words: "old", guard: "g" };
    const inRow = (take: Take) => take.endsWith("list row");

    /** What the write sends where the card stands: none, or another kind. */
    const sent = (take: Take, live: Doc): Doc => {
      const value = take.startsWith("cleared")
        ? null
        : { id: randomUUID(), _componentType: "inr_tile", words: "t" };
      if (!inRow(take)) return { box: { lead: value } };
      const row = (live.lines as Doc[])[0];
      return { lines: [{ id: row.id, words: "r", lead: value }] };
    };

    /** The write that edits the card's words where it stands, as `live` holds it. */
    const editWords = (take: Take, live: Doc): Doc => {
      const edited = (lead: unknown) => [{ ...one(lead), words: "held" }];
      if (!inRow(take))
        return { box: { lead: edited((live.box as Doc).lead) } };
      const row = (live.lines as Doc[])[0];
      return { lines: [{ id: row.id, words: "r", lead: edited(row.lead) }] };
    };

    /** The words of the instance where the card stood, as a document reads it. */
    const wordsAt = (take: Take, read: Doc) =>
      (inRow(take)
        ? one(((read.lines as Doc[] | null) ?? [])[0]?.lead)
        : one((read.box as Doc | null)?.lead)
      )?.words;

    /** The instance where the card stood, as a document reads it. */
    const where = (take: Take, read: Doc) => {
      const held = inRow(take)
        ? one(((read.lines as Doc[] | null) ?? [])[0]?.lead)
        : one((read.box as Doc | null)?.lead);
      return held
        ? {
            id: held.id,
            type: held._componentType,
            guard: held.guard ?? null,
          }
        : null;
    };

    it.each(
      HOLDERS.flatMap(holder => CASES.map((c, n) => ({ holder, ...c, n })))
    )(
      "a card $take, through $route, by $who, on $holder",
      async ({ holder, take, route, who, n }) => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(
          t,
          who === "the writer" ? WRITER : MAKER
        );
        const start = {
          title: "one",
          status: "published",
          lines: [{ words: "r", lead: inRow(take) ? [stored] : null }],
          box: { lead: inRow(take) ? null : [stored] },
        };
        let path = `singles/${singleOf(n)}`;
        if (holder === "an entry") {
          const created = await maker.ok(
            maker.send("POST", "collections/inr_pages/entries?locale=en", start)
          );
          path = `collections/inr_pages/entries/${String(created.id)}`;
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
        const live = await maker.read(path, "en");
        const card = where(take, live);
        const write = { title: "two", ...sent(take, live) };

        // The writer's change keeps the card as it is stored; the maker's takes it away.
        const expected =
          who === "the writer"
            ? card
            : take.startsWith("cleared")
              ? null
              : { id: expect.any(String), type: "inr_tile", guard: null };

        if (route === "a save that goes live") {
          await writer.ok(
            writer.save(path, "en", { ...write, status: "published" })
          );
        } else {
          const edits = route !== "a held change, published";
          if (edits) {
            await writer.ok(writer.save(path, "en", editWords(take, live)));
          }
          await writer.ok(writer.save(path, "en", write));
          // The held change holds what the publish will write: where the card stays, as the held
          // change edited it.
          const held = await maker.read(path, "en", "&draft=1");
          expect(where(take, held)).toEqual(expected);
          if (edits && who === "the writer") {
            expect(wordsAt(take, held)).toBe("held");
          }
          await writer.ok(writer.save(path, "en", { status: "published" }));
          if (edits && who === "the writer") {
            expect(wordsAt(take, await maker.read(path, "en"))).toBe("held");
          }
        }

        for (const locale of LOCALES) {
          expect(where(take, await maker.read(path, locale)), locale).toEqual(
            expected
          );
        }
        expect((await maker.read(path, "en")).title).toBe("two");
      }
    );
  }
);
