/**
 * What is a ceiling and what is not, at both of its ends: what a plugin gives
 * at consent, and what a pass's column holds. Anything not known in full is no
 * ceiling, rather than a wider one with the unknown part left out.
 */
import { describe, expect, it } from "vitest";

import { aiAppCeilingFrom, storedAiAppCeiling } from "../ai-app-ceiling";

/** `count` different slugs, each 50 characters long. */
const slugs = (count: number): string[] =>
  Array.from({ length: count }, (_, n) =>
    `c${String(n).padStart(4, "0")}`.padEnd(50, "x")
  );

/** Values that are not a ceiling, each by what is wrong with it. */
const NOT_A_CEILING: [name: string, value: unknown][] = [
  ["nothing", undefined],
  ["null", null],
  ["a string", "read"],
  ["a list", ["read"]],
  ["no level", { collections: ["posts"] }],
  ["a level core does not know", { level: "publish" }],
  ["a key core does not know", { level: "read", operations: ["site.read"] }],
  ["an empty list of collections", { level: "read", collections: [] }],
  ["null for the collections", { level: "read", collections: null }],
  ["one slug for the collections", { level: "read", collections: "posts" }],
  ["a slug named twice", { level: "read", collections: ["posts", "posts"] }],
  ["a slug in capitals", { level: "read", collections: ["Posts"] }],
  ["an empty slug", { level: "read", collections: [""] }],
  ["a slug that is no string", { level: "read", collections: [7] }],
  [
    "a slug over 50 characters",
    { level: "read", collections: ["p".repeat(51)] },
  ],
  ["501 collections", { level: "read", collections: slugs(501) }],
];

describe("a ceiling given at consent", () => {
  it("is read in one canonical form, whatever order it was given in", () => {
    const given = { collections: ["posts", "pages"], level: "draft" };
    const read = aiAppCeilingFrom(given);
    expect(JSON.stringify(read)).toBe(
      '{"level":"draft","collections":["pages","posts"]}'
    );
    // What it was given is left as it was.
    expect(given.collections).toEqual(["posts", "pages"]);
  });

  it("names no collections when none were given", () => {
    expect(JSON.stringify(aiAppCeilingFrom({ level: "read" }))).toBe(
      '{"level":"read"}'
    );
    expect(
      JSON.stringify(
        aiAppCeilingFrom({ level: "read", collections: undefined })
      )
    ).toBe('{"level":"read"}');
  });

  it("names up to 500 collections, whose text stays within 32 KiB", () => {
    const read = aiAppCeilingFrom({ level: "draft", collections: slugs(500) });
    expect(read?.collections).toHaveLength(500);
    // MySQL's text column holds 64 KiB.
    expect(Buffer.byteLength(JSON.stringify(read), "utf8")).toBeLessThan(
      32 * 1024
    );
  });

  it.each(NOT_A_CEILING)("is refused as %s", (_name, value) => {
    expect(aiAppCeilingFrom(value)).toBeNull();
  });
});

describe("a stored ceiling", () => {
  it("is read back from its text", () => {
    const ceiling = { level: "draft", collections: ["pages", "posts"] };
    expect(storedAiAppCeiling(JSON.stringify(ceiling))).toEqual(ceiling);
  });

  it("is none when the column holds none, or a text that is not JSON", () => {
    for (const value of [null, undefined, "", "read", '{"level":"read"', 7]) {
      expect(storedAiAppCeiling(value)).toBeNull();
    }
  });

  it.each(NOT_A_CEILING.filter(([, value]) => value !== undefined))(
    "is none when the text holds %s",
    (_name, value) => {
      expect(storedAiAppCeiling(JSON.stringify(value))).toBeNull();
    }
  );
});
