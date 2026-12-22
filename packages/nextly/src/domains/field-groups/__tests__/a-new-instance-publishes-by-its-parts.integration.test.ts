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
          fieldGroup({ name: "lead", component: "card" }),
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
      async function heldNewCard(what: Holder = "an entry"): Promise<string> {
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
          // Set afresh: published with no card, and nothing held.
          for (const locale of ["en", "de"]) await by.discard(path, locale);
          await by.ok(
            by.save(path, "en", {
              title: "one",
              lead: null,
              status: "published",
            })
          );
        }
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
