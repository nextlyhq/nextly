/**
 * A list of field-group instances sent back as it was read, its ids stripped, by a writer who may
 * not change one of its fields. Rows pair by id alone, so every row sent is new and every stored
 * row removed; the stored rows hold a value the writer may not remove, so the field rules keep
 * them, and the list would double. The save is refused instead, asking for the rows' ids, and
 * nothing of it is stored, whether the writer may read that value or not, and whatever they guess
 * of a value hidden from them. Rows that hold nothing protected are replaced by the rows sent.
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
          // Its repeater is stored inside the instance's own row.
          defineFieldGroup({
            slug: "boxed",
            fields: [
              repeater({
                name: "items",
                fields: [
                  text({ name: "words" }),
                  text({ name: "secret", access: { update: notTheWriter } }),
                ],
              }),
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
              fieldGroup({ name: "box", component: "boxed" }),
              repeater({
                name: "lines",
                fields: [
                  text({ name: "words" }),
                  text({ name: "secret", access: { update: notTheWriter } }),
                ],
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
      return writer.save(path, "en", { title: "two", [list]: edit(rows) });
    }

    /** That the save was refused for the rows' ids, naming the list. */
    function refusedForIds(answer: { status: number; json: Doc }) {
      expect(answer.status, JSON.stringify(answer.json)).toBe(400);
      const errors = (
        (answer.json.error as Doc | undefined)?.data as Doc | undefined
      )?.errors as { code: string }[] | undefined;
      expect(errors?.map(error => error.code)).toEqual(["ROW_ID_REQUIRED"]);
    }

    it("refuses a list sent back unchanged without ids beside rows its writer may not remove", async () => {
      const { path, stored, before } = await page("tags");
      refusedForIds(await sendBack(path, "tags", rows => rows));
      expect(await stored()).toEqual(before);
    });

    it("refuses an edited list sent without ids the same way", async () => {
      const { path, stored, before } = await page("tags");
      refusedForIds(
        await sendBack(path, "tags", ([x, y]) => [
          x,
          { ...y, words: "y changed" },
        ])
      );
      expect(await stored()).toEqual(before);
    });

    it("answers a right and a wrong guess at a value its writer may not read alike", async () => {
      // The status, the answer and what is stored are what the writer sees; none may turn on
      // whether their guess at a value hidden from them was right.
      const seen = [];
      for (const guess of [
        ["s1", "s2"],
        ["wrong", "worse"],
      ]) {
        const { path, stored, before } = await page("notes");
        const answer = await sendBack(path, "notes", rows =>
          rows.map((row, at) => ({ ...row, secret: guess[at] }))
        );
        refusedForIds(answer);
        seen.push({
          status: answer.status,
          code: (
            (answer.json.error as Doc | undefined)?.data as Doc | undefined
          )?.errors,
          unchanged: JSON.stringify(await stored()) === JSON.stringify(before),
        });
      }
      expect(seen[1]).toEqual(seen[0]);
    });

    it("refuses a repeater inside a field group sent back without ids, never doubling its rows", async () => {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/tagged_pages/entries", {
          title: "one",
          box: { items: [{ words: "x", secret: "s1" }] },
        })
      );
      const path = `collections/tagged_pages/entries/${String(created.id)}`;
      const items = async () =>
        (
          ((await maker.ok(maker.send("GET", path))).box as Doc).items as Doc[]
        ).map(({ id, words, secret }) => ({ id, words, secret }));
      const before = await items();
      const writer = await documentRequests(t, WRITER);
      const box = (await writer.ok(writer.send("GET", path))).box as Doc;
      const answer = await writer.save(path, "en", {
        title: "two",
        box: {
          ...box,
          items: (box.items as Doc[]).map(({ id: _id, ...row }) => row),
        },
      });
      refusedForIds(answer);
      expect(await items()).toEqual(before);
    });

    it.each(["tags", "lines"] as const)(
      "keeps a protected row removed from %s and adds a new one, as the editor sends them",
      async list => {
        // The editor sends ids for the rows it holds and none for a row it adds: an update that
        // names stored rows adds a row without an id, and the field rules keep the protected row
        // it removed.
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
        const rows = async () =>
          ((await maker.ok(maker.send("GET", path)))[list] as Doc[]).map(
            ({ id, words, secret }) => ({ id, words, secret })
          );
        const [x, y] = await rows();
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.ok(writer.send("GET", path)))[list] as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          [list]: [read[0], { words: "new" }],
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = await rows();
        expect(after).toContainEqual(x);
        expect(after).toContainEqual(y);
        expect(after.filter(row => row.words === "new")).toHaveLength(1);
        expect(after).toHaveLength(3);
      }
    );

    it("replaces rows that hold nothing protected with the rows sent", async () => {
      const maker = await documentRequests(t, MAKER);
      const created = await maker.ok(
        maker.send("POST", "collections/tagged_pages/entries", {
          title: "one",
          tags: [{ words: "x" }, { words: "y" }],
        })
      );
      const path = `collections/tagged_pages/entries/${String(created.id)}`;
      const before = (
        (await maker.ok(maker.send("GET", path))).tags as Doc[]
      ).map(row => row.id);
      const answer = await sendBack(path, "tags", rows => rows);
      expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
      const after = (await maker.ok(maker.send("GET", path))).tags as Doc[];
      expect(after.map(row => row.words)).toEqual(["x", "y"]);
      expect(after.some(row => before.includes(row.id))).toBe(false);
    });
  });
});
