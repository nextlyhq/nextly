/**
 * A delete of an entry is asked in each language it holds, each time told
 * that one and the whole set, so a rule may judge the set itself (allow a
 * delete only of an entry in one language, say). The sets a delete asks are
 * therefore each entry's whole set, and an answer found for one set never
 * stands for another.
 *
 * What would separate this from a plausibly broken grouping: one that keeps
 * the languages found allowed one by one, and so asks an English and German
 * entry only in German once an English-only one was allowed, told German
 * alone; and one that merges every entry's languages into one set.
 */
import { describe, expect, it } from "vitest";

import { languageSetKey, languageSetsToAsk } from "../language-sets";

describe("the sets of languages a delete is asked in", () => {
  it("asks an entry's whole set even where one of its languages was allowed for another set", () => {
    const each = new Map([
      ["b1", ["en"]],
      ["b2", ["en", "de"]],
    ]);
    const held = new Set<string>();
    const first = languageSetsToAsk(each, ["b1"], held);
    expect(first).toEqual([["en"]]);
    for (const set of first) held.add(languageSetKey(set));

    expect(languageSetsToAsk(each, ["b2"], held)).toEqual([["en", "de"]]);
  });

  it("keeps each entry's set apart rather than merging them", () => {
    const each = new Map([
      ["b1", ["en"]],
      ["b2", ["de"]],
      ["b3", ["de", "en"]],
    ]);
    expect(languageSetsToAsk(each, ["b1", "b2", "b3"], new Set())).toEqual([
      ["en"],
      ["de"],
      ["de", "en"],
    ]);
  });

  it("asks a set once, whatever order its languages were read in, and not at all once allowed", () => {
    const each = new Map([
      ["b1", ["en", "de"]],
      ["b2", ["de", "en"]],
    ]);
    expect(languageSetsToAsk(each, ["b1", "b2"], new Set())).toEqual([
      ["en", "de"],
    ]);
    expect(
      languageSetsToAsk(
        each,
        ["b1", "b2"],
        new Set([languageSetKey(["de", "en"])])
      )
    ).toEqual([]);
  });

  it("asks an entry holding no language as the empty set, once", () => {
    const each = new Map([["b1", [] as string[]]]);
    expect(languageSetsToAsk(each, ["b1", "b2"], new Set())).toEqual([[]]);
  });
});
