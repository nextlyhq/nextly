/**
 * What an editor's Languages button reads off its form.
 *
 * Catches a way back to the default language that the router skips, a row passing its address
 * through the editor only for the rest of its query to be dropped there, a translation open on its
 * own that can no longer be translated, and a hold that lets a language be opened over the one it
 * is for.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { translateAddress } from "@admin/components/features/entries/publish-parts/out-of-date";
import { navigateTo } from "@admin/lib/navigation";

import {
  currentLanguageOf,
  documentLanguagesOf,
  editAddress,
  keepingQuery,
  languageLanding,
  languagesHeldReason,
  translatedDocumentOf,
  type LanguagesHold,
  type SiteLanguages,
} from "../document-languages";

const EDITOR = "/admin/collections/posts/p1";

const FREE: LanguagesHold = {
  viewingPastVersion: false,
  recovering: false,
  changeAwaiting: false,
  documentHeld: false,
};

const here = () => `${window.location.pathname}${window.location.search}`;

describe("the languages' addresses", () => {
  beforeEach(() => window.history.replaceState(null, "", EDITOR));
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("are followed from the editor's own path, there and back", () => {
    navigateTo(translateAddress(EDITOR, "es", "en"));
    expect(here()).toBe(`${EDITOR}?locale=es&translate=en`);

    navigateTo(editAddress(EDITOR, "en"));
    expect(here()).toBe(`${EDITOR}?locale=en`);
  });

  it("name the default language, as the bare path is not followed", () => {
    navigateTo(translateAddress(EDITOR, "es", "en"));
    // What the named address is there for.
    navigateTo(EDITOR);
    expect(here()).toBe(`${EDITOR}?locale=es&translate=en`);
  });
});

describe("a language's address, opened from a place in the editor", () => {
  it("keeps the rest of the query, such as the open tab", () => {
    expect(
      keepingQuery(translateAddress(EDITOR, "es", "en"), {
        tab: "acme-seo.seo",
        locale: "ar",
        translate: "en",
        ref: ["a", "b"],
      })
    ).toBe(`${EDITOR}?locale=es&translate=en&tab=acme-seo.seo&ref=a&ref=b`);
  });

  it("keeps nothing of the language on screen, its version among it", () => {
    expect(
      keepingQuery(editAddress(EDITOR, "en"), {
        locale: "es",
        translate: "en",
        history: "1",
        version: "3",
        restore: "title",
      })
    ).toBe(`${EDITOR}?locale=en`);
  });
});

describe("where a language's row lands", () => {
  const POST = { kind: "collection", slug: "posts", id: "p1" } as const;
  const TRANSLATION = "/admin/translations/collections/posts/p1";
  const SITE: SiteLanguages = {
    enabled: true,
    locales: [{ code: "en" }, { code: "es" }, { code: "fr" }],
    defaultLocale: "en",
  };

  it("is another language's translation page, where the editor would move it", () => {
    expect(
      languageLanding(`${EDITOR}?locale=es&translate=en&tab=x`, POST, SITE)
    ).toBe(`${TRANSLATION}?locale=es`);
  });

  it("is translated from the source the address names, other than the default", () => {
    expect(
      languageLanding(`${EDITOR}?locale=es&translate=fr`, POST, SITE)
    ).toBe(`${TRANSLATION}?locale=es&source=fr`);
  });

  it("is a Single's own translation page", () => {
    expect(
      languageLanding(
        "/admin/singles/home?locale=es&translate=en",
        { kind: "single", slug: "home" },
        SITE
      )
    ).toBe("/admin/translations/singles/home?locale=es");
  });

  it.each([
    ["the default language", `${EDITOR}?locale=en&tab=x`, SITE],
    ["a language the site lacks", `${EDITOR}?locale=de&tab=x`, SITE],
    ["no language", `${EDITOR}?tab=x`, SITE],
    [
      "an open history panel",
      `${EDITOR}?locale=es&translate=en&history=1`,
      SITE,
    ],
    [
      "a site without languages",
      `${EDITOR}?locale=es&translate=en&tab=x`,
      { ...SITE, enabled: false },
    ],
  ] as const)(
    "is the editor address itself for %s, which the editor stays on",
    (_case, address, languages) => {
      expect(languageLanding(address, POST, languages)).toBe(address);
    }
  );
});

describe("the document a row is translated on", () => {
  it("is an entry by its id, or a Single by its slug", () => {
    expect(
      translatedDocumentOf({
        scopeKind: "collection",
        scopeSlug: "posts",
        entryId: "p1",
      })
    ).toEqual({ kind: "collection", slug: "posts", id: "p1" });
    expect(
      translatedDocumentOf({
        scopeKind: "single",
        scopeSlug: "home",
        entryId: "s1",
      })
    ).toEqual({ kind: "single", slug: "home" });
  });
});

describe("what a document says of its languages", () => {
  const translations = { en: { translated: true } };

  it("is its overview, and its status where it has that lifecycle", () => {
    const document = { _translations: translations, status: "published" };
    expect(documentLanguagesOf(document, true)).toEqual({
      translations,
      documentStatus: "published",
    });
    expect(documentLanguagesOf(document, false)).toEqual({
      translations,
      documentStatus: undefined,
    });
  });

  it("is nothing where nothing was read", () => {
    const nothing = { translations: undefined, documentStatus: undefined };
    expect(documentLanguagesOf(null, true)).toEqual(nothing);
    expect(documentLanguagesOf({}, true)).toEqual(nothing);
  });
});

describe("the language on screen", () => {
  it.each([
    { locale: undefined, translating: false, current: "en" },
    { locale: "en", translating: false, current: "en" },
    { locale: "es", translating: true, current: "es" },
    // Open on its own: still to be translated.
    { locale: "es", translating: false, current: undefined },
  ])(
    "is $current with $locale in the address, translating: $translating",
    ({ locale, translating, current }) => {
      expect(
        currentLanguageOf({ locale, defaultLanguage: "en", translating })
      ).toBe(current);
    }
  );
});

describe("what holds the languages", () => {
  it("is nothing while the document is free", () => {
    expect(languagesHeldReason(FREE)).toBeUndefined();
  });

  it.each<{ hold: keyof LanguagesHold; says: RegExp }>([
    { hold: "viewingPastVersion", says: /past version/ },
    { hold: "recovering", says: /live values/ },
    { hold: "changeAwaiting", says: /changed elsewhere/ },
    { hold: "documentHeld", says: /can be edited here/ },
  ])("says why, for $hold", ({ hold, says }) => {
    expect(languagesHeldReason({ ...FREE, [hold]: true })).toMatch(says);
  });

  it("names no colleague where the document is held: none may have it", () => {
    expect(languagesHeldReason({ ...FREE, documentHeld: true })).not.toMatch(
      /elsewhere|someone|colleague/i
    );
  });

  it("says what the person can do something about first", () => {
    expect(
      languagesHeldReason({
        viewingPastVersion: true,
        recovering: true,
        changeAwaiting: true,
        documentHeld: true,
      })
    ).toMatch(/past version/);
  });
});
