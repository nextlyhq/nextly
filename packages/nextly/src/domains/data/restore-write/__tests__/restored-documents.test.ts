/**
 * A value given where the write would not store it is refused by name: a
 * translated field among the values shared by every language, or a shared
 * field among one language's values. A field group may come in a language's
 * values, since its own tables keep it per language.
 */
import { describe, expect, it } from "vitest";

import type { SanitizedLocalizationConfig } from "../../../i18n/config/types";
import { restoredDocuments } from "../restored-documents";
import type { RestoredEntry, RestoredLanguage } from "../types";

const at = new Date("2024-01-01T00:00:00.000Z");
const LANGUAGES = {
  defaultLocale: "en",
  locales: [
    { code: "en", label: "English", rtl: false, fallbackLocale: [] },
    { code: "de", label: "German", rtl: false, fallbackLocale: [] },
  ],
} as unknown as SanitizedLocalizationConfig;
const BUCKETS = {
  localized: new Set(["title"]),
  perLanguage: new Set(["title", "seo"]),
};
const language = (values: Record<string, unknown>): RestoredLanguage => ({
  values,
  status: "draft",
  revision: 1,
  updatedAt: at,
  changedAt: null,
  changedBy: null,
});
const entry = (
  values: Record<string, unknown>,
  de: Record<string, unknown>
): RestoredEntry => ({
  kind: "collection",
  slug: "posts",
  id: "0b7f3a52-6c1e-4d3a-9f0e-2a4b6c8d0e1f",
  createdAt: at,
  updatedAt: at,
  status: "draft",
  firstPublishedAt: null,
  revision: 1,
  changedAt: null,
  changedBy: null,
  values,
  languages: { en: language({ title: "Hello" }), de: language(de) },
});

describe("where a restored value belongs", () => {
  it("refuses a translated field among the shared values", () => {
    expect(
      restoredDocuments(
        entry({ title: "Shared" }, { title: "Hallo" }),
        LANGUAGES,
        true,
        BUCKETS
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "title",
          code: "TRANSLATED",
          locale: null,
        }),
      ],
    });
  });

  it("refuses a shared field among one language's values, in that language", () => {
    expect(
      restoredDocuments(
        entry({ rank: 1 }, { title: "Hallo", rank: 2 }),
        LANGUAGES,
        true,
        BUCKETS
      )
    ).toEqual({
      issues: [
        expect.objectContaining({
          path: "rank",
          code: "NOT_TRANSLATED",
          locale: "de",
        }),
      ],
    });
  });

  it("takes a translated field and a field group in a language's values", () => {
    const shaped = restoredDocuments(
      entry({ rank: 1 }, { title: "Hallo", seo: { meta: "x" } }),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect(
      "documents" in shaped && shaped.documents.map(d => d.locale)
    ).toEqual(["en", "de"]);
  });

  it("merges a field group's shared values with each language's own, at every depth", () => {
    const shaped = restoredDocuments(
      entry(
        { rank: 1, seo: { weight: 5, links: [{ url: "/a" }, { url: "/b" }] } },
        {
          title: "Hallo",
          seo: { meta: "Hallo SEO", links: [{ text: "A" }, { text: "B" }] },
        }
      ),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect("documents" in shaped && shaped.documents[1]?.values).toEqual({
      rank: 1,
      title: "Hallo",
      seo: {
        weight: 5,
        meta: "Hallo SEO",
        links: [
          { url: "/a", text: "A" },
          { url: "/b", text: "B" },
        ],
      },
    });
    // The language that gives none of the group keeps the shared part whole.
    expect("documents" in shaped && shaped.documents[0]?.values).toEqual({
      rank: 1,
      title: "Hello",
      seo: { weight: 5, links: [{ url: "/a" }, { url: "/b" }] },
    });
  });

  it("takes a language's list as given where it does not line up with the shared one", () => {
    const shaped = restoredDocuments(
      entry(
        { seo: { links: [{ url: "/a" }] } },
        { seo: { links: [{ text: "A" }, { text: "B" }] } }
      ),
      LANGUAGES,
      true,
      BUCKETS
    );
    expect("documents" in shaped && shaped.documents[1]?.values.seo).toEqual({
      links: [{ text: "A" }, { text: "B" }],
    });
  });

  it("CONTROL: with no buckets, as for a collection without languages, refuses neither", () => {
    expect(
      "documents" in
        restoredDocuments(
          entry({ title: "Shared" }, { rank: 2 }),
          LANGUAGES,
          true
        )
    ).toBe(true);
  });
});
