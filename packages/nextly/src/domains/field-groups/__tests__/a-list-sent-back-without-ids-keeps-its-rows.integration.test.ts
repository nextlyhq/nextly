/**
 * A list of field-group instances sent back as it was read, its ids stripped, by a writer who may
 * not change one of its fields. Each row identical to a stored row, in the values it carries, is
 * that row, so the list keeps its rows and their ids rather than doubling beside the rows the
 * field rules keep; an edited row is new. Where the writer may not even read the field, the rows
 * they send leave its value out, which is not compared: each row is still the stored one, keeps
 * the value its writer never saw, and the list never grows, however often it is sent back.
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

const WRITER = "rows-without-ids-writer";
const MAKER = "rows-without-ids-maker";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;

describeEachDialect("a list sent back without ids", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "tag",
            fields: [
              text({ name: "words" }),
              // Shown to the writer, and kept from them.
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
          defineFieldGroup({
            slug: "note",
            fields: [
              text({ name: "words" }),
              // Hidden from the writer, and kept from them.
              text({
                name: "secret",
                access: { read: notTheWriter, update: notTheWriter },
              }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "tagged_pages",
            fields: [
              text({ name: "title" }),
              fieldGroup({ name: "tags", component: "tag", repeatable: true }),
              fieldGroup({
                name: "notes",
                component: "note",
                repeatable: true,
              }),
            ],
          }),
        ],
      });
      for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A page of two rows in the list, each holding a secret, and the list as stored. */
    async function page(list: "tags" | "notes") {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/tagged_pages/entries", {
          title: "one",
          [list]: [
            { words: "x", secret: "s1" },
            { words: "y", secret: "s2" },
          ],
        })
      );
      const path = `collections/tagged_pages/entries/${String(created.id)}`;
      const stored = async () =>
        ((await maker.ok(maker.send("GET", path)))[list] as Doc[]).map(
          ({ id, words, secret }) => ({ id, words, secret })
        );
      return { path, stored, before: await stored() };
    }

    /** The writer's rows as they read them, without ids, `edit` applied. */
    async function sendBack(
      path: string,
      list: "tags" | "notes",
      edit: (rows: Doc[]) => Doc[]
    ) {
      const writer = await documentRequests(t, WRITER);
      const read = await writer.ok(writer.send("GET", path));
      const rows = (read[list] as Doc[]).map(({ id: _id, ...row }) => row);
      await writer.ok(
        writer.save(path, "en", { title: "two", [list]: edit(rows) })
      );
      return rows;
    }

    it("keeps every row and its id when the list comes back unchanged", async () => {
      const { path, stored, before } = await page("tags");
      await sendBack(path, "tags", rows => rows);
      expect(await stored()).toEqual(before);
    });

    it("tells an edited row as new, and keeps the stored row whose secret it may not remove", async () => {
      const { path, stored, before } = await page("tags");
      await sendBack(path, "tags", ([x, y]) => [
        x,
        { ...y, words: "y changed" },
      ]);
      const after = await stored();
      // The unchanged row is the stored one; the edited one is new, and the stored row it came
      // from, holding a secret the writer may not change, is kept.
      expect(after[0]).toEqual(before[0]);
      expect(after).toContainEqual(before[1]);
      expect(
        after.filter(
          row => row.words === "y changed" && row.id !== before[1].id
        )
      ).toHaveLength(1);
      expect(after).toHaveLength(3);
    });

    it("answers a right and a wrong guess at a value its writer may not read alike", async () => {
      // Ids, the list's length and the answer are what the writer sees; none may turn on whether
      // their guess at a value hidden from them was right.
      const seen = [];
      for (const guess of [
        ["s1", "s2"],
        ["wrong", "worse"],
      ]) {
        const { path, stored, before } = await page("notes");
        const writer = await documentRequests(t, WRITER);
        const read = await writer.ok(writer.send("GET", path));
        const rows = (read.notes as Doc[]).map(({ id: _id, ...row }, at) => ({
          ...row,
          secret: guess[at],
        }));
        const answer = await writer.save(path, "en", {
          title: "two",
          notes: rows,
        });
        const after = await stored();
        seen.push({
          status: answer.status,
          length: after.length,
          sameIds:
            after.map(row => row.id).join() ===
            before.map(row => row.id).join(),
        });
      }
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[0]).toEqual({ status: 200, length: 2, sameIds: true });
    });

    it("keeps every row, its id and the value its writer may not read, save after save", async () => {
      const { path, stored, before } = await page("notes");
      for (const _ of [1, 2]) {
        const sent = await sendBack(path, "notes", rows => rows);
        // What the writer was shown holds no secret.
        expect(sent.every(row => row.secret == null)).toBe(true);
        expect(await stored()).toEqual(before);
      }
    });
  });
});
