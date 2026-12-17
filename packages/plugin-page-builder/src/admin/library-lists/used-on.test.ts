/**
 * The "Used on" column's words and the batched read behind it.
 *
 * The words: one page, several, none, and a count that stopped at a bound
 * said as "at least", never as the bare number (which reads as barely used).
 *
 * The read: every row's cell asks for its own component, and the cells of one
 * list page are answered by ONE request naming them all, never one per row; a
 * page longer than one request holds is split; a component the answer leaves
 * out reads as unknown; a failed request fails each cell it carried.
 */
import { describe, expect, it, vi } from "vitest";

import { USED_ON_MAX_IDS } from "../../library-lists-contract";

import {
  batchedReader,
  entriesUsedOnWords,
  pagesUsedOnNote,
  pagesUsedOnWords,
} from "./used-on";

describe("the Used on words", () => {
  it("says the pages a component is used on", () => {
    expect(pagesUsedOnWords({ pages: 1, floor: false })).toBe("1 page");
    expect(pagesUsedOnWords({ pages: 3, floor: false })).toBe("3 pages");
    expect(pagesUsedOnWords({ pages: 0, floor: false })).toBe("Not used");
  });

  it("says a count that stopped at a bound as at least that many", () => {
    expect(pagesUsedOnWords({ pages: 500, floor: true })).toBe(
      "At least 500 pages"
    );
  });

  it("says a count that found none but could not check every page as none found, with why", () => {
    // Not "Not used": the pages it could not check may use it. Not "At least
    // 0 pages" either, which says nothing.
    expect(pagesUsedOnWords({ pages: 0, floor: true })).toBe("None found");
    expect(pagesUsedOnNote({ pages: 0, floor: true })).toBe(
      "Some pages couldn't be checked"
    );
    // Only that case: a found count keeps its own words, with no note.
    expect(pagesUsedOnNote({ pages: 500, floor: true })).toBeUndefined();
    expect(pagesUsedOnNote({ pages: 0, floor: false })).toBeUndefined();
  });

  it("says the entries a template draws", () => {
    expect(entriesUsedOnWords(1)).toBe("1 entry");
    expect(entriesUsedOnWords(51)).toBe("51 entries");
    expect(entriesUsedOnWords(0)).toBe("Not used");
  });
});

describe("batchedReader", () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0));

  it("answers the cells of one page with one request naming them all", async () => {
    const read = vi.fn(async (ids: readonly string[]) =>
      Object.fromEntries(ids.map(id => [id, `count of ${id}`]))
    );
    const load = batchedReader(read, USED_ON_MAX_IDS);
    const answers = Promise.all(["a", "b", "a", "c"].map(id => load(id)));
    await flush();
    expect(await answers).toEqual([
      "count of a",
      "count of b",
      "count of a",
      "count of c",
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(["a", "b", "c"]);
  });

  it("splits a page longer than one request holds", async () => {
    const read = vi.fn(async (ids: readonly string[]) =>
      Object.fromEntries(ids.map(id => [id, id]))
    );
    const load = batchedReader(read, 2);
    const answers = Promise.all(["a", "b", "c"].map(id => load(id)));
    await flush();
    expect(await answers).toEqual(["a", "b", "c"]);
    expect(read.mock.calls).toEqual([[["a", "b"]], [["c"]]]);
  });

  it("answers null for a component the answer leaves out", async () => {
    const load = batchedReader(async () => ({ a: 1 }), 10);
    const answers = Promise.all([load("a"), load("hidden")]);
    await flush();
    expect(await answers).toEqual([1, null]);
  });

  it("fails each cell a failed request carried", async () => {
    const load = batchedReader(async () => {
      throw new Error("refused");
    }, 10);
    const failed = expect(load("a")).rejects.toThrow("refused");
    await flush();
    await failed;
  });

  it("starts a new request for cells asked after one was sent", async () => {
    const read = vi.fn(async (ids: readonly string[]) =>
      Object.fromEntries(ids.map(id => [id, id]))
    );
    const load = batchedReader(read, 10);
    const first = load("a");
    await flush();
    await first;
    const second = load("b");
    await flush();
    expect(await second).toBe("b");
    expect(read.mock.calls).toEqual([[["a"]], [["b"]]]);
  });
});
