/**
 * A field-group instance a held change adds goes live with its declared defaults.
 *
 * The save that publishes a held change writes such an instance as a new row, and a new row takes
 * its field group's defaults. The check before it judged the instance as if it were already a
 * stored row, without them, so a required field with a default refused the publish of an instance
 * its author could not have completed. The check now fills defaults for exactly the instances the
 * save will create, told by the same rule as the save; a stored instance is judged as it is kept.
 *
 * No field rule here: the refusal had nothing to do with who publishes.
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

const MAKER = "defaults-maker";

describeEachDialect("a held new instance goes live", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let by: Awaited<ReturnType<typeof documentRequests>>;

    beforeAll(async () => {
      const shape = {
        localized: true,
        status: true,
        versions: { drafts: true },
        fields: [
          text({ name: "title" }),
          fieldGroup({ name: "lead", components: ["card", "panel"] }),
          fieldGroup({ name: "cards", component: "card", repeatable: true }),
        ],
      };
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            localized: true,
            fields: [
              text({ name: "words" }),
              text({ name: "kind", required: true, defaultValue: "plain" }),
            ],
          }),
          defineFieldGroup({
            slug: "panel",
            fields: [text({ name: "words" })],
          }),
        ],
        collections: [defineCollection({ slug: "held_pages", ...shape })],
        singles: [defineSingle({ slug: "held_home", ...shape })],
        localization: { locales: ["en", "de"], defaultLocale: "en" },
      });
      await superAdminUser(t, MAKER);
    }, 120_000);

    // A key of each test's own: a key's hourly budget is not what is judged here.
    beforeEach(async () => {
      by = await documentRequests(t, MAKER);
    });

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published entry holding `content`. */
    async function entry(content: Doc): Promise<string> {
      const created = await by.ok(
        by.send(
          "POST",
          "collections/held_pages/entries?locale=en&fallback-locale=none",
          { title: "one", status: "published", ...content }
        )
      );
      return `collections/held_pages/entries/${String(created.id)}`;
    }

    /** The Single, published holding `content` and nothing else. */
    async function single(content: Doc): Promise<string> {
      const path = "singles/held_home";
      await by.ok(
        by.save(path, "en", {
          title: "one",
          lead: null,
          cards: [],
          status: "published",
          ...content,
        })
      );
      return path;
    }

    /** `change` held, then published: by saving it published, or by publishing its parts. */
    const heldThenPublished = async (
      path: string,
      change: Doc,
      how: "saved published" | "parts published"
    ) => {
      await by.ok(by.save(path, "en", change));
      return how === "saved published"
        ? by.send("PATCH", `${path}?locale=en&fallback-locale=none`, {
            status: "published",
            _overwrite: true,
          })
        : by.publish(path, { locales: ["en"], shared: true });
    };

    const ways = perLanguageStorage
      ? (["saved published", "parts published"] as const)
      : (["saved published"] as const);

    describe.each(ways)("an entry's change, %s", how => {
      // A new instance's translatable values are per language: the save fills its defaults in the
      // language it writes. The other language holds what a direct save leaves it, never the first
      // language's value.
      it("leaves the other language as a direct save does, without the first one's value", async () => {
        const instance = { _componentType: "card", words: "new" };
        const germanOf = async (path: string) => {
          const { kind, words } = one((await by.read(path, "de")).lead) ?? {};
          return { kind: kind ?? null, words: words ?? null };
        };
        // Each live in German too before the instance is added in English alone.
        const held = await entry({ lead: null });
        const direct = await entry({ lead: null });
        for (const path of [held, direct]) {
          await by.ok(
            by.save(path, "de", { title: "eins", status: "published" })
          );
        }
        const answer = await heldThenPublished(held, { lead: instance }, how);
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        await by.ok(
          by.save(direct, "en", { lead: instance, status: "published" })
        );
        expect(one((await by.read(held, "en")).lead)).toMatchObject({
          words: "new",
          kind: "plain",
        });
        const german = await germanOf(held);
        expect(german).toEqual(await germanOf(direct));
        expect(german.words).not.toBe("new");
      });

      it("adds the field's one instance, which takes its default", async () => {
        const path = await entry({ lead: null });
        const answer = await heldThenPublished(
          path,
          { lead: { _componentType: "card", words: "new" } },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const { lead } = await by.read(path, "en");
        expect(one(lead)).toMatchObject({ words: "new", kind: "plain" });
      });

      it("puts an instance of another kind in place of the stored one", async () => {
        const path = await entry({
          lead: { _componentType: "panel", words: "first" },
        });
        const answer = await heldThenPublished(
          path,
          { lead: { id: randomUUID(), _componentType: "card", words: "new" } },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const { lead } = await by.read(path, "en");
        expect(one(lead)).toMatchObject({
          _componentType: "card",
          words: "new",
          kind: "plain",
        });
      });

      it("adds a row to a list, beside a stored one", async () => {
        const path = await entry({ cards: [{ words: "first", kind: "bold" }] });
        const { cards } = await by.read(path, "en", "&draft=1");
        // Under an id of its own, as the editor sends a row it adds.
        const answer = await heldThenPublished(
          path,
          { cards: [...(cards as Doc[]), { id: randomUUID(), words: "new" }] },
          how
        );
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const live = (await by.read(path, "en")).cards as Doc[];
        expect(live.map(({ words, kind }) => ({ words, kind }))).toEqual([
          { words: "first", kind: "bold" },
          { words: "new", kind: "plain" },
        ]);
      });
    });

    // A Single's publish judges no field-group instance as a stored row, so it never had this.
    it("goes live on a Single too, saved published", async () => {
      const path = await single({});
      const answer = await heldThenPublished(
        path,
        {
          lead: { _componentType: "card", words: "new" },
          cards: [{ words: "row" }],
        },
        "saved published"
      );
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      const live = await by.read(path, "en");
      expect(one(live.lead)).toMatchObject({ words: "new", kind: "plain" });
      expect(one(live.cards)).toMatchObject({ words: "row", kind: "plain" });
    });
  });
});
