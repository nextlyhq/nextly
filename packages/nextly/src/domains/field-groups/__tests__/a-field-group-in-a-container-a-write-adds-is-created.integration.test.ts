/**
 * A field-group instance stored inline, in a container (a repeater row or a named group), that a
 * write adds is created by that write, and judged by its field group's create rules, as an
 * instance in its own table is: one in a row the write adds, one added where the container held
 * none, and one put in place of the instance stored there (under another id, as a field offering
 * several field groups holds it). Only the instance the stored document holds at that place is
 * updated.
 *
 * The card's shared `seal` may not be set on a new card by the writer, in any language; the maker
 * may set it. Each way an instance arrives is asked of both: the writer's seal never lands, the
 * maker's does. Asked through a save that goes live at once, a held change then published, and a
 * restore of an earlier version then published, each language's stored document read after it.
 * Three languages; the containers are every language's, so each shows the same card. Entries and
 * Singles, in both storage layouts.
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

const MAKER = "inl-maker";
const WRITER = "inl-writer";
const LOCALES = ["en", "fr", "de"] as const;

const card = defineFieldGroup({
  slug: "inl_card",
  localized: true,
  fields: [
    text({ name: "words" }),
    text({
      name: "seal",
      localized: false,
      access: {
        // The writer sets no seal on a new card, in any language; the maker may.
        create: ({ user }: { user?: { id?: string } | null }) =>
          user?.id !== WRITER,
      },
    }),
  ],
});
// The second kind, so `lead` offers several field groups and holds one instance.
const tile = defineFieldGroup({
  slug: "inl_tile",
  fields: [text({ name: "words" })],
});

const lead = () =>
  fieldGroup({ name: "lead", components: ["inl_card", "inl_tile"] });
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

const ARRIVALS = [
  "put in place of the card in a list row",
  "in a list row the write adds",
  "put in place of the card in a group",
  "added to a group that held none",
] as const;
type Arrival = (typeof ARRIVALS)[number];
const ROUTES = [
  "a save that goes live",
  "a held change, published",
  "a restored version, published",
] as const;
const WRITERS = ["the writer", "the maker"] as const;
const HOLDERS = ["an entry", "a Single"] as const;

const CASES = ARRIVALS.flatMap(arrival =>
  ROUTES.flatMap(route => WRITERS.map(who => ({ arrival, route, who })))
);
const singleOf = (n: number) => `inl_home_${String(n)}`;

describeEachDialectAndStorage(
  "a field group in a container a write adds is created",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [card, tile],
        collections: [defineCollection({ slug: "inl_pages", ...shape })],
        singles: CASES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const stored = { _componentType: "inl_card", words: "old", seal: "s" };

    /** The document's content where the card stands, before the write: as `arrival` finds it. */
    const before = (arrival: Arrival): Doc => ({
      lines: [
        {
          words: "r",
          lead: arrival.includes("list row") ? [stored] : null,
        },
      ],
      box: {
        lead:
          arrival === "put in place of the card in a group" ? [stored] : null,
      },
    });

    /** The content the write sends, the new card where `arrival` puts it. */
    const sent = (arrival: Arrival, live: Doc, card: Doc): Doc => {
      const row = (live.lines as Doc[])[0];
      switch (arrival) {
        case "put in place of the card in a list row":
          return { lines: [{ id: row.id, words: "r", lead: card }] };
        case "in a list row the write adds":
          return {
            lines: [row, { words: "added", lead: card }],
          };
        case "put in place of the card in a group":
        case "added to a group that held none":
          return { box: { lead: card } };
      }
    };

    /** The card where `arrival` puts it, as a language reads it. */
    const placed = (arrival: Arrival, read: Doc) => {
      const lines = (read.lines as Doc[] | null) ?? [];
      const held = arrival.includes("list row")
        ? one(lines[arrival === "in a list row the write adds" ? 1 : 0]?.lead)
        : one((read.box as Doc | null)?.lead);
      return held && { words: held.words, seal: held.seal ?? null };
    };

    it.each(
      HOLDERS.flatMap(holder => CASES.map((c, n) => ({ holder, ...c, n })))
    )(
      "a card $arrival, through $route, by $who, on $holder",
      async ({ holder, arrival, route, who, n }) => {
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(
          t,
          who === "the writer" ? WRITER : MAKER
        );
        const card = {
          id: randomUUID(),
          _componentType: "inl_card",
          words: "new",
          seal: "x",
        };
        let path = `singles/${singleOf(n)}`;
        const start = { title: "one", status: "published", ...before(arrival) };
        if (holder === "an entry") {
          const created = await maker.ok(
            maker.send("POST", "collections/inl_pages/entries?locale=en", start)
          );
          path = `collections/inl_pages/entries/${String(created.id)}`;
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
        const write = { title: "two", ...sent(arrival, live, card) };

        if (route === "a save that goes live") {
          await writer.ok(
            writer.save(path, "en", { ...write, status: "published" })
          );
        } else if (route === "a held change, published") {
          await writer.ok(writer.save(path, "en", write));
          await writer.ok(writer.save(path, "en", { status: "published" }));
        } else {
          // The maker's version holding the card, then the content as it was, live: the restore
          // brings the card back as the write that restores it puts it there.
          await maker.ok(
            maker.save(path, "en", { ...write, status: "published" })
          );
          await maker.ok(
            maker.save(path, "en", {
              title: "one",
              status: "published",
              lines: live.lines,
              box: live.box,
            })
          );
          const restored = await writer.restore(
            path,
            "en",
            snapshot => snapshot.title === "two"
          );
          expect(restored.status, JSON.stringify(restored.json)).toBeLessThan(
            300
          );
          await writer.ok(writer.save(path, "en", { status: "published" }));
        }

        // Each language shows the card the write put there, a new one: the writer's without the
        // seal it may not set on a new card, and with nothing of the card it replaced; the maker's
        // with it.
        for (const locale of LOCALES) {
          expect(
            placed(arrival, await maker.read(path, locale)),
            locale
          ).toEqual({
            words: "new",
            seal: who === "the maker" ? "x" : null,
          });
        }
        expect((await maker.read(path, "en")).title).toBe("two");
      }
    );
  }
);
