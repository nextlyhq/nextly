/**
 * A held change that adds the one instance of a translated field group, published by its parts as
 * the editor publishes it: every language at once (its Publish), or chosen parts (its dialog).
 *
 * Publishing chosen parts judged the shared part's change on its own, without the text the language
 * published with it holds, so the new instance read as missing its required translated field, and
 * the publish was refused whatever the instance held. The editor's Publish goes through the same
 * request, so an entry unpublished and then published again stayed offline.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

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

const MAKER = "parts-maker";
const HOLDERS = ["an entry", "the Single"] as const;
type Holder = (typeof HOLDERS)[number];

describeEachDialect("a new instance publishes by its parts", dialect => {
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
          // A shared value, kept in the shared part alone.
          text({ name: "flag", localized: false }),
          fieldGroup({ name: "lead", component: "card" }),
          // A field offering several field groups, a list, and one holding no translated text.
          fieldGroup({ name: "block", components: ["card", "tile"] }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
          fieldGroup({ name: "plain", component: "panel" }),
          // A field group whose only required translated field has a default.
          fieldGroup({ name: "tag", component: "badge" }),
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
              fields: [
                text({ name: "words" }),
                // Required, with a default and without one.
                text({ name: "kind", required: true, defaultValue: "plain" }),
                text({ name: "note", required: true }),
              ],
            }),
            defineFieldGroup({
              slug: "tile",
              fields: [text({ name: "words" })],
            }),
            defineFieldGroup({
              slug: "panel",
              fields: [text({ name: "words" })],
            }),
            defineFieldGroup({
              slug: "badge",
              localized: true,
              fields: [
                text({ name: "words" }),
                text({ name: "kind", required: true, defaultValue: "plain" }),
              ],
            }),
          ],
          collections: [defineCollection({ slug: "parts_pages", ...shape })],
          singles: [defineSingle({ slug: "parts_home", ...shape })],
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

      /** A published entry, or the Single, whose held change adds the card, every value given in English. */
      async function heldNewCard(
        what: Holder = "an entry",
        options: { withCard?: boolean } = {}
      ): Promise<string> {
        let path = "singles/parts_home";
        if (what === "an entry") {
          const created = await by.ok(
            by.send(
              "POST",
              "collections/parts_pages/entries?locale=en&fallback-locale=none",
              { title: "one", status: "published", lead: null }
            )
          );
          path = `collections/parts_pages/entries/${String(created.id)}`;
        } else {
          // Set afresh: published with no card, and nothing held. A Single keeps no shared draft
          // of its own, so each language's discard leaves nothing behind.
          for (const locale of ["en", "de"]) {
            const discarded = await by.discard(path, locale);
            // Discarded, or nothing there to discard.
            expect([200, 204, 404], JSON.stringify(discarded.json)).toContain(
              discarded.status
            );
          }
          await by.ok(
            by.save(path, "en", {
              title: "one",
              lead: null,
              block: null,
              cards: [],
              plain: null,
              tag: null,
              status: "published",
            })
          );
        }
        if (options.withCard === false) return path;
        await by.ok(
          by.save(path, "en", { lead: { words: "new", note: "given" } })
        );
        return path;
      }

      const live = async (path: string) =>
        one((await by.read(path, "en")).lead) as Doc | undefined;

      // The editor's dialog: English and the shared part; and its Publish: every language.
      it.each(
        HOLDERS.flatMap(what =>
          [
            ["English and the shared part", { locales: ["en"], shared: true }],
            ["every language", { locales: "all" }],
          ].map(([how, parts]) => ({ what, how, parts }))
        )
      )("puts $what's card live, publishing $how", async ({ what, parts }) => {
        const path = await heldNewCard(what);
        const answer = await by.publish(path, parts as unknown as Doc);
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await live(path)).toMatchObject({
          words: "new",
          note: "given",
          kind: "plain",
        });
      });

      // The held change gives the new card an id another entry's card already holds: it goes live
      // under an id of its own, and the other card is left as it was.
      it.each(HOLDERS)(
        "puts %s's card live when its id is another card's",
        async what => {
          const other = await by.ok(
            by.send(
              "POST",
              "collections/parts_pages/entries?locale=en&fallback-locale=none",
              {
                title: "other",
                status: "published",
                lead: { words: "theirs", note: "kept" },
              }
            )
          );
          const otherPath = `collections/parts_pages/entries/${String(other.id)}`;
          const taken = one((await by.read(otherPath, "en")).lead)?.id;
          expect(typeof taken).toBe("string");
          const path = await heldNewCard(what, { withCard: false });
          await by.ok(
            by.save(path, "en", {
              lead: { id: taken, words: "new", note: "given" },
            })
          );
          const answer = await by.publish(path, {
            locales: ["en"],
            shared: true,
          });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          const card = await live(path);
          expect(card).toMatchObject({ words: "new", note: "given" });
          expect(card?.id).not.toBe(taken);
          expect(await live(otherPath)).toMatchObject({
            id: taken,
            words: "theirs",
            note: "kept",
          });
        }
      );

      // A new instance held in English, then a shared value saved in German, so the shared part's
      // draft is saved after English's. Published by the dialog or the Publish, English's text goes
      // live on the one instance, under its held id, whatever order the drafts were saved in. It
      // fails where the shared part's change is applied after the languages', and where the shared
      // part alone does not keep the id the held change gave the instance.
      it.each(
        HOLDERS.flatMap(what =>
          (
            ["a field offering several field groups", "a list"] as const
          ).flatMap(field =>
            [
              [
                "English and the shared part",
                { locales: ["en"], shared: true },
              ],
              ["every language", { locales: "all" }],
            ].map(([how, parts]) => ({ what, field, how, parts }))
          )
        )
      )(
        "puts $what's new instance in $field live with English's text, a shared value saved later in German, publishing $how",
        async ({ what, field, parts }) => {
          const path = await heldNewCard(what, { withCard: false });
          await by.ok(
            by.save(path, "de", {
              title: "eins",
              status: "published",
            })
          );
          const id = randomUUID();
          const card = { id, words: "new en", note: "en", kind: "plain" };
          await by.ok(
            by.save(
              path,
              "en",
              field === "a list"
                ? { cards: [card] }
                : { block: { _componentType: "card", ...card } }
            )
          );
          await by.ok(by.save(path, "de", { flag: "later" }));
          const answer = await by.publish(path, parts as unknown as Doc);
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          const read = await by.read(path, "en");
          const live = (
            field === "a list"
              ? read.cards
              : [read.block].flat().filter(Boolean)
          ) as Doc[];
          expect(live).toHaveLength(1);
          expect(live[0]).toMatchObject({ id, words: "new en" });
          expect(read.flag).toBe("later");
        }
      );

      // Two languages hold text for the same new instance, saved in either order, published at once:
      // one instance goes live, each language's text on it. A field of one field group matches any
      // id, so the cases are a field offering several field groups and a list.
      it.each(
        HOLDERS.flatMap(what =>
          (["English first", "German first"] as const).map(order => ({
            what,
            order,
          }))
        )
      )(
        "puts one new instance live with both languages' text, $what, $order",
        async ({ what, order }) => {
          const path = await heldNewCard(what, { withCard: false });
          // German needs a translation of its own before it can hold text.
          await by.ok(
            by.save(path, "de", { title: "eins", status: "published" })
          );
          const saveIn = async (locale: "en" | "de") => {
            const held = await by.read(path, locale, "&draft=1");
            const block = one(held.block) ?? {
              _componentType: "card",
            };
            const rows = (held.cards as Doc[] | undefined) ?? [];
            const row = rows[0] ?? { id: randomUUID() };
            await by.ok(
              by.save(path, locale, {
                block: {
                  ...block,
                  words: `block ${locale}`,
                  note: locale,
                  kind: "plain",
                },
                cards: [
                  {
                    ...row,
                    words: `row ${locale}`,
                    note: locale,
                    kind: "plain",
                  },
                ],
              })
            );
          };
          for (const locale of order === "English first"
            ? (["en", "de"] as const)
            : (["de", "en"] as const)) {
            await saveIn(locale);
          }
          const answer = await by.publish(path, { locales: "all" });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          for (const locale of ["en", "de"] as const) {
            const read = await by.read(path, locale);
            const blocks = Array.isArray(read.block)
              ? read.block
              : [read.block];
            expect(blocks.filter(Boolean)).toHaveLength(1);
            expect(one(read.block)).toMatchObject({
              words: `block ${locale}`,
              note: locale,
            });
            const rows = read.cards as Doc[];
            expect(rows).toHaveLength(1);
            expect(rows[0]).toMatchObject({
              words: `row ${locale}`,
              note: locale,
            });
          }
        }
      );

      // A field group holding no translated text, added and published by its parts.
      it("puts a new instance holding no translated text live by its parts", async () => {
        const path = await heldNewCard("an entry", { withCard: false });
        await by.ok(by.save(path, "en", { plain: { words: "shared" } }));
        const answer = await by.publish(path, {
          locales: ["en"],
          shared: true,
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(one((await by.read(path, "en")).plain)).toMatchObject({
          words: "shared",
        });
      });

      // The shared part published alone, with no language: a new badge whose only required
      // translated field has a default goes live with that default, as a direct save fills it,
      // and English's own text stays held. For an entry and a Single alike.
      it.each(HOLDERS)(
        "puts %s's new badge live with its default, published as the shared part alone",
        async what => {
          const path = await heldNewCard(what, { withCard: false });
          await by.ok(by.save(path, "en", { tag: { words: "held" } }));
          const answer = await by.publish(path, { locales: [], shared: true });
          expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
          expect(one((await by.read(path, "en")).tag)).toMatchObject({
            kind: "plain",
          });
          expect(
            one((await by.read(path, "en", "&draft=1")).tag)
          ).toMatchObject({ words: "held" });
        }
      );

      // The shared part published alone, with no language: the held card's required text is
      // English's and stays held, so the card would go live without it. Refused, for an entry and
      // a Single alike, and nothing of the held change goes live.
      it.each(
        HOLDERS.flatMap(what =>
          (
            [
              "a field of one field group",
              "a field offering several field groups",
              "a list",
            ] as const
          ).map(field => ({ what, field }))
        )
      )(
        "refuses $what's new card in $field published as the shared part alone, its required text held",
        async ({ what, field }) => {
          const path = await heldNewCard(what, { withCard: false });
          const card = { id: randomUUID(), words: "new", note: "given" };
          const name =
            field === "a list"
              ? "cards"
              : field === "a field of one field group"
                ? "lead"
                : "block";
          await by.ok(
            by.save(path, "en", {
              [name]:
                name === "cards"
                  ? [card]
                  : name === "block"
                    ? { _componentType: "card", ...card }
                    : card,
            })
          );
          const answer = await by.publish(path, { locales: [], shared: true });
          expect(answer.status, JSON.stringify(answer.json)).toBe(400);
          // Refused for `note` alone: `kind` has a default, which the instance takes.
          const errors = ((answer.json.error as Doc).data as { errors: Doc[] })
            .errors;
          expect(
            errors.map(error => [
              String(error.path).split(".").at(-1),
              error.code,
            ])
          ).toEqual([["note", "REQUIRED"]]);
          const live = await by.read(path, "en");
          expect([live[name]].flat().filter(Boolean)).toHaveLength(0);
          const held = one((await by.read(path, "en", "&draft=1"))[name]);
          expect(held).toMatchObject({
            id: card.id,
            words: "new",
            note: "given",
          });
        }
      );

      // Unpublished, then published again as the editor does it: never left offline.
      it.each(HOLDERS)(
        "publishes %s again once unpublished, its held card with it",
        async what => {
          const path = await heldNewCard(what);
          const down = await by.send("POST", `${path}/unpublish`, {
            locales: "all",
            _overwrite: true,
          });
          expect(down.status, JSON.stringify(down.json)).toBeLessThan(300);
          const up = await by.publish(path, { locales: "all" });
          expect(up.status, JSON.stringify(up.json)).toBeLessThan(300);
          const read = await by.send(
            "GET",
            `${path}?locale=en&fallback-locale=none`
          );
          expect(read.status).toBe(200);
          expect(read.doc).toMatchObject({ status: "published" });
          expect(one(read.doc.lead)).toMatchObject({
            words: "new",
            note: "given",
          });
        }
      );
    }
  );
});
