/**
 * An industry word still finds the thing it names under its plain name, in
 * "Find a setting" and the Add panel search. The command search is checked
 * beside its palette (`shell/command-palette.test.tsx`).
 */
import { describe, expect, it } from "vitest";

import { entryMatches, type SettingEntry } from "../inspector/settings-index";
import { filterEntries } from "../panels/add/inserter-palette";
import type { InsertEntry } from "../panels/add/inserter-types";

import { industryWordsFor } from "./industry-words";
import { INDUSTRY_KEYWORDS } from "./words";

/** Every industry word, with the plain word it finds. */
const PAIRS: readonly (readonly [string, string])[] = Object.entries(
  INDUSTRY_KEYWORDS
).flatMap(([word, { keywords }]) =>
  keywords.map(keyword => [keyword, word] as const)
);

/** A setting as "Find a setting" lists it, named and nothing else. */
function setting(label: string): SettingEntry {
  return {
    tab: "style",
    section: "s",
    sectionLabel: "Section",
    id: label,
    label,
    options: [],
    css: [],
    set: false,
  };
}

/** An Add panel entry, named and nothing else. */
function block(label: string): InsertEntry {
  return {
    kind: "block",
    id: `acme/${label}`,
    blockName: `acme/${label.toLowerCase().replace(/\W+/g, "-")}`,
    label,
    description: "",
    keywords: [],
  } as unknown as InsertEntry;
}

describe("the industry words", () => {
  it("are the ones agreed, each finding its plain word", () => {
    expect(PAIRS.map(([keyword, word]) => `${keyword} → ${word}`)).toEqual([
      "class → Shared styles",
      "breakpoint → Screen sizes",
      "z-index → Overlap order",
      "object-fit → Image fit",
      "navigator → Layers",
      "structure → Layers",
      "dynamic data → Connect to a field",
      "bind → Connect to a field",
      "template → Collection templates",
      "token → Variables",
      "insert → Add",
      "nosnippet → Leave this text out of Google's search snippets",
      "search preview → Leave this text out of Google's search snippets",
    ]);
  });

  it.each(PAIRS)("reads %s as asking for %s", (keyword, word) => {
    expect(industryWordsFor(keyword)).toEqual([word]);
  });

  it("reads them however they are typed: case, hyphens, spaces, plurals", () => {
    expect(industryWordsFor("Z-Index")).toEqual(["Overlap order"]);
    expect(industryWordsFor("zindex")).toEqual(["Overlap order"]);
    expect(industryWordsFor("Breakpoints")).toEqual(["Screen sizes"]);
    expect(industryWordsFor("classes")).toEqual(["Shared styles"]);
    expect(industryWordsFor("dynamic-data")).toEqual(["Connect to a field"]);
  });

  it("asks for nothing on any other query", () => {
    expect(industryWordsFor("")).toEqual([]);
    expect(industryWordsFor("padding")).toEqual([]);
    // Only the whole word: a start of one isn't it.
    expect(industryWordsFor("ins")).toEqual([]);
  });
});

describe("Find a setting", () => {
  it.each(PAIRS)("finds a setting named for it by %s", (keyword, word) => {
    expect(entryMatches(setting(word), keyword)).toBe(true);
  });

  it("finds Overlap order by z-index and Image fit by object-fit", () => {
    // Named only: no CSS names on the entries, so the industry word alone
    // finds them.
    expect(entryMatches(setting("Overlap order"), "z-index")).toBe(true);
    expect(entryMatches(setting("Image fit"), "object-fit")).toBe(true);
    expect(entryMatches(setting("Padding"), "z-index")).toBe(false);
  });

  it("finds a plain word only as a whole word: insert finds no Padding", () => {
    expect(entryMatches(setting("Padding"), "insert")).toBe(false);
    expect(entryMatches(setting("Address"), "insert")).toBe(false);
  });
});

describe("the Add panel search", () => {
  it.each(PAIRS)("finds an entry named for it by %s", (keyword, word) => {
    expect(
      filterEntries([block(word)], keyword).map(each => each.label)
    ).toEqual([word]);
  });

  it("shows for insert what says Add, never a word that only holds it", () => {
    const entries = [
      block("Add images"),
      block("Heading"),
      block("Address"),
      block("Padding"),
    ];
    expect(filterEntries(entries, "insert").map(each => each.label)).toEqual([
      "Add images",
    ]);
  });
});
