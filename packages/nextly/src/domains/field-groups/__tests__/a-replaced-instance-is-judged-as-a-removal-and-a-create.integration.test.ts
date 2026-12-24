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
 * judged). Entries and Singles, in both storage layouts.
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
  ],
});
// The second kind, so `lead` offers several field groups and holds one instance.
const tile = defineFieldGroup({
  slug: "rpl_tile",
  fields: [text({ name: "words" })],
});

const CASES = [
  "a replacement German allows",
  "a replacement German refuses",
  "an edit leaving a kept value alone",
  "an edit changing a kept value",
  "a held replacement German allows, published",
] as const;
const HOLDERS = ["an entry", "a Single"] as const;
const singleOf = (n: number) => `rpl_home_${String(n)}`;

const shape = {
  localized: true,
  status: true,
  versions: { drafts: true },
  fields: [
    text({ name: "title" }),
    fieldGroup({ name: "lead", components: ["rpl_card", "rpl_tile"] }),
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
        fieldGroups: [card, tile],
        collections: [defineCollection({ slug: "rpl_pages", ...shape })],
        singles: CASES.map((_, n) =>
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
        };
      }
      return out;
    }

    /** A published document whose card holds a note in each language, its flag at `enabled`. */
    async function made(
      holder: (typeof HOLDERS)[number],
      n: number,
      enabled: boolean
    ) {
      const maker = await documentRequests(t, MAKER);
      const first = {
        _componentType: "rpl_card",
        words: "first",
        note: "note en",
        code: "c",
        label: "l",
        enabled: false,
      };
      let path = `singles/${singleOf(n)}`;
      if (holder === "an entry") {
        const created = await maker.ok(
          maker.send("POST", "collections/rpl_pages/entries?locale=en", {
            title: "one",
            status: "published",
            lead: [first],
          })
        );
        path = `collections/rpl_pages/entries/${String(created.id)}`;
      } else {
        await maker.ok(
          maker.save(path, "en", {
            title: "one",
            status: "published",
            lead: [first],
          })
        );
      }
      const id = one((await maker.read(path, "en")).lead)?.id;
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
      return { path, id };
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
      const enabled =
        which !== "a replacement German allows" && !which.startsWith("a held");
      const { path, id } = await made(holder, n, enabled);
      const before = await cards(path);
      const writer = await documentRequests(t, WRITER);
      const instance = replaces
        ? { id: randomUUID(), _componentType: "rpl_card", words: "new" }
        : {
            id,
            _componentType: "rpl_card",
            words: "edited",
            note: "note en",
            code: which === "an edit changing a kept value" ? "c2" : "c",
            label: "l2",
            enabled: true,
          };
      let answer: Awaited<ReturnType<typeof writer.save>>;
      if (which.startsWith("a held")) {
        await writer.ok(
          writer.save(path, "en", { title: "two", lead: [instance] })
        );
        answer = await writer.save(path, "en", { status: "published" });
      } else {
        answer = await writer.save(path, "en", {
          title: "two",
          status: "published",
          lead: [instance],
        });
      }
      const after = await cards(path);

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
      // The new card in every language, holding only what the writer sent: the old card's notes
      // went with it, German's among them, and nothing of the old card is carried into the new.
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
        });
      }
    });
  }
);
