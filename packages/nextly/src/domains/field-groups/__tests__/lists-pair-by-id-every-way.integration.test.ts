/**
 * Lists pair their rows by id alone, on an entry and on a Single, through a repeater, a list
 * inside a list, and a field-group list as the editor sends it:
 * - a held resend of a repeater whose ids were stripped, beside stored rows its writer may not
 *   change, is refused for the ids, and nothing slides onto another row when it is published;
 * - rows of a list inside a list keep their values by id when the outer rows are swapped;
 * - removing the only protected instance and adding a new one, with the id the editor gives a new
 *   instance, keeps the protected one and adds the new one.
 */
// Set before the harness boots: signing API keys reads it once.
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
import {
  defineCollection,
  defineFieldGroup,
  defineSingle,
  fieldGroup,
  number,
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

const WRITER = "pairs-by-id-writer";
const MAKER = "pairs-by-id-maker";
const notTheWriter = ({ user }: { user?: { id?: string } | null }) =>
  user?.id !== WRITER;
const ENTITIES = ["entry", "Single"] as const;

describeEachDialect("lists pair by id", dialect => {
  describe.each(STORAGE_MODES)("$name", ({ perLanguageStorage }) => {
    let t: TestNextly;
    let singles = 0;

    const fields = () => [
      text({ name: "title" }),
      // A value the writer may not change on a stored row.
      repeater({
        name: "lines",
        fields: [
          text({ name: "words" }),
          text({ name: "mark", access: { update: notTheWriter } }),
          number({ name: "pieces" }),
        ],
      }),
      repeater({
        name: "sections",
        fields: [
          text({ name: "words" }),
          repeater({
            name: "items",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
        ],
      }),
      fieldGroup({ name: "cards", component: "card", repeatable: true }),
    ];

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        perLanguageStorage,
        fieldGroups: [
          defineFieldGroup({
            slug: "card",
            fields: [
              text({ name: "words" }),
              text({ name: "secret", access: { update: notTheWriter } }),
            ],
          }),
        ],
        collections: [
          defineCollection({
            slug: "paired_pages",
            status: true,
            versions: { drafts: true },
            fields: fields(),
          }),
        ],
        singles: Array.from({ length: 12 }, (_, i) =>
          defineSingle({
            slug: `paired_home_${String(i + 1)}`,
            status: true,
            versions: { drafts: true },
            fields: fields(),
          })
        ),
      });
      for (const person of [WRITER, MAKER]) await superAdminUser(t, person);
    }, 120_000);

    afterAll(async () => {
      await t?.destroy();
    });

    /** A published document of `entity` holding `content`, made by the maker. */
    async function made(entity: (typeof ENTITIES)[number], content: Doc) {
      const maker = await documentRequests(t, MAKER);
      if (entity === "Single") {
        const path = `singles/paired_home_${String(++singles)}`;
        await maker.ok(
          maker.save(path, "en", {
            title: "one",
            ...content,
            status: "published",
          })
        );
        return path;
      }
      const created = await maker.ok(
        maker.send("POST", "collections/paired_pages/entries", {
          title: "one",
          ...content,
          status: "published",
        })
      );
      return `collections/paired_pages/entries/${String(created.id)}`;
    }

    const live = async (path: string, field: string) =>
      (await (await documentRequests(t, MAKER)).read(path, "en"))[
        field
      ] as Doc[];

    describe.each(ENTITIES)("%s", entity => {
      it("refuses a held repeater resend with its ids stripped beside protected rows, and nothing slides", async () => {
        const path = await made(entity, {
          lines: [
            { words: "a", mark: "A" },
            { words: "b", mark: "B" },
          ],
        });
        const before = await live(path, "lines");
        const writer = await documentRequests(t, WRITER);
        const read = await writer.read(path, "en", "&draft=1");
        const answer = await writer.save(path, "en", {
          title: "two",
          lines: [
            { words: "new" },
            ...(read.lines as Doc[]).map(({ id: _id, ...row }) => row),
          ],
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("ROW_ID_REQUIRED");
        // Nothing held: a publish by the maker puts nothing new live, and no value moves.
        await (
          await documentRequests(t, MAKER)
        ).save(path, "en", { status: "published" });
        expect(await live(path, "lines")).toEqual(before);
      });

      it("judges a row the writer adds without an id as theirs: a fraction in a whole-number field is refused", async () => {
        const path = await made(entity, { lines: [{ words: "a", mark: "A" }] });
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1")).lines as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          lines: [read[0], { words: "new", pieces: 1.5 }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBe(400);
        expect(JSON.stringify(answer.json)).toContain("whole number");
      });

      it("keeps each inner row's value by id when the outer rows are swapped", async () => {
        const path = await made(entity, {
          sections: [
            { words: "o1", items: [{ words: "i1", secret: "s1" }] },
            { words: "o2", items: [{ words: "i2", secret: "s2" }] },
          ],
        });
        const before = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).sections as Doc[];
        const writer = await documentRequests(t, WRITER);
        const read = (await writer.read(path, "en", "&draft=1"))
          .sections as Doc[];
        const answer = await writer.save(path, "en", {
          title: "two",
          sections: [read[1], read[0]],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = (
          await (await documentRequests(t, MAKER)).read(path, "en")
        ).sections as Doc[];
        expect(after.map(row => row.id)).toEqual([before[1].id, before[0].id]);
        expect(after.map(row => (row.items as Doc[])[0].secret)).toEqual([
          "s2",
          "s1",
        ]);
      });

      it("keeps the only protected instance removed and adds the new one the editor sends", async () => {
        const path = await made(entity, {
          cards: [{ words: "old", secret: "s" }],
        });
        const [old] = await live(path, "cards");
        const writer = await documentRequests(t, WRITER);
        const answer = await writer.save(path, "en", {
          title: "two",
          // The editor gives a new instance an id of its own when it adds it.
          cards: [{ id: randomUUID(), words: "new" }],
          status: "published",
        });
        expect(answer.status, JSON.stringify(answer.json)).toBeLessThan(300);
        const after = await live(path, "cards");
        expect(after).toContainEqual(
          expect.objectContaining({ id: old.id, secret: "s" })
        );
        expect(after.filter(row => row.words === "new")).toHaveLength(1);
      });
    });
  });
});
