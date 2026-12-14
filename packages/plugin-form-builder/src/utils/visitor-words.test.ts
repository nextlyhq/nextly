/**
 * The words a form shows visitors that its author did not write, in the
 * page's language: the site's own first, then the plugin's, then English.
 */
import { describe, expect, it } from "vitest";

import {
  BUILT_IN_VISITOR_WORDS,
  siteVisitorWords,
  visitorWordsFor,
} from "./visitor-words";

describe("the words visitors see, in the page's language", () => {
  it("are English with no language, or one the plugin has no words for", () => {
    expect(visitorWordsFor(undefined).choose).toBe("Choose…");
    expect(visitorWordsFor("ja").choose).toBe("Choose…");
  });

  it("are the plugin's own for a language it ships, by its code or its base language", () => {
    expect(visitorWordsFor("fr").other).toBe("Autre");
    // A regional code reads its base language's words.
    expect(visitorWordsFor("fr-CA").other).toBe("Autre");
    // Codes are matched without regard to case or separator.
    expect(visitorWordsFor("DE_at").other).toBe("Andere");
  });

  it("take the site's own words first, per word, the rest from the plugin's", () => {
    const words = visitorWordsFor("fr", {
      fr: { choose: "Sélectionnez…" },
    });
    expect(words.choose).toBe("Sélectionnez…");
    expect(words.other).toBe("Autre");
  });

  it("take the site's words for a regional code before its base language's", () => {
    const site = {
      fr: { choose: "Choisissez…" },
      "fr-CA": { choose: "Faites un choix…" },
    };
    expect(visitorWordsFor("fr-CA", site).choose).toBe("Faites un choix…");
    expect(visitorWordsFor("fr-BE", site).choose).toBe("Choisissez…");
  });

  it("let a site give words for a language the plugin does not ship", () => {
    const words = visitorWordsFor("pl", { pl: { other: "Inne" } });
    expect(words.other).toBe("Inne");
    expect(words.choose).toBe("Choose…");
  });

  it("read no language as English, the site's English words included", () => {
    expect(
      visitorWordsFor(undefined, { en: { submit: "Ask us" } }).submit
    ).toBe("Ask us");
    expect(visitorWordsFor("  ", { en: { submit: "Ask us" } }).submit).toBe(
      "Ask us"
    );
  });

  it("ignore a blank word the site gives", () => {
    expect(visitorWordsFor("fr", { fr: { other: "  " } }).other).toBe("Autre");
  });

  it("ship every word in every language", () => {
    const keys = Object.keys(BUILT_IN_VISITOR_WORDS.en).sort();
    for (const [code, words] of Object.entries(BUILT_IN_VISITOR_WORDS)) {
      expect(Object.keys(words).sort(), code).toEqual(keys);
      for (const [key, value] of Object.entries(words)) {
        expect(value.trim(), `${code}.${key}`).not.toBe("");
      }
    }
    expect(Object.keys(BUILT_IN_VISITOR_WORDS).sort()).toEqual([
      "de",
      "en",
      "es",
      "fr",
      "it",
      "nl",
      "pt",
    ]);
  });
});

describe("the words an author saved, before the site's option", () => {
  const site = { fr: { choose: "Choisissez…", submit: "Soumettre" } };

  it("come first for the page's language, then the site's option, then the plugin's", () => {
    const words = visitorWordsFor("fr", site, {
      fr: { choose: "Faites votre choix…" },
    });
    expect(words.choose).toBe("Faites votre choix…");
    expect(words.submit).toBe("Soumettre");
    expect(words.other).toBe("Autre");
  });

  it("change nothing where none are saved, or only blank ones", () => {
    expect(visitorWordsFor("fr", site, {})).toEqual(
      visitorWordsFor("fr", site)
    );
    expect(visitorWordsFor("fr", site, { fr: { choose: " " } }).choose).toBe(
      "Choisissez…"
    );
  });

  it("are read for a regional code before its base language's, both before the site's", () => {
    const saved = {
      fr: { choose: "Votre choix…" },
      "fr-CA": { other: "Autre chose" },
    };
    const words = visitorWordsFor(
      "fr-CA",
      { "fr-CA": { choose: "Choisissez…", other: "Autres" } },
      saved
    );
    expect(words.other).toBe("Autre chose");
    // The author's French comes before the developer's Canadian French.
    expect(words.choose).toBe("Votre choix…");
  });

  it("never lend one language's words to another", () => {
    const words = visitorWordsFor("fr", {}, { en: { choose: "Pick one…" } });
    expect(words.choose).toBe("Sélectionnez…");
  });

  it("are read under a language with no shipped words, English for the rest", () => {
    const words = visitorWordsFor("pl", {}, { pl: { other: "Inne" } });
    expect(words.other).toBe("Inne");
    expect(words.choose).toBe("Choose…");
  });
});

describe("the words option", () => {
  it("takes words per language code", () => {
    const words = {
      fr: { choose: "Choisissez…" },
      "pt-BR": { other: "Outra" },
    };
    expect(siteVisitorWords(words)).toEqual(words);
    expect(siteVisitorWords(undefined)).toEqual({});
  });

  it("refuses a word it has no place for, or one that is not text, naming it", () => {
    expect(() => siteVisitorWords({ fr: { chose: "Choisissez…" } })).toThrow(
      /words\.fr/
    );
    expect(() => siteVisitorWords({ fr: { choose: 3 } })).toThrow(
      /words\.fr\.choose/
    );
    expect(() => siteVisitorWords(["fr"])).toThrow(/words/);
  });
});
