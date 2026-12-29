/**
 * The sums behind each language's content: a collection counts toward a language only where the
 * reader may read it in that language, and a language with a failed number is named, not given a
 * smaller one.
 */
import { describe, expect, it } from "vitest";

import {
  languageContent,
  type CollectionContentCount,
} from "../language-content-counts";

const collection = (
  slug: string,
  documents: number | null,
  translated: Record<string, number | null>
): CollectionContentCount => ({
  slug,
  documents,
  translated: new Map(Object.entries(translated)),
});

describe("languageContent", () => {
  it("gives the default its documents and every other language what it is translated in", () => {
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es", "ar"],
        collections: [
          collection("pages", 3, { es: 2, ar: 0 }),
          collection("posts", 2, { es: 1, ar: 1 }),
        ],
        singles: [
          {
            slug: "banner",
            failed: false,
            translatedIn: new Set(["en", "es"]),
          },
        ],
      })
    ).toEqual({
      languages: [
        { code: "en", documents: 6 },
        { code: "es", translated: 4, of: 6 },
        { code: "ar", translated: 1, of: 6 },
      ],
      notCounted: [],
    });
  });

  it("leaves a collection out of a language it may not be read in, from both numbers", () => {
    const { languages } = languageContent({
      defaultLocale: "en",
      locales: ["en", "ar"],
      collections: [
        collection("pages", 3, { ar: 1 }),
        // Readable, but not in Arabic.
        collection("guides", 4, {}),
      ],
      singles: [],
    });
    expect(languages).toEqual([
      { code: "en", documents: 7 },
      { code: "ar", translated: 1, of: 3 },
    ]);
  });

  it("names a language whose translated count failed, and still counts the rest", () => {
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es", "ar"],
        collections: [collection("pages", 3, { es: null, ar: 2 })],
        singles: [],
      })
    ).toEqual({
      languages: [
        { code: "en", documents: 3 },
        { code: "ar", translated: 2, of: 3 },
      ],
      notCounted: ["es"],
    });
  });

  it("names every language that reads a collection whose documents could not be counted", () => {
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es", "ar"],
        collections: [
          collection("pages", null, { es: 1 }),
          collection("posts", 2, { ar: 1 }),
        ],
        singles: [],
      })
    ).toEqual({
      languages: [{ code: "ar", translated: 1, of: 2 }],
      notCounted: ["en", "es"],
    });
  });

  it("counts a Single read in the default alone there, and in no other language", () => {
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es"],
        collections: [collection("pages", 2, { es: 1 })],
        singles: [
          { slug: "banner", failed: false, translatedIn: new Set(["es"]) },
          // Its overview of every language was refused; its default document was read.
          { slug: "promo", failed: false, translatedIn: null },
        ],
      })
    ).toEqual({
      languages: [
        { code: "en", documents: 4 },
        { code: "es", translated: 2, of: 3 },
      ],
      notCounted: [],
    });
  });

  it("names a language whose translated documents outnumber what they are out of", () => {
    // A read rule that answers differently for the two reads can count more translated documents
    // than documents: no true number, so none is drawn.
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es", "ar"],
        collections: [collection("pages", 1, { es: 2, ar: 1 })],
        singles: [],
      })
    ).toEqual({
      languages: [
        { code: "en", documents: 1 },
        { code: "ar", translated: 1, of: 1 },
      ],
      notCounted: ["es"],
    });
  });

  it("names every language when a Single's read failed", () => {
    expect(
      languageContent({
        defaultLocale: "en",
        locales: ["en", "es"],
        collections: [collection("pages", 1, { es: 1 })],
        singles: [{ slug: "banner", failed: true, translatedIn: new Set() }],
      }).notCounted
    ).toEqual(["en", "es"]);
  });
});
