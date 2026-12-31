/**
 * A language's text on a field group instance, published, then changed and published again in that
 * language alone. The publish of one language writes that language's text on the stored instance,
 * by its id, and leaves the instance, its structure and every other language's text as they were.
 *
 * In alpha.104 and alpha.105, a changed translation published again took the one instance of a
 * field offering field groups off the live document, in every language, with no error. A field of
 * one field group and a list kept theirs, and are here beside it.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  text,
} from "../../../config";
import {
  describeEachDialect,
  STORAGE_MODES,
} from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";

import { documentRequests, one, type Doc } from "./helpers/document-requests";

const MAKER = "translation-maker";
const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];
/** Each field, by name, with how a value of it holds one card. */
const FIELDS = {
  "a field offering two field groups": "block",
  "a field offering one field group": "panel",
  "a field of one field group": "lead",
  "a list": "cards",
} as const;
type Field = keyof typeof FIELDS;

describeEachDialect(
  "a translation published again keeps its instance",
  dialect => {
    describe.each(STORAGE_MODES.filter(mode => mode.perLanguageStorage))(
      "$name",
      ({ perLanguageStorage }) => {
        let t: TestNextly;
        let by: Awaited<ReturnType<typeof documentRequests>>;

        const shape = {
          localized: true,
          status: true,
          versions: { drafts: true },
          fields: [
            text({ name: "title" }),
            fieldGroup({ name: "block", components: ["card", "tile"] }),
            fieldGroup({ name: "panel", components: ["card"] }),
            fieldGroup({ name: "lead", component: "card" }),
            fieldGroup({ name: "cards", component: "card", repeatable: true }),
          ],
        };

        beforeAll(async () => {
          t = await createTestNextly({
            dialect,
            perLanguageStorage,
            fieldGroups: [
              defineFieldGroup({
                slug: "card",
                localized: true,
                fields: [text({ name: "words" })],
              }),
              defineFieldGroup({
                slug: "tile",
                fields: [text({ name: "words" })],
              }),
            ],
            collections: [defineCollection({ slug: "again_pages", ...shape })],
            singles: [defineSingle({ slug: "again_home", ...shape })],
            localization: { locales: ["en", "fr"], defaultLocale: "en" },
          });
          await superAdminUser(t, MAKER);
        }, 120_000);

        beforeEach(async () => {
          by = await documentRequests(t, MAKER);
        });

        afterAll(async () => {
          await t?.destroy();
        });

        /** The field's one instance, or its list's first row, as a language reads it. */
        const instanceOf = (doc: Doc, field: Field): Doc | undefined =>
          one(doc[FIELDS[field]]);

        /** A value of the field holding `instance`. */
        const valueOf = (field: Field, instance: Doc): Doc => {
          const name = FIELDS[field];
          if (name === "cards") return { cards: [instance] };
          // A field of one field group names no kind.
          if (name === "lead") {
            const lead = { ...instance };
            delete lead._componentType;
            return { lead };
          }
          return { [name]: instance };
        };

        /** An entry, or the Single, published in English with one card holding English text. */
        async function publishedInEnglish(what: Holder, field: Field) {
          let path = "singles/again_home";
          if (what === "an entry") {
            const created = await by.ok(
              by.send(
                "POST",
                "collections/again_pages/entries?locale=en&fallback-locale=none",
                { title: "one", status: "published" }
              )
            );
            path = `collections/again_pages/entries/${String(created.id)}`;
          } else {
            for (const locale of ["en", "fr"]) await by.discard(path, locale);
            const shared = await by.send(
              "DELETE",
              `${path}/versions/working-draft?locale=en&fallback-locale=none&part=shared&_overwrite=true`
            );
            expect(shared.status, JSON.stringify(shared.json)).toBeLessThan(
              500
            );
          }
          await by.ok(
            by.save(path, "en", {
              title: "one",
              block: null,
              panel: null,
              lead: null,
              cards: [],
              ...valueOf(field, { _componentType: "card", words: "card en" }),
              status: "published",
            })
          );
          const card = instanceOf(await by.read(path, "en"), field);
          expect(card?.words).toBe("card en");
          return { path, id: card?.id };
        }

        /** French text written on the card and published in French alone. */
        async function publishFrench(
          path: string,
          field: Field,
          words: string
        ) {
          // The translation screen shows the card as French holds it, or as English does before
          // French has a translation of its own; either way under the card's one id.
          const french = await by.send(
            "GET",
            `${path}?locale=fr&fallback-locale=none&draft=1`
          );
          const held =
            french.status === 404
              ? await by.read(path, "en", "&draft=1")
              : french.doc;
          const card = instanceOf(held, field);
          expect(card, "the card, read in French").toBeDefined();
          await by.ok(
            by.save(path, "fr", {
              title: "un",
              ...valueOf(field, { ...card, words }),
            })
          );
          const answer = await by.publish(path, { locales: ["fr"] });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        }

        it.each(
          HOLDERS.flatMap(what =>
            (Object.keys(FIELDS) as Field[]).map(field => ({ what, field }))
          )
        )(
          "keeps $what's card in $field when its French text is changed and published again",
          async ({ what, field }) => {
            const { path, id } = await publishedInEnglish(what, field);
            await publishFrench(path, field, "carte fr");
            await publishFrench(path, field, "carte fr changée");
            const en = instanceOf(await by.read(path, "en"), field);
            const fr = instanceOf(await by.read(path, "fr"), field);
            expect(en).toMatchObject({ id, words: "card en" });
            expect(fr).toMatchObject({ id, words: "carte fr changée" });
          }
        );
      }
    );
  }
);
