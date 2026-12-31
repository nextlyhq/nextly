import { describe, expect, it } from "vitest";

import { reachableDocsPages } from "./docs-menu.mjs";

/**
 * Each rule of the fumadocs page tree that decides whether a page is reached. Every expected set
 * here is what fumadocs-core 16.16.2's `loader()` and `flattenTree` give for the same files, the
 * calls nextly-site's `/llms-full.txt` build makes.
 */

const reached = (pages, metas = {}) =>
  [...reachableDocsPages({ pages, metas: new Map(Object.entries(metas)) })].sort();

describe("reachableDocsPages", () => {
  it("reaches every page when no folder has a meta.json", () => {
    expect(reached(["index", "a", "guides/b", "guides/deep/c"])).toEqual([
      "a",
      "guides/b",
      "guides/deep/c",
      "index",
    ]);
  });

  it("does not reach a folder the top menu never names, whatever its own meta.json lists", () => {
    expect(
      reached(["index", "cli/login", "data/archive-format/index"], {
        "": { pages: ["index", "cli"] },
        cli: { pages: ["login"] },
        "data/archive-format": { pages: ["index"] },
      })
    ).toEqual(["cli/login", "index"]);
  });

  it("reaches it once each folder on its path is named", () => {
    expect(
      reached(["index", "data/archive-format/index"], {
        "": { pages: ["index", "data"] },
        data: { pages: ["archive-format"] },
        "data/archive-format": { pages: ["index"] },
      })
    ).toEqual(["data/archive-format/index", "index"]);
  });

  it("does not reach a page its folder's list leaves out", () => {
    expect(
      reached(["index", "guides/a", "guides/b"], {
        "": { pages: ["index", "guides"] },
        guides: { pages: ["a"] },
      })
    ).toEqual(["guides/a", "index"]);
  });

  it("reaches a folder's index page without the list naming it", () => {
    expect(
      reached(["index", "guides/index", "guides/a"], {
        "": { pages: ["index", "guides"] },
        guides: { pages: ["a"] },
      })
    ).toEqual(["guides/a", "guides/index", "index"]);
  });

  it("does not give a root folder its index page by default", () => {
    expect(
      reached(["index", "guides/index", "guides/a"], {
        "": { pages: ["index", "guides"] },
        guides: { pages: ["a"], root: true },
      })
    ).toEqual(["guides/a", "index"]);
  });

  it("leaves the top folder's index page out unless a list names it", () => {
    expect(reached(["index", "a"], { "": { pages: ["a"] } })).toEqual(["a"]);
    expect(reached(["index", "a"], { "": { pages: ["...", "a"], pagesIndex: "index" } })).toEqual(
      ["a"]
    );
  });

  it("takes in the rest with ... and z...a, except what ! leaves out", () => {
    expect(
      reached(["index", "a", "b", "c"], { "": { pages: ["index", "...", "!b"] } })
    ).toEqual(["a", "c", "index"]);
    expect(reached(["index", "a", "b"], { "": { pages: ["z...a"] } })).toEqual([
      "a",
      "b",
      "index",
    ]);
  });

  it("puts a folder's items in its place with ...name", () => {
    expect(
      reached(["index", "guides/a", "guides/b"], {
        "": { pages: ["index", "...guides"] },
        guides: { pages: ["a"] },
      })
    ).toEqual(["guides/a", "index"]);
  });

  it("reads separators and links as menu entries, not pages", () => {
    expect(
      reached(["index", "a"], {
        "": { pages: ["index", "---Start---", "[Changelog](/changelog)", "a"] },
      })
    ).toEqual(["a", "index"]);
  });

  it("ignores a name its folder does not hold", () => {
    expect(reached(["index"], { "": { pages: ["index", "missing"] } })).toEqual(["index"]);
  });
});
