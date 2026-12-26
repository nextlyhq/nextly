/**
 * What a full check remembers of the entries its pages link to: each once,
 * by language, collection and id, and nothing past the check's own work. Which
 * fields of a page visitors may read is asked for each page.
 */
import type { PageRelatedRequest } from "@nextlyhq/plugin-sdk";
import { beforeEach, expect, it, vi } from "vitest";

import { relatedEntriesFor, withRelatedReadOnce } from "../related-once";

/** What a visitor may read, by collection and id; the name says the language. */
const held: Record<string, string[]> = {
  people: ["sara", "omar"],
  topics: ["sara"],
};
const failing = new Set<string>();
/** The fields of a page no visitor may read. */
const refused = new Set<string>();

/**
 * Core's read: a field no visitor may read is absent, and so is a collection
 * nothing was asked of or whose read fails.
 */
const read = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/plugin-sdk", () => ({ readRelatedEntries: read }));

const pageIn = (locale: string) => ({
  locale,
  source: { kind: "entry" as const, collection: "posts", entry: { id: "p1" } },
});

beforeEach(() => {
  failing.clear();
  refused.clear();
  read.mockReset();
  read.mockImplementation(
    async (
      { locale }: ReturnType<typeof pageIn>,
      requests: PageRelatedRequest[]
    ) =>
      Object.fromEntries(
        requests
          .filter(({ field }) => !refused.has(field))
          .map(({ field, collection, ids }) => [
            field,
            ids.length === 0 || failing.has(collection)
              ? {}
              : {
                  [collection]: Object.fromEntries(
                    ids
                      .filter(id => held[collection]?.includes(id))
                      .map(id => [
                        id,
                        { id, title: `${collection} ${id} ${locale}` },
                      ])
                  ),
                },
          ])
      )
  );
});

/** What `field` of a page names of `ids`. */
const ask = async (
  ids: string[],
  { locale = "en", collection = "people", field = "author" } = {}
) =>
  (await relatedEntriesFor(pageIn(locale), [{ field, collection, ids }]))[
    field
  ]?.[collection];
/** The ids each read of core asked for. */
const idsRead = () =>
  read.mock.calls.map(([, requests]) =>
    (requests as PageRelatedRequest[]).flatMap(({ ids }) => ids)
  );

it("reads each entry once, and one no visitor may read once too", async () => {
  await withRelatedReadOnce(async () => {
    expect(await ask(["sara", "draft"])).toEqual({
      sara: { id: "sara", title: "people sara en" },
    });
    expect(await ask(["draft", "omar", "sara"])).toEqual({
      omar: { id: "omar", title: "people omar en" },
      sara: { id: "sara", title: "people sara en" },
    });
    await ask(["sara", "omar", "draft"]);
  });
  // The last page names nothing new, and its field is asked about all the same.
  expect(idsRead()).toEqual([["sara", "draft"], ["omar"], []]);
});

it("names a known entry only through a field of the page visitors may read", async () => {
  await withRelatedReadOnce(async () => {
    expect(await ask(["sara"])).toHaveProperty("sara");
    refused.add("reviewer");
    expect(await ask(["sara"], { field: "reviewer" })).toBeUndefined();
    expect(
      await relatedEntriesFor(pageIn("en"), [
        { field: "reviewer", collection: "people", ids: ["sara"] },
        { field: "author", collection: "people", ids: ["sara"] },
      ])
    ).toEqual({
      author: { people: { sara: { id: "sara", title: "people sara en" } } },
    });
  });
});

it("asks for an entry again where it was first linked by a field no visitor may read", async () => {
  refused.add("reviewer");
  await withRelatedReadOnce(async () => {
    expect(await ask(["sara"], { field: "reviewer" })).toBeUndefined();
    expect(await ask(["sara"])).toHaveProperty("sara");
  });
});

it("keeps languages and collections apart", async () => {
  await withRelatedReadOnce(async () => {
    for (const locale of ["en", "de", "fr", "en"]) {
      expect((await ask(["sara"], { locale }))?.sara?.title).toBe(
        `people sara ${locale}`
      );
    }
    expect((await ask(["sara"], { collection: "topics" }))?.sara?.title).toBe(
      "topics sara en"
    );
  });
  expect(idsRead().filter(ids => ids.length > 0)).toHaveLength(4);
});

it("asks again for a collection whose read failed", async () => {
  await withRelatedReadOnce(async () => {
    failing.add("people");
    // Absent, as core answers: nothing says that visitors may not read it.
    expect(await ask(["sara"])).toBeUndefined();
    failing.clear();
    expect(await ask(["sara"])).toHaveProperty("sara");
  });
});

it("remembers none as missing that core did not read, past a page's first hundred", async () => {
  const many = Array.from({ length: 100 }, (_, at) => `t${at}`);
  // As core cuts them.
  const all = read.getMockImplementation();
  read.mockImplementationOnce(async (page, [request]) =>
    all?.(page, [{ ...request, ids: request.ids.slice(0, 100) }])
  );
  await withRelatedReadOnce(async () => {
    expect((await ask([...many, "sara"]))?.sara).toBeUndefined();
    expect(await ask(["sara"])).toHaveProperty("sara");
  });
});

it("remembers nothing outside a check, nor from one check to the next", async () => {
  await ask(["sara"]);
  await ask(["sara"]);
  await withRelatedReadOnce(() => ask(["sara"]));
  await withRelatedReadOnce(() => ask(["sara"]));
  // A preview asked for while a check runs reads afresh.
  let finish = () => {};
  const check = withRelatedReadOnce(async () => {
    await ask(["sara"]);
    await new Promise<void>(resolve => (finish = resolve));
  });
  await ask(["sara"]);
  finish();
  await check;
  expect(idsRead()).toEqual(Array.from({ length: 6 }, () => ["sara"]));
});
