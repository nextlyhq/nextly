/**
 * Which waiting suggestions have nothing left to wait beside, on each dialect.
 *
 * What separates a right answer from a lossy one: an entry in the trash, or taken there by another
 * one's deletion, can come back, so nothing that waits beside it may be taken for left behind.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { describeEachDialect } from "../../../plugins/__tests__/helpers/dialect-matrix";
import { dispatchCollections } from "../../../dispatcher/handlers/collection-dispatcher";
import {
  createTestNextly,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { ServiceContainer } from "../../../services";
import { aiSuggestionsLeftBehind } from "../ai-suggestions-left-behind";

const AUTHORS = "aileft_authors";
const BOOKS = "aileft_books";

describeEachDialect("a suggestion left behind", dialect => {
  let t: TestNextly;

  beforeAll(async () => {
    vi.stubEnv("NODE_ENV", "development");
    t = await createTestNextly({ dialect });
    // Books are deleted with their author: a Schema Builder relation, the only kind whose key
    // deletes the entries that point at its target.
    const writtenBy = {
      name: "writtenBy",
      type: "relationship",
      options: {
        target: AUTHORS,
        relationType: "manyToOne",
        onDelete: "cascade",
      },
    };
    // Books keep versions: an update's history event comes with one.
    for (const [name, fields, more] of [
      [AUTHORS, [{ name: "name", type: "text" }], {}],
      [BOOKS, [{ name: "title", type: "text" }, writtenBy], { versions: true }],
    ] as const) {
      await dispatchCollections(
        {} as ServiceContainer,
        "createCollection",
        {},
        { name, label: name, fields, ...more }
      );
    }
  }, 300_000);
  afterAll(async () => {
    vi.unstubAllEnvs();
    await t?.destroy();
  });

  const make = async (collection: string, data: Record<string, unknown>) =>
    String((await t.nextly.create({ collection, data })).item.id);

  it("is one whose field is gone, or whose entry is for good: not one in the trash, whoever's deletion took it there", async () => {
    const author = await make(AUTHORS, { name: "Ada" });
    const book = await make(BOOKS, { title: "Notes", writtenBy: author });
    const other = await make(BOOKS, { title: "Other" });
    const left = () =>
      aiSuggestionsLeftBehind([
        { collection: AUTHORS, id: author, field: "name" },
        { collection: BOOKS, id: book, field: "title" },
        { collection: BOOKS, id: other, field: "title" },
        { collection: BOOKS, id: other, field: "renamed" },
        // What can't be told: an entry with no history, and a collection that isn't found.
        { collection: BOOKS, id: "never-there", field: "title" },
        { collection: "aileft_unknown", id: other, field: "title" },
      ]);
    const field = [false, true, false, false];
    expect(await left()).toEqual([false, false, ...field]);

    await t.nextly.delete({ collection: AUTHORS, id: author });
    const books = await t.nextly.find({ collection: BOOKS });
    expect(books.items.map(({ id }) => String(id))).toEqual([other]);
    expect(await left()).toEqual([false, false, ...field]);

    const { item } = await t.nextly.trash.empty({ overrideAccess: true });
    expect(item.removed.map(({ itemId }) => itemId)).toEqual([author]);
    expect(await left()).toEqual([true, true, ...field]);
  });

  it("isn't one whose entry, deleted for good once and made again under its id, is in the trash with another", async () => {
    const TABLE = `dc_${BOOKS}`;
    const first = await make(AUTHORS, { name: "Ada" });
    const book = await make(BOOKS, { title: "Notes", writtenBy: first });
    const [row] = await t.adapter.select<Record<string, unknown>>(TABLE, {
      where: { and: [{ column: "id", op: "=", value: book }] },
    });
    const left = async () =>
      (
        await aiSuggestionsLeftBehind([
          { collection: BOOKS, id: book, field: "title" },
        ])
      )[0];
    await t.nextly.delete({ collection: AUTHORS, id: first });
    await t.nextly.trash.empty({ overrideAccess: true });
    expect(await left()).toBe(true);

    const second = await make(AUTHORS, { name: "Grace" });
    await t.adapter.insert(
      TABLE,
      Object.fromEntries(
        Object.entries(row ?? {}).map(([column, value]) => [
          column,
          value === first ? second : value,
        ])
      )
    );
    await t.nextly.update({
      collection: BOOKS,
      id: book,
      data: { title: "Notes, again", _overwrite: true },
    } as never);
    expect(await left()).toBe(false);
    await t.nextly.delete({ collection: AUTHORS, id: second });
    const books = await t.nextly.find({ collection: BOOKS });
    expect(books.items.map(({ id }) => String(id))).not.toContain(book);
    expect(await left()).toBe(false);
    await t.nextly.trash.empty({ overrideAccess: true });
    expect(await left()).toBe(true);
  });

  it("is told of many entries by as many statements as of one", async () => {
    const ids: string[] = [];
    for (const title of ["One", "Two", "Three", "Four"]) {
      ids.push(await make(BOOKS, { title }));
    }
    const [first = "", ...others] = ids;
    for (const id of ids) await t.nextly.delete({ collection: BOOKS, id });
    const { item } = await t.nextly.trash.empty({ overrideAccess: true });
    expect(item.removed.map(({ itemId }) => itemId).sort()).toEqual(
      [...ids].sort()
    );
    const select = vi.spyOn(t.adapter, "select");
    try {
      const asked = async (of: string[]) => {
        select.mockClear();
        const left = await aiSuggestionsLeftBehind(
          of.map(id => ({ collection: BOOKS, id, field: "title" }))
        );
        expect(left).toEqual(of.map(() => true));
        return select.mock.calls.length;
      };
      const one = await asked([first]);
      expect(one).toBeGreaterThan(0);
      expect(await asked(others)).toBe(one);
    } finally {
      select.mockRestore();
    }
  });
});
