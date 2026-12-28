/**
 * A new instance put in place of a field's one instance, where the field offers several field
 * groups, is judged in every language that shows it as what the save does: the live instance's
 * removal, in every language, and the new one's creation. Never one instance's value against the
 * other's at the same path.
 *
 * Three languages, so a language asked neither as the one written nor as the default shows up.
 * German's rules on the card's translated `note`: none may be set on a new instance, and none
 * changed or removed while the card's shared flag is on. An English writer replaces the card, its
 * German note set:
 * - flag off: German lets the note go with its card, and its create rule has nothing to judge on
 *   the new card, which holds no German note: the replacement goes live, with what each language
 *   holds after it checked;
 * - flag on: German refuses the note's removal, so the replacement is refused, and nothing moves.
 * An edit of the live card stays an edit, judged by path: a shared value German keeps, left as it
 * is, changes nothing, and changed, it is refused. The replacement is asked so whether the save
 * puts it live at once or a held change of it is published (the publish writes the document it
 * judged).
 *
 * A new card carrying a shared `seal` its writer may not set on a new instance (in any language)
 * is stored as the field-group save stores a new instance: without it, and with nothing of the
 * card it replaces. Every language showing it is asked of that card, so none refuses the old
 * card's seal as if the writer created it. Asked on the document's own card and on one held by a
 * row of a list of field groups.
 *
 * A held change that holds the live card back in its place, by its id, after an earlier held
 * change put the other kind there, holds the live card: a `guard` its writer may not change stays
 * at what each language holds live, as a save of the live card keeps it, and its publish changes
 * nothing there, whoever publishes; a new instance it holds inside that card is new, holding none
 * of what live's instance there holds. Entries and Singles, in both storage layouts.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  checkbox,
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import { describeEachDialectAndStorage } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "rpl-maker";
const WRITER = "rpl-writer";
const LOCALES = ["en", "fr", "de"] as const;

/** The card's shared flag, in the instance a rule is handed. */
const enabledOf = (data: unknown) =>
  (data as { enabled?: unknown } | undefined)?.enabled;
/** German keeps a value while the card's flag is on; every other language lets it change. */
const keptInGerman = ({ data, locale }: { data?: unknown; locale?: string }) =>
  locale !== "de" || enabledOf(data) !== true;

const card = defineFieldGroup({
  slug: "rpl_card",
  localized: true,
  fields: [
    text({ name: "words" }),
    text({
      name: "note",
      access: {
        // German sets no note on a new card.
        create: ({ locale }: { locale?: string }) => locale !== "de",
        update: keptInGerman,
      },
    }),
    text({ name: "code", localized: false, access: { update: keptInGerman } }),
    text({ name: "label", localized: false }),
    checkbox({ name: "enabled", localized: false }),
    // One of several field groups inside the card, set only on the cards of the swap-back cases.
    fieldGroup({ name: "piece", components: ["rpl_chip", "rpl_tile"] }),
    // The writer may not change a card's guard; set only on the cards of the swap-back cases.
    text({
      name: "guard",
      access: {
        update: ({ user }: { user?: { id?: string } | null }) =>
          user?.id !== WRITER,
      },
    }),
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
  slug: "rpl_tile",
  fields: [text({ name: "words" })],
});
// The kind a card holds inside it, whose seal the writer may not set on a new one either.
const chip = defineFieldGroup({
  slug: "rpl_chip",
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
// A row of a list of field groups, holding a card of its own.
const deck = defineFieldGroup({
  slug: "rpl_deck",
  fields: [
    text({ name: "words" }),
    fieldGroup({ name: "lead", components: ["rpl_card", "rpl_tile"] }),
  ],
});

const CASES = [
  "a replacement German allows",
  "a replacement German refuses",
  "an edit leaving a kept value alone",
  "an edit changing a kept value",
  "a held replacement German allows, published",
  "a replacement carrying a seal its writer may not set",
  "a held replacement carrying a seal its writer may not set, published",
  "a replacement in a list row carrying a seal its writer may not set",
] as const;
/** Who publishes a held change that holds the live card back in its place. */
const SWAP_BACKS = [
  "published by one who may change its guard",
  "published by its writer, who may not",
  "with a new instance inside it, published by one who may change its guard",
  "with a new instance inside it, published by its writer, who may not",
] as const;
/** The cases whose card holds its flag on: German keeps its note and code. */
const FLAG_ON: ReadonlySet<string> = new Set([
  "a replacement German refuses",
  "an edit leaving a kept value alone",
  "an edit changing a kept value",
]);
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (n: number) => `rpl_home_${String(n)}`;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "lead", components: ["rpl_card", "rpl_tile"] }),
    // A list of field groups, each row holding a card of its own.
    fieldGroup({ name: "decks", component: "rpl_deck", repeatable: true }),
  ],
};

describeEachDialectAndStorage(
  "a replaced instance is judged as a removal and a create in every language",
  (dialect, { perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        localization: { locales: [...LOCALES], defaultLocale: "en" },
        fieldGroups: [card, tile, chip, deck],
        collections: [defineCollection({ slug: "rpl_pages", ...shape })],
        singles: [...CASES, ...SWAP_BACKS].map((_, n) =>
          defineSingle({ slug: singleOf(n), ...shape })
        ),
      });
      for (const person of [MAKER, WRITER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** The card as each language holds it, live: its id, words, note and shared values. */
    async function cards(path: string) {
      const trusted = await documentRequests(t, MAKER);
      const out: Record<string, Doc | undefined> = {};
      for (const locale of LOCALES) {
        const read = await trusted.read(path, locale);
        const held = one(read.lead);
        out[locale] = held && {
          title: read.title,
          id: held.id,
          type: held._componentType,
          words: held.words ?? null,
          note: held.note ?? null,
          code: held.code ?? null,
          label: held.label ?? null,
          seal: held.seal ?? null,
        };
      }
      return out;
    }

    /** The card in the list's first row as each language holds it, live: its id and its seal. */
    async function rowCards(path: string) {
      const trusted = await documentRequests(t, MAKER);
      const out: Record<string, Doc | undefined> = {};
      for (const locale of LOCALES) {
        const rows = (await trusted.read(path, locale)).decks as Doc[] | null;
        const held = one(rows?.[0]?.lead);
        out[locale] = held && { id: held.id, seal: held.seal ?? null };
      }
      return out;
    }

    /**
     * A published document whose card holds a note in each language and a seal, its flag at
     * `enabled`, and whose list's one row holds a card with a seal too.
     */
    async function made(
      holder: (typeof HOLDERS)[number],
      n: number,
      enabled: boolean,
      /** Whether the card holds a guard, in each language, and an instance inside it. */
      guarded = false
    ) {
      const maker = await documentRequests(t, MAKER);
      const first = {
        _componentType: "rpl_card",
        words: "first",
        note: "note en",
        code: "c",
        label: "l",
        enabled: false,
        seal: "s",
        ...(guarded
          ? {
              guard: "v en",
              piece: { _componentType: "rpl_chip", words: "m0", seal: "s0" },
            }
          : {}),
      };
      const content = {
        title: "one",
        status: "published",
        lead: [first],
        // The row's card holds no guard: only the document's own card is held back by its id.
        decks: [
          { words: "r", lead: [{ ...first, words: "row", guard: null }] },
        ],
      };
      let path = `singles/${singleOf(n)}`;
      if (holder === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/rpl_pages/entries?locale=en", content)
        );
        path = `collections/rpl_pages/entries/${String(created.id)}`;
      } else {
        await maker.ok(maker.save(path, "en", content));
      }
      const read = await maker.read(path, "en");
      const id = one(read.lead)?.id;
      const row = (read.decks as Doc[])[0];
      for (const [locale, title] of [
        ["fr", "un"],
        ["de", "eins"],
      ] as const) {
        await maker.ok(
          maker.save(path, locale, {
            title,
            status: "published",
            lead: [
              {
                ...first,
                id,
                words: `first ${locale}`,
                note: `note ${locale}`,
                ...(guarded ? { guard: `v ${locale}` } : {}),
              },
            ],
          })
        );
      }
      // The flag on by itself, after German's note is set: a change of the flag alone changes no
      // note or code, so no rule refuses it.
      if (enabled) {
        await maker.ok(
          maker.save(path, "en", {
            status: "published",
            lead: [{ ...first, id, enabled: true }],
          })
        );
      }
      return { path, id, row };
    }

    const issuesOf = (json: Doc) =>
      (
        (
          json.error as
            | { data?: { errors?: { path?: string; code?: string }[] } }
            | undefined
        )?.data?.errors ?? []
      ).map(issue => `${String(issue.path)} ${String(issue.code)}`);

    it.each(
      HOLDERS.flatMap(holder => CASES.map((which, n) => ({ holder, which, n })))
    )("$which, on $holder", async ({ holder, which, n }) => {
      const replaces = which.includes("replacement");
      const inRow = which.includes("list row");
      const sealed = which.includes("seal");
      const { path, id, row } = await made(holder, n, FLAG_ON.has(which));
      const before = await cards(path);
      const rowsBefore = await rowCards(path);
      const writer = await documentRequests(t, WRITER);
      const instance = replaces
        ? {
            id: randomUUID(),
            _componentType: "rpl_card",
            words: "new",
            ...(sealed ? { seal: "x" } : {}),
          }
        : {
            id,
            _componentType: "rpl_card",
            words: "edited",
            note: "note en",
            code: which === "an edit changing a kept value" ? "c2" : "c",
            label: "l2",
            enabled: true,
            seal: "s",
          };
      // The card sent on the document, or in the list's row, the row as it is but for its card.
      // A card carrying a seal is sent as the instance itself, as a form sends it; the others in
      // a list of one, as a read gives it. Both are the field's one instance.
      const sentCard = sealed ? instance : [instance];
      const sent = inRow
        ? { title: "two", decks: [{ id: row.id, words: "r", lead: sentCard }] }
        : { title: "two", lead: sentCard };
      let answer: Awaited<ReturnType<typeof writer.save>>;
      if (which.startsWith("a held")) {
        await writer.ok(writer.save(path, "en", sent));
        answer = await writer.save(path, "en", { status: "published" });
      } else {
        answer = await writer.save(path, "en", {
          ...sent,
          status: "published",
        });
      }
      const after = await cards(path);
      const rowsAfter = await rowCards(path);

      if (which === "a replacement German refuses") {
        // German's note may not go while the flag is on: the removal is refused, whatever the
        // writer's own language allows, and nothing of the save goes live in any language.
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(issuesOf(answer.json)).toContain("lead.note FORBIDDEN");
        expect(after).toEqual(before);
        return;
      }
      if (which === "an edit changing a kept value") {
        // The live card edited: German compares its kept code by path, and it changed.
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(issuesOf(answer.json)).toEqual(["lead.code FORBIDDEN"]);
        expect(after).toEqual(before);
        return;
      }
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      if (inRow) {
        // The row's new card in every language, stored as a new instance is: without the seal its
        // writer may not set, and without the old card's. The document's own card is as it was.
        const newRowId = rowsAfter.en?.id;
        expect(newRowId).not.toBe(rowsBefore.en?.id);
        for (const locale of LOCALES) {
          expect(rowsAfter[locale], locale).toEqual({
            id: newRowId,
            seal: null,
          });
          expect(after[locale], locale).toEqual({
            ...before[locale],
            title: locale === "en" ? "two" : before[locale]?.title,
          });
        }
        return;
      }
      if (which === "an edit leaving a kept value alone") {
        // The same card, its shared label changed in every language; the code German keeps, and
        // each language's own note, as they were.
        for (const locale of LOCALES) {
          expect(after[locale], locale).toEqual({
            ...before[locale],
            title: locale === "en" ? "two" : before[locale]?.title,
            words: locale === "en" ? "edited" : before[locale]?.words,
            label: "l2",
          });
        }
        return;
      }
      // The new card in every language, holding only what the writer sent, less the seal it may not
      // set: the old card's notes went with it, German's among them, and nothing of the old card
      // (its seal included) is carried into the new.
      const newId = after.en?.id;
      expect(newId).not.toBe(id);
      for (const locale of LOCALES) {
        expect(after[locale], locale).toEqual({
          title: locale === "en" ? "two" : before[locale]?.title,
          id: newId,
          type: "rpl_card",
          words: locale === "en" ? "new" : null,
          note: null,
          code: null,
          label: null,
          seal: null,
        });
      }
    });

    it.each(
      HOLDERS.flatMap(holder =>
        SWAP_BACKS.map((who, k) => ({ holder, who, n: CASES.length + k }))
      )
    )(
      "a held swap back to the live card keeps its guard, $who, on $holder",
      async ({ holder, who, n }) => {
        const inside = who.startsWith("with a new instance inside it");
        const { path, id } = await made(holder, n, false, true);
        const maker = await documentRequests(t, MAKER);
        const writer = await documentRequests(t, WRITER);
        const liveInner = one(one((await maker.read(path, "en")).lead)?.piece);
        // One who may change everything holds the other kind in the card's place.
        await maker.ok(
          maker.save(path, "en", {
            lead: { id: randomUUID(), _componentType: "rpl_tile", words: "t" },
          })
        );
        // The writer, who may not change the card's guard, holds the live card back, by its id,
        // with live's instance inside it or, where asked, a new one carrying a seal its writer may
        // not set.
        const innerId = randomUUID();
        await writer.ok(
          writer.save(path, "en", {
            lead: {
              id,
              _componentType: "rpl_card",
              words: "back",
              guard: "w",
              // The live card's own instance inside it, as read, or a new one in its place.
              piece: inside
                ? {
                    id: innerId,
                    _componentType: "rpl_chip",
                    words: "m",
                    seal: "x",
                  }
                : liveInner,
            },
          })
        );
        // The card as each language holds it, held or live: its guard, and its inner instance.
        const seen = async (locale: string, more = "") => {
          const held = one((await maker.read(path, locale, more)).lead);
          const inner = one(held?.piece);
          return {
            id: held?.id,
            type: held?._componentType,
            guard: held?.guard ?? null,
            inner: inner && { id: inner.id, seal: inner.seal ?? null },
          };
        };
        // Live's guard in each language, as a save of the live card keeps it; the inner instance
        // live's, or the new one, holding nothing of live's.
        const expected = (locale: string) => ({
          id,
          type: "rpl_card",
          guard: `v ${locale}`,
          inner: inside
            ? { id: innerId, seal: null }
            : { id: liveInner?.id, seal: "s0" },
        });
        // Kept whole, the held change is English's alone, so another language reads its live
        // card's inner instance there until the publish; its guard is live's in any case.
        for (const locale of LOCALES) {
          const heldHere = locale === "en" || perLanguageStorage;
          expect(await seen(locale, "&draft=1"), locale).toEqual({
            ...expected(locale),
            ...(heldHere ? {} : { inner: { id: liveInner?.id, seal: "s0" } }),
          });
        }
        // Its publish changes no guard, by one who may change it or by one who may not, and
        // writes the inner instance as held.
        const publisher = who.endsWith("may change its guard") ? maker : writer;
        const answer = await publisher.save(path, "en", {
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        // The new inner instance goes live as a new one: not live's, and holding none of its seal
        // (kept whole, the publish's save may give it an id of its own).
        for (const locale of LOCALES) {
          const now = await seen(locale);
          if (inside) {
            expect(now.inner?.id, locale).not.toBe(liveInner?.id);
            expect(now, locale).toEqual({
              ...expected(locale),
              inner: { id: now.inner?.id, seal: null },
            });
          } else {
            expect(now, locale).toEqual(expected(locale));
          }
        }
        expect(one((await maker.read(path, "en")).lead)?.words).toBe("back");
      }
    );
  }
);
