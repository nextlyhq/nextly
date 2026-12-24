/**
 * A field-group instance held inline in a container is told by the field that holds it, as the
 * write judges it: a field of one field group holds that group's instance, and a field of several
 * holds its one instance by itself or in a list of one alike.
 *
 * `box.lone` holds a card of one field group. The card holds a leaf (`piece`) and a field of
 * several field groups (`poly`) whose chip holds a leaf too. A leaf's `guard` may not be changed
 * by the writer. The writer sends the card back with a changed guard: with another type or an
 * unknown one, over a card stored with another type, and with the chip sent by itself
 * where it is stored in a list of one. Each time the save succeeds and the guard stays as stored.
 * The chip sent back unchanged by itself, with a change of its own words, saves that change.
 * Stored by itself, as an instance saved without an id is, the chip sent back in a list of one, as
 * a read gives it, is the stored chip: sent unchanged it saves, a `mark` the writer may set on it
 * (one only its create rule keeps from them) lands, and a changed guard stays as stored.
 *
 * Three languages; the container is every language's. Entries and Singles, in both storage
 * layouts.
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

const MAKER = "tbf-maker";
const WRITER = "tbf-writer";
const LOCALES = ["en", "fr", "de"] as const;
const notWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

const leaf = defineFieldGroup({
  slug: "tbf_leaf",
  fields: [
    text({ name: "words" }),
    text({ name: "guard", localized: false, access: { update: notWriter } }),
  ],
});
const chip = defineFieldGroup({
  slug: "tbf_chip",
  fields: [
    text({ name: "words" }),
    fieldGroup({ name: "leaf", component: "tbf_leaf" }),
    // The writer may not set it on a new chip; on the stored one, they may change it.
    text({ name: "mark", localized: false, access: { create: notWriter } }),
  ],
});
const tile = defineFieldGroup({
  slug: "tbf_tile",
  fields: [text({ name: "words" })],
});
const card = defineFieldGroup({
  slug: "tbf_card",
  fields: [
    text({ name: "words" }),
    fieldGroup({ name: "piece", component: "tbf_leaf" }),
    fieldGroup({ name: "poly", components: ["tbf_chip", "tbf_tile"] }),
  ],
});

const CASES = [
  "the card sent with another type",
  "the card sent with an unknown type",
  "the card stored with another type",
  "the card stored and sent with other types",
  "the chip stored in a list of one, sent by itself",
  "the chip stored in a list of one, sent by itself, the card with another type",
  "the chip stored in a list of one, sent back unchanged by itself",
  "the chip stored by itself, sent back unchanged in a list of one",
  "the chip stored by itself, sent back in a list of one with a mark it may set",
  "the chip stored by itself, sent back in a list of one with a changed guard",
] as const;
type Case = (typeof CASES)[number];
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (n: number) => `tbf_home_${String(n)}`;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    group({
      name: "box",
      localized: false,
      fields: [fieldGroup({ name: "lone", component: "tbf_card" })],
    }),
  ],
};

const throughChip = (which: Case) => which.startsWith("the chip");
const unchanged = (which: Case) =>
  which.endsWith("sent back unchanged by itself");
const storedByItself = (which: Case) =>
  which.startsWith("the chip stored by itself");

/** The type the card is sent naming, where it names one. */
const sentType = (which: Case): Doc => {
  if (which === "the card sent with an unknown type") {
    return { _componentType: "tbf_none" };
  }
  if (which === "the card stored and sent with other types") {
    return { _componentType: "tbf_chip" };
  }
  return which === "the card sent with another type" ||
    which.endsWith("the card with another type")
    ? { _componentType: "tbf_tile" }
    : {};
};

describeEachDialectAndStorage(
  "a field group in a container is told by its field",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [leaf, chip, tile, card],
        collections: [defineCollection({ slug: "tbf_pages", ...shape })],
        singles: CASES.map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    const storedChip = {
      _componentType: "tbf_chip",
      words: "c",
      mark: "m",
      leaf: { words: "l", guard: "g" },
    };

    /** The card as the maker stores it: with another type where the case says so. */
    const storedCard = (which: Case): Doc => ({
      ...(which.startsWith("the card stored")
        ? { _componentType: "tbf_tile" }
        : {}),
      words: "card",
      piece: { words: "p", guard: "g" },
      ...(throughChip(which)
        ? {
            poly: storedByItself(which) ? storedChip : [storedChip],
          }
        : {}),
    });

    /** The card the writer sends back, from the one they read. */
    const sentCard = (which: Case, lone: Doc): Doc => {
      if (!throughChip(which)) {
        return {
          ...lone,
          ...sentType(which),
          piece: { ...(lone.piece as Doc), guard: "w" },
        };
      }
      const held = one(lone.poly) as Doc;
      if (storedByItself(which)) {
        // In a list of one, as a read gives it.
        const change: Doc = which.endsWith("unchanged in a list of one")
          ? {}
          : which.endsWith("a mark it may set")
            ? { mark: "m2" }
            : { leaf: { ...(held.leaf as Doc), guard: "w" } };
        return { ...lone, poly: [{ ...held, ...change }] };
      }
      return {
        ...lone,
        ...sentType(which),
        // By itself, where it is stored in a list of one.
        poly: unchanged(which)
          ? { ...held, words: "c2" }
          : { ...held, leaf: { ...(held.leaf as Doc), guard: "w" } },
      };
    };

    it.each(
      HOLDERS.flatMap(holder => CASES.map((which, n) => ({ holder, which, n })))
    )("$which, on $holder", async ({ holder, which, n }) => {
      const maker = await documentRequests(t, MAKER);
      const writer = await documentRequests(t, WRITER);
      let path = `singles/${singleOf(n)}`;
      const content = {
        title: "one",
        status: "published",
        box: { lone: storedCard(which) },
      };
      if (holder === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/tbf_pages/entries?locale=en", content)
        );
        path = `collections/tbf_pages/entries/${String(created.id)}`;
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
      const lone = ((await writer.read(path, "en")).box as Doc).lone as Doc;
      await writer.ok(
        writer.save(path, "en", {
          title: "two",
          status: "published",
          box: { lone: sentCard(which, lone) },
        })
      );
      for (const locale of LOCALES) {
        const now = ((await maker.read(path, locale)).box as Doc).lone as Doc;
        const held = one(now.poly);
        const guard = throughChip(which)
          ? (held?.leaf as Doc | undefined)?.guard
          : (now.piece as Doc | undefined)?.guard;
        // The guard stays as stored, whatever the card or the chip is sent as.
        expect(guard, locale).toBe("g");
        if (unchanged(which)) expect(held?.words, locale).toBe("c2");
        if (storedByItself(which)) {
          expect(held?.words, locale).toBe("c");
          expect(held?.mark, locale).toBe(
            which.endsWith("a mark it may set") ? "m2" : "m"
          );
        }
      }
      expect((await maker.read(path, "en")).title).toBe("two");
    });
  }
);
