/**
 * A new field-group instance written in two languages by held saves, then published in every
 * language at once.
 *
 * A held change keeps its structure in the shared part and its text in each language's part,
 * keyed by instance id (docs/localization/index.mdx). Each language's held save sends the new
 * instance; publishing them together must make ONE instance that carries every language's text.
 * Two ways of sending it lost a language's text, silently, with the publish answering 200:
 *
 * - an id another document's instance already holds, as a script copying content between
 *   documents sends it: the instance was given a new id once per language, so only one
 *   language's text stayed on the instance that went live;
 * - a stored zone instance replaced by a new one, the new one carrying the same client-made id in
 *   both languages: the default language's text was lost. A one-instance field's held language
 *   text is kept by the id of the instance it was written for, so a publish lays it on that
 *   instance alone, and the replacement, stored under the id it was given, carries every language's.
 *
 * And the id itself: a client-made id no instance uses is kept, so the answer names the instance
 * the client sent; one that belongs to another document never attaches that document's instance
 * to this save, which keeps its own text.
 *
 * A list and a zone, an entry and a Single, both storage settings.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  json,
  repeater,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { perLanguageStorageEnabled } from "../../i18n/per-language-storage";

import { documentRequests, one, type Doc } from "./helpers/document-requests";
import { guard, guardPlugin } from "./removal-judgement-fixtures";

const MAKER = "one-id-maker";
const SINGLES = 11;

type Field = "cards" | "block";

/** The value a held save sends for one instance of `field`. */
const sent = (field: Field, instance: Doc): unknown =>
  field === "cards" ? [instance] : { _componentType: "card", ...instance };

/** Each instance of `field` as a read gives it: its id and its words. */
const instancesOf = (doc: Doc, field: Field) =>
  (field === "cards"
    ? ((doc.cards as Doc[] | undefined) ?? [])
    : [one(doc.block)].filter((i): i is Doc => i !== undefined)
  ).map(i => ({ id: i.id, words: i.words ?? null }));

describeEachDialectAndStorage(
  "a new instance keeps one id in every language",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;
    let single = 0;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "block", components: ["card", "tile"] }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
          // A second list of the same field group, for one id copied into both.
          fieldGroup({ name: "more", component: "card", repeatable: true }),
          // A list whose instances hold a list of their own.
          fieldGroup({ name: "decks", component: "deck", repeatable: true }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        plugins: [guardPlugin],
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            localized: true,
            // Content holding an `id` of its own (a JSON value's, a repeater row's), which an
            // instance's new id never touches.
            fields: [
              text({ name: "words" }),
              json({ name: "meta" }),
              repeater({ name: "points", fields: [text({ name: "line" })] }),
              // A value whose removal is refused, so an instance judged removed shows.
              guard(),
            ],
          }),
          defineFieldGroup({
            slug: "deck",
            localized: true,
            fields: [
              text({ name: "words" }),
              fieldGroup({
                name: "cards",
                component: "card",
                repeatable: true,
              }),
            ],
          }),
          defineFieldGroup({ slug: "tile", fields: [text({ name: "words" })] }),
        ],
        collections: [defineCollection({ slug: "one_id_pages", ...shape })],
        // A Single of its own for each case, so no case starts from another's held change.
        singles: Array.from({ length: SINGLES }, (_, n) =>
          defineSingle({ slug: `one_id_home_${n + 1}`, ...shape })
        ),
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    // Each leg runs the layout it names, which the integration setup puts in force for the boot.
    it("runs the storage layout its title names", () => {
      expect(perLanguageStorageEnabled()).toBe(perLanguageStorage);
    });

    async function createEntry(content: Doc): Promise<string> {
      const created = await by.ok(
        by.send(
          "POST",
          "collections/one_id_pages/entries?locale=en&fallback-locale=none",
          { ...content, slug: `one-id-${++made}`, status: "published" }
        )
      );
      return `collections/one_id_pages/entries/${String(created.id)}`;
    }

    /** A document published in both languages, holding `content` in English. */
    async function published(kind: "entry" | "Single", content: Doc = {}) {
      let path: string;
      if (kind === "Single") {
        path = `singles/one_id_home_${++single}`;
        await by.ok(
          by.save(path, "en", { title: "one", ...content, status: "published" })
        );
      } else {
        path = await createEntry({ title: "one", ...content });
      }
      await by.ok(by.save(path, "de", { title: "eins", status: "published" }));
      return path;
    }

    /** Both languages' held saves of one new instance, then a publish of every language. */
    async function heldInBothThenPublished(
      path: string,
      field: Field,
      id: string | undefined,
      more: Doc = {}
    ) {
      for (const locale of ["en", "de"]) {
        await by.ok(
          by.save(path, locale, {
            [field]: sent(field, {
              ...(id === undefined ? {} : { id }),
              words: `new ${locale}`,
              ...more,
            }),
          })
        );
      }
      const answer = await by.publish(path, { locales: "all" });
      expect(answer.status, JSON.stringify(answer.json)).toBe(200);
    }

    async function liveInBoth(path: string, field: Field) {
      return {
        en: instancesOf(await by.read(path, "en"), field),
        de: instancesOf(await by.read(path, "de"), field),
      };
    }

    it("refuses one id named on two instances of a list, at a held save and at a published one", async () => {
      const path = await published("entry");
      const id = randomUUID();
      const twice = {
        cards: [
          { id, words: "first" },
          { id, words: "second" },
        ],
      };
      for (const body of [twice, { ...twice, status: "published" }]) {
        const answer = await by.save(path, "en", body);
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REPEATED");
      }
    });

    for (const kind of ["entry", "Single"] as const) {
      for (const field of ["cards", "block"] as const) {
        it(`${kind} ${field}: an id another document's instance holds makes one new instance with every language's text`, async () => {
          const otherPath = await createEntry({
            title: "other",
            [field]: sent(field, { words: "theirs" }),
          });
          const taken = String(
            instancesOf(await by.read(otherPath, "en"), field)[0]?.id
          );
          const path = await published(kind);

          // The taken id is also held as content, which stays as sent in every language.
          await heldInBothThenPublished(path, field, taken, {
            meta: { id: taken },
          });

          const live = await liveInBoth(path, field);
          for (const locale of ["en", "de"]) {
            const read = await by.read(path, locale);
            const instance =
              field === "cards" ? (read.cards as Doc[])[0] : one(read.block);
            expect(instance?.meta).toEqual({ id: taken });
          }
          expect(live.en).toHaveLength(1);
          expect(live.en[0]?.words).toBe("new en");
          expect(live.de).toEqual([{ id: live.en[0]?.id, words: "new de" }]);
          // A new id, so the other document's instance is not this one.
          expect(live.en[0]?.id).not.toBe(taken);
          expect(instancesOf(await by.read(otherPath, "en"), field)).toEqual([
            { id: taken, words: "theirs" },
          ]);
        });
      }

      for (const field of ["cards", "block"] as const) {
        // The first language's save stores the new instance under an id of its own and records
        // it; the next language's sends the id first given. Read as that, the stored instance
        // would be judged removed, its guard refusing the publish, although the save keeps it.
        it(`${kind} ${field}: a taken id on a new instance whose removal is refused publishes in every language`, async () => {
          const otherPath = await createEntry({
            title: "other",
            [field]: sent(field, { words: "theirs" }),
          });
          const taken = String(
            instancesOf(await by.read(otherPath, "en"), field)[0]?.id
          );
          const path = await published(kind);

          await heldInBothThenPublished(path, field, taken, { guard: "kept" });

          const live = await liveInBoth(path, field);
          expect(live.en).toHaveLength(1);
          expect(live.en[0]?.id).not.toBe(taken);
          expect(live.de).toEqual([{ id: live.en[0]?.id, words: "new de" }]);
        });
      }

      it(`${kind}: one taken id copied into two lists makes one new instance in each, every language's text on both`, async () => {
        const otherPath = await createEntry({
          title: "other",
          cards: [{ words: "theirs" }],
        });
        const taken = String(
          instancesOf(await by.read(otherPath, "en"), "cards")[0]?.id
        );
        const path = await published(kind);
        for (const locale of ["en", "de"]) {
          await by.ok(
            by.save(path, locale, {
              cards: [{ id: taken, words: `cards ${locale}` }],
              more: [{ id: taken, words: `more ${locale}` }],
            })
          );
        }
        const answer = await by.publish(path, { locales: "all" });
        expect(answer.status, JSON.stringify(answer.json)).toBe(200);

        const words = async (locale: string) => {
          const read = await by.read(path, locale);
          return {
            cards: ((read.cards as Doc[]) ?? []).map(r => [r.id, r.words]),
            more: ((read.more as Doc[]) ?? []).map(r => [r.id, r.words]),
          };
        };
        const en = await words("en");
        const de = await words("de");
        expect(en.cards).toHaveLength(1);
        expect(en.more).toHaveLength(1);
        expect(en.cards[0]?.[1]).toBe("cards en");
        expect(en.more[0]?.[1]).toBe("more en");
        expect(de.cards).toEqual([[en.cards[0]?.[0], "cards de"]]);
        expect(de.more).toEqual([[en.more[0]?.[0], "more de"]]);
        // Two instances, neither the other document's.
        expect(en.cards[0]?.[0]).not.toBe(en.more[0]?.[0]);
        expect([en.cards[0]?.[0], en.more[0]?.[0]]).not.toContain(taken);
      });

      it(`${kind}: a taken id on a list instance and on one in its own list makes new instances for both, every language's text on each`, async () => {
        const otherPath = await createEntry({
          title: "other",
          decks: [{ words: "theirs", cards: [{ words: "theirs inside" }] }],
        });
        const theirs = (await by.read(otherPath, "en")).decks as Doc[];
        const parent = String(theirs[0]?.id);
        const child = String((theirs[0]?.cards as Doc[])[0]?.id);
        const path = await published(kind);
        for (const locale of ["en", "de"]) {
          await by.ok(
            by.save(path, locale, {
              decks: [
                {
                  id: parent,
                  words: `deck ${locale}`,
                  cards: [{ id: child, words: `inside ${locale}` }],
                },
              ],
            })
          );
        }
        expect((await by.publish(path, { locales: "all" })).status).toBe(200);
        const live = async (locale: string) => {
          const decks = (await by.read(path, locale)).decks as Doc[];
          const inner = (decks[0]?.cards as Doc[]) ?? [];
          return {
            decks: decks.map(d => [d.id, d.words]),
            cards: inner.map(c => [c.id, c.words]),
          };
        };
        const en = await live("en");
        const de = await live("de");
        expect(en.decks).toHaveLength(1);
        expect(en.cards).toHaveLength(1);
        expect(en.decks[0]?.[1]).toBe("deck en");
        expect(en.cards[0]?.[1]).toBe("inside en");
        expect(de).toEqual({
          decks: [[en.decks[0]?.[0], "deck de"]],
          cards: [[en.cards[0]?.[0], "inside de"]],
        });
        expect([en.decks[0]?.[0], en.cards[0]?.[0]]).not.toContain(parent);
        expect([en.decks[0]?.[0], en.cards[0]?.[0]]).not.toContain(child);
        // The other document keeps both of its instances.
        const after = (await by.read(otherPath, "en")).decks as Doc[];
        expect(after[0]?.id).toBe(parent);
        expect((after[0]?.cards as Doc[])[0]?.id).toBe(child);
      });

      it(`${kind} cards: an id that is no UUID makes one instance, under a UUID, with every language's text`, async () => {
        const path = await published(kind);
        await heldInBothThenPublished(path, "cards", "row-1");
        const live = await liveInBoth(path, "cards");
        expect(live.en).toHaveLength(1);
        expect(live.en[0]?.words).toBe("new en");
        expect(live.de).toEqual([{ id: live.en[0]?.id, words: "new de" }]);
        expect(live.en[0]?.id).not.toBe("row-1");
        expect(String(live.en[0]?.id)).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
        );
      });

      it(`${kind} cards: a repeater row inside an instance keeps the id it was sent with`, async () => {
        const otherPath = await createEntry({
          title: "other",
          cards: [{ words: "theirs" }],
        });
        const taken = String(
          instancesOf(await by.read(otherPath, "en"), "cards")[0]?.id
        );
        const path = await published(kind);
        await heldInBothThenPublished(path, "cards", taken, {
          points: [{ id: taken, line: "a point" }],
        });
        for (const locale of ["en", "de"]) {
          const row = ((await by.read(path, locale)).cards as Doc[])[0];
          expect(row?.id).not.toBe(taken);
          expect(((row?.points as Doc[]) ?? [])[0]?.id).toBe(taken);
        }
      });

      it(`${kind} block: a client-made id for a new instance is kept, with every language's text`, async () => {
        const path = await published(kind);
        const id = randomUUID();
        await heldInBothThenPublished(path, "block", id);
        expect(await liveInBoth(path, "block")).toEqual({
          en: [{ id, words: "new en" }],
          de: [{ id, words: "new de" }],
        });
      });

      it(`${kind} cards: a client-made id saved in both languages is kept, with every language's text`, async () => {
        const path = await published(kind);
        const id = randomUUID();

        await heldInBothThenPublished(path, "cards", id);

        expect(await liveInBoth(path, "cards")).toEqual({
          en: [{ id, words: "new en" }],
          de: [{ id, words: "new de" }],
        });
      });

      it(`${kind} block: a stored instance replaced by a new one goes live with every language's text`, async () => {
        const path = await published(kind, {
          block: sent("block", { words: "stored en" }),
        });
        const stored = one((await by.read(path, "en")).block);
        await by.ok(
          by.save(path, "de", {
            block: sent("block", { id: stored?.id, words: "stored de" }),
            status: "published",
          })
        );
        const given = randomUUID();
        await heldInBothThenPublished(path, "block", given);

        // One new instance in every language, under the id the client gave it, carrying each one's
        // text.
        const live = await liveInBoth(path, "block");
        expect(live.en).toEqual([{ id: given, words: "new en" }]);
        expect(live.de).toEqual([{ id: given, words: "new de" }]);
        expect(given).not.toBe(stored?.id);
      });
    }
  }
);
