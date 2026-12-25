/**
 * Restoring a version that holds a group or a list without its texts, as publishing a choice of
 * what goes live, or taking a language offline, records it: such a group or list stays as the draft
 * has it, whole, its numbers included, and the answer names it. Everything else the version holds
 * is restored.
 *
 * Broken by a text the draft held that is missing or replaced after the restore, by a group that is
 * left out though the version holds its texts, and by one left out that the answer doesn't name.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { perLanguageStorageSuite } from "../../../__tests__/storage-layout";
import {
  defineCollection,
  defineSingle,
  group,
  number,
  repeater,
  text,
} from "../../../config";
import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import { VERSIONS_TABLE } from "../../../schemas/versions/types";
import { parsedValue } from "../../../shared/lib/json-column-value";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";

// Set before the modules load: signing API keys reads it once.
vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});

perLanguageStorageSuite();

const PAGES = "held_pages";
const STATES = ["live, with a draft waiting", "live", "not live"] as const;
const KINDS = ["a Single", "an entry"] as const;
/** One Single for each test: its history starts empty. */
const singleSlug = (test: number) => `held_home_${test}`;

const inner = () => [
  text({ name: "words" }),
  number({ name: "size" }),
  group({ name: "deep", fields: [text({ name: "words" })] }),
];
const fields = () => [
  text({ name: "title" }),
  number({ name: "price" }),
  group({ name: "box", fields: inner() }),
  repeater({ name: "lines", fields: inner() }),
  // No text of its own, only in the group inside.
  group({
    name: "frame",
    fields: [
      number({ name: "size" }),
      group({ name: "deep", fields: [text({ name: "words" })] }),
    ],
  }),
  // Neither holds a translatable text, so every version holds them whole.
  group({ name: "numbers", fields: [number({ name: "size" })] }),
  group({
    name: "codes",
    fields: [text({ name: "words", localized: false })],
  }),
];
const kept = {
  status: true,
  versions: { drafts: true },
};

const level = (words: string, size: number) => ({
  words,
  size,
  deep: { words },
});
/** The document's values, every text saying `words` and every number `size`. */
const values = (words: string, size: number, rows: unknown[] = []): Doc => ({
  title: words,
  price: size,
  box: level(words, size),
  lines: [0, 1].map(row => ({
    ...(rows[row] ? { id: rows[row] } : {}),
    ...level(`${words} ${row}`, size),
  })),
  frame: { size, deep: { words } },
  numbers: { size },
  codes: { words },
});
/** A stored or read value without the ids a list's rows carry. */
const plain = (value: unknown): unknown => {
  const asJson = typeof value === "string" && /^[[{]/.test(value);
  const read = asJson ? parsedValue(value) : value;
  if (Array.isArray(read)) return read.map(plain);
  if (read === null || typeof read !== "object") return read;
  return Object.fromEntries(
    Object.entries(read)
      .filter(([key]) => key !== "id")
      .map(([key, inside]) => [key, plain(inside)])
  );
};
const shown = (doc: Doc) =>
  Object.fromEntries(
    Object.keys(values("", 0)).map(name => [name, plain(doc[name])])
  );

describeEachDialect("restoring a version without its texts", dialect => {
  describe.each([
    { site: "on a site with no languages", locales: undefined },
    { site: "in one of two languages", locales: ["en", "de"] },
  ])("$site", ({ locales }) => {
    let t: TestNextly;
    let boss: Awaited<ReturnType<typeof documentRequests>>;
    let made = 0;
    const localized = locales !== undefined;
    const at = (more = "") =>
      `?${localized ? "locale=en&fallback-locale=none&" : ""}${more}`;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        ...(locales ? { localization: { locales, defaultLocale: "en" } } : {}),
        singles: Array.from({ length: 28 }, (_, test) =>
          defineSingle({
            slug: singleSlug(test),
            localized,
            ...kept,
            fields: fields(),
          })
        ),
        collections: [
          defineCollection({
            slug: PAGES,
            localized,
            ...kept,
            fields: fields(),
          }),
        ],
      });
      boss = await documentRequests(t);
    }, 60_000);
    afterAll(async () => {
      await t?.destroy();
    });

    /** A document in `state`, whose oldest published version holds no texts. */
    async function documentIn(
      kind: (typeof KINDS)[number],
      state: (typeof STATES)[number],
      first: Doc = values("first", 1)
    ) {
      made += 1;
      let path = `singles/${singleSlug(made)}`;
      const save = (body: Doc) =>
        boss.ok(
          boss.send("PATCH", `${path}${at()}`, { ...body, _overwrite: true })
        );
      if (kind === "a Single") {
        await save({ ...first, status: "draft" });
      } else {
        path = `collections/${PAGES}/entries`;
        const entry = await boss.ok(
          boss.send("POST", `${path}${at()}`, {
            ...first,
            slug: `page-${made}`,
            status: "draft",
          })
        );
        path = `${path}/${String(entry.id)}`;
      }
      const parts = { locales: locales ? ["en"] : [], shared: true };
      await boss.ok(boss.publish(path, parts));
      const { json } = await boss.send("GET", `${path}/versions?limit=50`);
      const { versionNo } = ((json.items ?? json.data) as Doc[]).find(
        version => version.status === "published"
      ) as Doc;
      const draft = () =>
        boss.ok(boss.send("GET", `${path}${at("draft=true&status=all")}`));
      const rows = ((parsedValue((await draft()).lines) ?? []) as Doc[]).map(
        row => row.id
      );
      if (state === "not live") {
        await save({ status: "draft" });
        await save({ ...values("today", 9, rows), status: "draft" });
      } else {
        await save({ ...values("today", 9, rows), status: "published" });
      }
      if (state === "live, with a draft waiting") {
        await save(values("waiting", 10, rows));
      }
      const restore = async (chosen?: string[]) => {
        const { _rev } = await draft();
        return boss.send(
          "POST",
          `${path}/versions/${String(versionNo)}/restore`,
          {
            _rev,
            ...(chosen ? { fields: chosen } : {}),
          }
        );
      };
      return { path, rows, save, draft, restore };
    }

    describe.each(KINDS)("%s", kind => {
      it.each(STATES)(
        "that is %s keeps the group and the list as its draft has them",
        async state => {
          const { draft, restore, save } = await documentIn(kind, state);
          const before = shown(await draft());

          const { status, json } = await restore();

          expect(status, JSON.stringify(json)).toBe(200);
          expect(json.droppedFields).toEqual(
            expect.arrayContaining(["box", "lines"])
          );
          const after = shown(await draft());
          expect(after.box).toEqual(before.box);
          expect(after.lines).toEqual(before.lines);
          // What the version does hold comes back.
          expect(after).toMatchObject({
            price: 1,
            numbers: { size: 1 },
            codes: { words: "first" },
          });
          await save({ status: "published" });
          expect(shown(await draft())).toEqual(after);
        }
      );

      it("keeps a group inside that was filled after the version", async () => {
        const { draft, restore } = await documentIn(
          kind,
          "live, with a draft waiting",
          {
            title: "first",
            price: 1,
            box: { words: "first" },
            lines: [],
            frame: { size: 1 },
          }
        );
        const before = shown(await draft());

        const { status, json } = await restore();

        expect(status, JSON.stringify(json)).toBe(200);
        expect(json.droppedFields).toEqual(
          expect.arrayContaining(["box", "frame"])
        );
        const { box, frame } = shown(await draft());
        expect({ box, frame }).toEqual({
          box: before.box,
          frame: before.frame,
        });
      });

      it("leaves a row out of the list that the draft no longer has", async () => {
        const { draft, restore, rows, save } = await documentIn(
          kind,
          "live, with a draft waiting"
        );
        await save({ lines: [{ id: rows[1], ...level("left", 3) }] });

        expect((await restore()).status).toBe(200);

        expect(shown(await draft()).lines).toEqual([level("left", 3)]);
      });

      it("refuses the group asked for alone, and changes nothing", async () => {
        const { draft, restore } = await documentIn(
          kind,
          "live, with a draft waiting"
        );
        const before = shown(await draft());

        const { status, json } = await restore(["box"]);

        expect(status).toBe(400);
        expect(JSON.stringify(json)).toContain("NOTHING_TO_RESTORE");
        expect(shown(await draft())).toEqual(before);
      });

      it("restores a list recorded with its texts and without its rows' ids", async () => {
        const { draft, path, rows, save } = await documentIn(kind, "live");
        const recorded = values("recorded", 2);
        await save({ ...values("recorded", 2, rows), status: "published" });
        const { json } = await boss.send("GET", `${path}/versions?limit=1`);
        const [version] = (json.items ?? json.data) as Doc[];
        // As a version recorded no language and no ids before rows were given any.
        await t.adapter.update(
          VERSIONS_TABLE,
          { snapshot: recorded, locale: null },
          { and: [{ column: "id", op: "=", value: String(version.id) }] }
        );
        await save(values("waiting", 10, rows));

        const { _rev } = await draft();
        const restored = await boss.send(
          "POST",
          `${path}/versions/${String(version.versionNo)}/restore`,
          { _rev }
        );

        expect(restored.status, JSON.stringify(restored.json)).toBe(200);
        const { lines, box, frame } = shown(await draft());
        expect({ lines, box, frame }).toEqual({
          lines: recorded.lines,
          box: recorded.box,
          frame: recorded.frame,
        });
      });

      it("restores a version that holds its texts, an emptied one included", async () => {
        const { draft, path, rows, save } = await documentIn(kind, "live");
        const emptied = {
          ...values("emptied", 2, rows),
          box: { words: null, size: 2, deep: { words: null } },
          frame: { size: 2, deep: { words: null } },
        };
        await save({ ...emptied, status: "published" });
        const { json } = await boss.send("GET", `${path}/versions?limit=1`);
        const [{ versionNo }] = (json.items ?? json.data) as Doc[];
        await save(values("waiting", 10, rows));

        const { _rev } = await draft();
        const restored = await boss.send(
          "POST",
          `${path}/versions/${String(versionNo)}/restore`,
          { _rev }
        );

        expect(restored.status).toBe(200);
        expect(shown(await draft())).toEqual(shown(emptied));
      });
    });
  });
});
