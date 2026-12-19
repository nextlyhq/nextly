/**
 * An editor that keeps unsaved edits over a newer copy of the document relies
 * on one thing: whatever it sends next names the version the edits began from,
 * and the server refuses it.
 *
 * So each way an editor stores its edits is asked here, for an entry and a
 * Single, as a draft and as a pending change over a live document: a save, a
 * save that publishes with it, and a publish of the status alone. Somebody
 * else's save lands in the same second as the copy the edits began from, the
 * case a time kept to the second can't tell.
 *
 * @module domains/versions/__tests__/kept-edits-are-refused.integration.test
 */
import { afterEach, describe, expect, it } from "vitest";

import { defineCollection, defineSingle, text } from "../../../config";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { CollectionsHandler } from "../../../services/collections-handler";
import type { SingleEntryService } from "../../singles/services/single-entry-service";

let current: TestNextly | undefined;
afterEach(async () => {
  await current?.destroy();
  current = undefined;
});

const POSTS = "ke_posts";
const BANNER = "ke_banner";

type Doc = Record<string, unknown>;

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({
    dialect,
    collections: [
      defineCollection({
        slug: POSTS,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "words" })],
      }),
    ],
    singles: [
      defineSingle({
        slug: BANNER,
        status: true,
        versions: { drafts: true },
        fields: [text({ name: "words" })],
      }),
    ],
  });
  // A PostgreSQL or MySQL leg that silently booted SQLite would prove nothing
  // about those databases.
  expect(current.adapter.dialect).toBe(dialect);
  return current;
}

/** One document, as an editor reads it (its pending change over it) and writes it. */
interface Document {
  read: () => Promise<Doc>;
  write: (data: Doc) => Promise<Doc>;
}

async function postOf(t: TestNextly): Promise<Document> {
  const handler = t.getService("collectionsHandler") as CollectionsHandler;
  const created = await handler.createEntry(
    { collectionName: POSTS, overrideAccess: true },
    { title: "A post", words: "Opened" }
  );
  const id = String((created.data as Doc).id);
  return {
    read: async () =>
      (await t.nextly.findByID({
        collection: POSTS as never,
        id,
        draft: true,
        overrideAccess: true,
      } as never)) as Doc,
    write: async data =>
      (await handler.updateEntry(
        { collectionName: POSTS, entryId: id, overrideAccess: true },
        data
      )) as unknown as Doc,
  };
}

async function bannerOf(t: TestNextly): Promise<Document> {
  const singles = t.getService(
    "singleEntryService"
  ) as unknown as SingleEntryService;
  const write = async (data: Doc) =>
    (await singles.update(BANNER, data, {
      overrideAccess: true,
    })) as unknown as Doc;
  await write({ words: "Opened", _overwrite: true });
  return {
    read: async () => {
      const read = await singles.get(BANNER, {
        overrideAccess: true,
        includeWorkingDraft: true,
        status: "all",
      } as never);
      return (read as { data: Doc }).data;
    },
    write,
  };
}

const ACTIONS: [string, Doc][] = [
  ["a save", { words: "Mine" }],
  ["a save that publishes", { words: "Mine", status: "published" }],
  ["a publish of the status alone", { status: "published" }],
];

describe.each(getConfiguredTestDialects())(
  "edits kept over a newer copy, as the server judges them (%s)",
  dialect => {
    describe.each([
      ["an entry", postOf],
      ["a Single", bannerOf],
    ])("on %s", (_, documentOf) => {
      it.each([
        ["a draft", false],
        ["a pending change over a live document", true],
      ])(
        "refuses each way of storing them, over %s saved since in the same second",
        async (_standing, live) => {
          const { read, write } = await documentOf(await boot(dialect));
          const stored = async (data: Doc) => {
            const result = await write({ ...data, _overwrite: true });
            expect(result.success, JSON.stringify(result)).toBe(true);
            return read();
          };
          if (live) await stored({ status: "published" });

          // The second a copy was written in: some are kept no finer.
          const second = (doc: Doc) =>
            Math.floor(new Date(String(doc.updatedAt)).getTime() / 1000);
          const round = async () => ({
            opened: await stored({ words: "Opened again" }),
            theirs: await stored({ words: "Theirs" }),
          });
          let last = await round();
          for (
            let n = 0;
            n < 5 && second(last.opened) !== second(last.theirs);
            n++
          ) {
            last = await round();
          }
          expect(second(last.theirs)).toBe(second(last.opened));
          expect(last.theirs._rev).not.toBe(last.opened._rev);

          for (const [action, data] of ACTIONS) {
            const refused = (await write({
              ...data,
              _rev: String(last.opened._rev),
            }).catch((error: unknown) => error)) as Doc;
            expect(refused.success, action).not.toBe(true);
            expect(String(refused.message), action).toContain(
              "This document changed since the version you gave"
            );
            expect(await read(), action).toMatchObject({
              words: "Theirs",
              status: live ? "published" : "draft",
              _rev: last.theirs._rev,
            });
          }
        }
      );
    });
  }
);
