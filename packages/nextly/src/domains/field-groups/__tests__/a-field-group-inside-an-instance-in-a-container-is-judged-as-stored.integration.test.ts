/**
 * Field groups held inline in a container are judged as stored at every depth, and under the one
 * identity an inline instance is judged with.
 *
 * - A chip inside a card of a field holding one field group (an instance that names no field
 *   group, as such instances are held) is the stored chip where the card is: its guard, which its
 *   update rule keeps from the writer, stays when the writer sends another.
 * - An inline instance has no row id of its own, so its rules are told none, on a save and on the
 *   check of what a removal takes away alike: a card whose `open` rule admits a write told no id is
 *   taken away by a clear; one whose `shut` rule admits only a write told an id stays.
 *
 * Three languages, entries and Singles, in both storage layouts; each language's stored document is
 * read after the save.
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

const MAKER = "ins-maker";
const WRITER = "ins-writer";
const LOCALES = ["en", "fr", "de"] as const;
const writerOf = ({ user }: { user?: { id?: string } | null }) =>
  user?.id === WRITER;

const chip = defineFieldGroup({
  slug: "ins_chip",
  fields: [
    text({ name: "words" }),
    text({
      name: "guard",
      localized: false,
      // The writer may not change a chip's guard.
      access: { update: rule => !writerOf(rule) },
    }),
  ],
});
const card = defineFieldGroup({
  slug: "ins_card",
  fields: [
    text({ name: "words" }),
    fieldGroup({ name: "piece", component: "ins_chip" }),
    text({
      name: "open",
      localized: false,
      // The writer may change it only where told no row id, as an inline instance is.
      access: {
        update: ({
          id,
          user,
        }: {
          id?: string;
          user?: { id?: string } | null;
        }) => user?.id !== WRITER || id === undefined,
      },
    }),
    text({
      name: "shut",
      localized: false,
      // The writer may change it only where told a row id, which an inline instance is not.
      access: {
        update: ({
          id,
          user,
        }: {
          id?: string;
          user?: { id?: string } | null;
        }) => user?.id !== WRITER || id !== undefined,
      },
    }),
  ],
});
const tile = defineFieldGroup({
  slug: "ins_tile",
  fields: [text({ name: "words" })],
});

const CASES = [
  "a chip's guard inside a card of one field group",
  "a cleared card whose rule admits no row id",
  "a cleared card whose rule admits only a row id",
] as const;
type Case = (typeof CASES)[number];
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (n: number) => `ins_home_${String(n)}`;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    group({
      name: "box",
      localized: false,
      fields: [
        // A card of one field group, held by itself, naming none.
        fieldGroup({ name: "lone", component: "ins_card" }),
        fieldGroup({ name: "lead", components: ["ins_card", "ins_tile"] }),
      ],
    }),
  ],
};

describeEachDialectAndStorage(
  "a field group inside an instance in a container is judged as stored",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [chip, card, tile],
        collections: [defineCollection({ slug: "ins_pages", ...shape })],
        singles: CASES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const start = (which: Case): Doc =>
      which === "a chip's guard inside a card of one field group"
        ? {
            box: { lone: { words: "card", piece: { words: "p", guard: "g" } } },
          }
        : {
            box: {
              lead: [
                {
                  _componentType: "ins_card",
                  words: "card",
                  ...(which === "a cleared card whose rule admits no row id"
                    ? { open: "o" }
                    : { shut: "x" }),
                },
              ],
            },
          };

    it.each(
      HOLDERS.flatMap(holder => CASES.map((which, n) => ({ holder, which, n })))
    )("$which, on $holder", async ({ holder, which, n }) => {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      let path = `singles/${singleOf(n)}`;
      const content = { title: "one", status: "published", ...start(which) };
      if (holder === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/ins_pages/entries?locale=en", content)
        );
        path = `collections/ins_pages/entries/${String(created.id)}`;
      } else {
        await maker.ok(maker.save(path, "en", content));
      }
      for (const [locale, title] of [
        ["fr", "un"],
        ["de", "eins"],
      ] as const) {
        await maker.ok(
          maker.save(path, locale, { title, status: "published" })
        );
      }
      const read = await writer.read(path, "en");
      const box = read.box as Doc;
      const sent =
        which === "a chip's guard inside a card of one field group"
          ? {
              box: {
                ...box,
                lone: {
                  ...(box.lone as Doc),
                  piece: { ...((box.lone as Doc).piece as Doc), guard: "w" },
                },
              },
            }
          : { box: { ...box, lead: null } };
      await writer.ok(
        writer.save(path, "en", { title: "two", status: "published", ...sent })
      );
      for (const locale of LOCALES) {
        const now = (await maker.read(path, locale)).box as Doc;
        if (which === "a chip's guard inside a card of one field group") {
          // The stored chip, its guard kept from the writer.
          expect(one((now.lone as Doc).piece)?.guard, locale).toBe("g");
        } else if (which === "a cleared card whose rule admits no row id") {
          // Its rule lets the writer change the card's value inline, so the clear takes it away.
          expect(one(now.lead), locale).toBeUndefined();
        } else {
          // Its rule keeps the value from the writer inline, so the card stays.
          expect(one(now.lead)?.shut, locale).toBe("x");
        }
      }
      expect((await maker.read(path, "en")).title).toBe("two");
    });
  }
);
