/**
 * A held change that only reorders a list, published by someone the field rules refuse that whole
 * list: refused, and nothing of the change goes live, as when it changes a value there. The same
 * change, published by someone they allow, goes live in its order. Rows are lined up by id to
 * judge what changed in them, which must not hide that their order changed.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  fieldGroup,
  repeater,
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

import { documentRequests, type Doc } from "./helpers/document-requests";

const REFUSED = "denied-list-publisher";
const ALLOWED = "denied-list-writer";
const notRefused = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== REFUSED;
const LISTS = ["cards", "lines"] as const;

describeEachDialect("a list its publisher may not change", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({ slug: "card", fields: [text({ name: "words" })] }),
        ],
        collections: [
          defineCollection({
            slug: "listed_pages",
            status: true,
            versions: { drafts: true },
            fields: [
              text({ name: "title" }),
              fieldGroup({
                name: "cards",
                component: "card",
                repeatable: true,
                access: { update: notRefused },
              }),
              repeater({
                name: "lines",
                fields: [text({ name: "words" })],
                access: { update: notRefused },
              }),
            ],
          }),
        ],
      });
      for (const person of [REFUSED, ALLOWED]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published page whose list holds two rows, swapped in a change held by the allowed. */
    async function heldSwap(list: (typeof LISTS)[number]) {
      const allowed = await documentRequests(t, ALLOWED);
      const created = await allowed.ok(
        allowed.send("POST", "collections/listed_pages/entries", {
          title: "one",
          status: "published",
          [list]: [{ words: "a" }, { words: "b" }],
        })
      );
      const path = `collections/listed_pages/entries/${String(created.id)}`;
      const live = await allowed.read(path, "en");
      const [a, b] = live[list] as Doc[];
      await allowed.ok(
        allowed.save(path, "en", { title: "two", [list]: [b, a] })
      );
      const words = async () =>
        ((await allowed.read(path, "en"))[list] as Doc[]).map(row => row.words);
      return { path, words };
    }

    it.each(LISTS)(
      "refuses the reorder of %s to a publisher who may not change it",
      async list => {
        const { path, words } = await heldSwap(list);
        const refused = await documentRequests(t, REFUSED);
        const answer = await refused.save(path, "en", { status: "published" });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect((answer.json.error as Doc | undefined)?.code).toBe(
          "VALIDATION_ERROR"
        );
        expect(await words()).toEqual(["a", "b"]);
      }
    );

    it.each(LISTS)(
      "puts the reorder of %s live for a publisher who may change it",
      async list => {
        const { path, words } = await heldSwap(list);
        const allowed = await documentRequests(t, ALLOWED);
        const answer = await allowed.save(path, "en", { status: "published" });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        expect(await words()).toEqual(["b", "a"]);
      }
    );
  });
});
