/**
 * Restoring a version that records no language, and holds a group and a list without their texts:
 * neither is restored, and the field read rules of the person restoring are asked with both in
 * place, as a read of the version asks them. A field such a rule hides is left out too, and stays
 * as the draft has it. Server code restoring for no person has no rules to ask, and leaves the
 * group and the list out all the same.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { superAdminUser } from "../../../__tests__/fixtures/permission-holders";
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
import { parsedValue } from "../../../shared/lib/json-column-value";
import {
  documentRequests,
  type Doc,
} from "../../field-groups/__tests__/helpers/document-requests";
import { restoreVersion } from "../restore-version";

// Set before the modules load: signing API keys reads it once.
vi.hoisted(() => {
  process.env.NEXTLY_SECRET ??=
    "test-secret-must-be-at-least-32-characters-long!!";
});

perLanguageStorageSuite();

const PAGES = "judged_pages";
const HOME = "judged_home";
/** Whom the rules below are for; anyone else reads every field. */
const READER = "judged-reader";
const KINDS = ["a Single", "an entry"] as const;

const held = (value: unknown): unknown =>
  typeof value === "string" ? parsedValue(value) : value;
/** A number the reader may see unless `hides` says the document's other values hide it. */
const hiddenWhere = (name: string, hides: (data: Doc) => boolean) =>
  number({
    name,
    access: {
      read: ({ req, data }) =>
        req.user?.id !== READER || !hides((data ?? {}) as Doc),
    },
  });
const inner = () => [text({ name: "words" }), number({ name: "size" })];
const fields = () => [
  text({ name: "title" }),
  number({ name: "price" }),
  group({ name: "box", fields: inner() }),
  repeater({ name: "lines", fields: inner() }),
  group({
    name: "guarded",
    access: { read: ({ req }) => req.user?.id !== READER },
    fields: inner(),
  }),
  // The reader may see the group, and not the number in it.
  group({
    name: "partly",
    fields: [text({ name: "words" }), hiddenWhere("size", () => true)],
  }),
  hiddenWhere("bySize", ({ box }) => (held(box) as Doc | null)?.size === 1),
  hiddenWhere("byText", ({ box }) => {
    const inBox = held(box) as Doc | null | undefined;
    return !!inBox && inBox.words !== "open";
  }),
  hiddenWhere(
    "byRows",
    ({ lines }) => ((held(lines) ?? []) as unknown[]).length === 2
  ),
  // The reader may not change it on a document whose group holds 1.
  number({
    name: "changedBySize",
    access: {
      update: ({ req, data }) =>
        req.user?.id !== READER ||
        (held((data as Doc | undefined)?.box) as Doc | null)?.size !== 1,
    },
  }),
];
const RULED = ["bySize", "byText", "byRows"] as const;
const kept = { status: true, versions: { drafts: true }, fields: fields() };
const values = (words: string, size: number): Doc => ({
  title: words,
  price: size,
  box: { words, size },
  lines: [
    { words, size },
    { words, size },
  ],
  guarded: { words, size },
  partly: { words, size },
  bySize: size,
  byText: size,
  byRows: size,
  changedBySize: size,
});
const pick = (doc: Doc, names: readonly string[]) =>
  Object.fromEntries(names.map(name => [name, doc[name]]));

describeEachDialect("a restore by a person with read rules", dialect => {
  describe.each([
    { site: "on a site with no languages", locales: undefined },
    { site: "in one of two languages", locales: ["en", "de"] },
  ])("$site", ({ locales }) => {
    let t: TestNextly;
    let maker: string;
    let made = 0;
    const localized = locales !== undefined;
    const at = (more = "") =>
      `?${localized ? "locale=en&fallback-locale=none&" : ""}${more}`;

    beforeAll(async () => {
      t = await createTestNextly({
        dialect,
        ...(locales ? { localization: { locales, defaultLocale: "en" } } : {}),
        singles: Array.from({ length: 5 }, (_, test) =>
          defineSingle({ slug: `${HOME}_${test}`, localized, ...kept })
        ),
        collections: [defineCollection({ slug: PAGES, localized, ...kept })],
      });
      maker = await superAdminUser(t, "editor");
      await superAdminUser(t, READER);
    }, 60_000);
    afterAll(async () => {
      await t?.destroy();
    });

    /** A live document, all saying "first" and 1 in a version without a language, "today" and 9 now. */
    async function documentOf(kind: (typeof KINDS)[number]) {
      const boss = await documentRequests(t, maker);
      const reader = await documentRequests(t, READER);
      made += 1;
      let path = `singles/${HOME}_${made % 5}`;
      const save = (body: Doc) =>
        boss.ok(
          boss.send("PATCH", `${path}${at()}`, { ...body, _overwrite: true })
        );
      const first = { ...values("first", 1), status: "draft" };
      if (kind === "a Single") {
        await save(first);
      } else {
        path = `collections/${PAGES}/entries`;
        const entry = await boss.ok(
          boss.send("POST", `${path}${at()}`, {
            ...first,
            slug: `page-${made}`,
          })
        );
        path = `${path}/${String(entry.id)}`;
      }
      await boss.ok(
        boss.publish(path, { locales: locales ? ["en"] : [], shared: true })
      );
      const { json } = await boss.send("GET", `${path}/versions?limit=50`);
      const { versionNo } = ((json.items ?? json.data) as Doc[]).find(
        version => version.status === "published"
      ) as Doc;
      // Today's word is the one `byText` allows, which the version's group doesn't hold.
      await save({ ...values("today", 9), box: { words: "open", size: 9 } });
      const draft = () =>
        boss.ok(boss.send("GET", `${path}${at("draft=true&status=all")}`));
      const version = `${path}/versions/${String(versionNo)}`;
      const restore = async (chosen?: string[]) =>
        reader.send("POST", `${version}/restore`, {
          _overwrite: true,
          ...(chosen ? { fields: chosen } : {}),
        });
      const { id } = await draft();
      /** The restore as server code asks for it, for no person. */
      const restoreForNoOne = () =>
        restoreVersion({
          scopeKind: kind === "a Single" ? "single" : "collection",
          slug: path.split("/")[1],
          entryId: String(id),
          versionNo: Number(versionNo),
          version: { _overwrite: true },
        });
      return { reader, draft, restore, restoreForNoOne, version };
    }

    describe.each(KINDS)("of %s", kind => {
      it("leaves out what a version read hides from them, each field named once", async () => {
        const { reader, draft, restore, version } = await documentOf(kind);
        const { snapshot } = await reader.ok(reader.send("GET", version));
        // What this rests on: the version holds the number and the rows, and no text.
        expect(held((snapshot as Doc).box)).toEqual({ size: 1 });
        expect(held((snapshot as Doc).lines)).toHaveLength(2);
        expect(held((snapshot as Doc).partly)).toEqual({});
        for (const name of [...RULED, "guarded"]) {
          expect(snapshot).not.toHaveProperty(name);
        }

        const { status, json } = await restore();

        expect(status, JSON.stringify(json)).toBe(200);
        const after = await draft();
        expect(pick(after, RULED)).toEqual({ bySize: 9, byText: 9, byRows: 9 });
        expect(after.price).toBe(1);
        // A write rule is asked about what is written, which the group isn't.
        expect(after.changedBySize).toBe(1);
        const left = (json.droppedFields as string[]).filter(
          name => name in values("", 0) && name !== "title"
        );
        expect([...left].sort()).toEqual(
          [...RULED, "box", "guarded", "lines", "partly"].sort()
        );
      });

      it("leaves the group and the list out for server code too", async () => {
        const { draft, restoreForNoOne } = await documentOf(kind);
        const before = await draft();

        const { droppedFields } = await restoreForNoOne();

        const after = await draft();
        const texts = ["box", "lines", "guarded", "partly"];
        expect(pick(after, texts)).toEqual(pick(before, texts));
        expect(droppedFields).toEqual(expect.arrayContaining(texts));
        // No rule hides anything from it.
        expect(pick(after, RULED)).toEqual({ bySize: 1, byText: 1, byRows: 1 });
      });

      it("answers a choice of those fields as nothing to restore", async () => {
        const { draft, restore } = await documentOf(kind);
        const before = await draft();

        for (const chosen of [
          ["box"],
          ["lines", "guarded", "partly"],
          [...RULED],
        ]) {
          const { status, json } = await restore(chosen);

          expect(status).toBe(400);
          expect(JSON.stringify(json)).toContain("NOTHING_TO_RESTORE");
        }
        expect(await draft()).toEqual(before);
      });
    });
  });
});
