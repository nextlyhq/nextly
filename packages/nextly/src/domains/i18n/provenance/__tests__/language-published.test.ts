/**
 * Whether one language of a document is live for readers, as the translation overview gives the
 * document: by the main row's status first, then by the language's own where languages keep one,
 * else by the document's.
 */
import { describe, expect, it } from "vitest";

import { languagePublished, type PublishedState } from "../language-published";

/**
 * A document of these languages' states and main-row status. Unless said otherwise, it keeps a
 * Draft/Published status where its main row has one, and its languages keep their own where any
 * is given one, as an entity with those settings reads.
 */
const documentOf = (
  status: unknown,
  languages: Record<string, { status?: unknown }>,
  settings: { perLanguage?: boolean; keepsStatus?: boolean } = {}
): PublishedState => ({
  status,
  languages: new Map(Object.entries(languages)),
  perLanguage:
    settings.perLanguage ??
    Object.values(languages).some(state => "status" in state),
  keepsStatus: settings.keepsStatus ?? status !== undefined,
});

describe("whether a language is live for readers", () => {
  it("is not live behind a draft main row, though the language itself is marked published", () => {
    const document = documentOf("draft", {
      en: { status: "draft" },
      fr: { status: "published" },
    });
    expect(languagePublished("fr", document)).toBe(false);
  });

  it("is not live where languages keep their own status and this one's is empty", () => {
    const document = documentOf("published", {
      en: { status: "published" },
      fr: { status: null },
    });
    expect(languagePublished("fr", document)).toBe(false);
  });

  it("is not live where its entity publishes per language and every language's status is empty", () => {
    const document = documentOf(
      "published",
      { en: { status: null }, fr: { status: null } },
      { perLanguage: true }
    );
    expect(languagePublished("fr", document)).toBe(false);
  });

  it("is live by its own published status where the main row is published", () => {
    const document = documentOf("published", {
      en: { status: "published" },
      fr: { status: "published" },
    });
    expect(languagePublished("fr", document)).toBe(true);
  });

  it("is not live by its own draft status where the main row is published", () => {
    const document = documentOf("published", {
      en: { status: "published" },
      fr: { status: "draft" },
    });
    expect(languagePublished("fr", document)).toBe(false);
  });

  it("follows the document where languages keep no status of their own", () => {
    const languages = { en: {}, fr: {} };
    expect(languagePublished("fr", documentOf("published", languages))).toBe(
      true
    );
    expect(languagePublished("fr", documentOf("draft", languages))).toBe(false);
  });

  it("is live where the document keeps no Draft/Published status, though a field of its own is named status", () => {
    const document = documentOf(
      "closed",
      { en: {}, fr: {} },
      { keepsStatus: false, perLanguage: false }
    );
    expect(languagePublished("fr", document)).toBe(true);
  });

  it("is live where the document keeps no status at all, each save its publish", () => {
    expect(
      languagePublished("fr", documentOf(undefined, { en: {}, fr: {} }))
    ).toBe(true);
  });

  it("is not live where the document has no state for the language", () => {
    expect(
      languagePublished("de", documentOf(undefined, { en: {}, fr: {} }))
    ).toBe(false);
  });
});
