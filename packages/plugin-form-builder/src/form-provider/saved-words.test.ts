/**
 * The words an author saved, as a placed form is described: they come before
 * the site's `words` option, a page drawing a form is refreshed when they
 * change, and a read of them that fails never stops the form or its refusals.
 */
import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import { formBuilder } from "../plugin";
import {
  readSavedWords,
  visitorWordsCacheTags,
} from "../utils/saved-visitor-words";
import type { SiteVisitorWords } from "../utils/visitor-words";

import { formsProvider } from "./provider";

/** A form whose author wrote no words of their own, with a required list. */
const FORM = {
  id: "f1",
  name: "Contact",
  slug: "contact",
  status: "published",
  settings: {},
  fields: [
    {
      name: "days",
      label: "Jours",
      type: "select",
      allowMultiple: true,
      required: true,
      options: [{ label: "Lundi", value: "mon" }],
    },
  ],
};

/** A provider over the one form, reading saved words with `savedWords`. */
function provider(
  savedWords: () => Promise<SiteVisitorWords>,
  options: Parameters<typeof formBuilder>[0] = {}
) {
  const context = {
    self: { collections: {}, singles: {} },
    services: {
      collections: {
        listEntries: vi.fn(async () => ({
          data: [FORM],
          pagination: { total: 1, limit: 1, offset: 0, hasMore: false },
        })),
      },
      ownCollections: { count: vi.fn(async () => 0) },
    },
    files: { storageOf: () => ({ local: false }) },
  };
  const { config } = formBuilder(options);
  return formsProvider({
    config,
    context: () => context as never,
    savedWords,
  });
}

const FRENCH = { access: { as: "public" as const }, locale: "fr" };

describe("a placed form, with words an author saved", () => {
  it("draws the saved word for the page's language, the site's option and the plugin's for the rest", async () => {
    const forms = provider(
      async () => ({ fr: { choose: "Faites votre choix…" } }),
      { words: { fr: { choose: "Choisissez…", submit: "Soumettre" } } }
    );
    const described = await forms.describe("f1", FRENCH);
    if ("unavailable" in described) throw new Error("described as gone");
    expect(described.words?.choose).toBe("Faites votre choix…");
    expect(described.submitText).toBe("Soumettre");
    expect(described.words?.requiredNote).toBe("Obligatoire");
  });

  it("refuses an answer in the saved words too", async () => {
    const forms = provider(async () => ({
      fr: { atLeastOne: "Cochez au moins un jour." },
    }));
    const described = await forms.describe("f1", FRENCH);
    if ("unavailable" in described) throw new Error("described as gone");
    expect(described.fields[0]?.refusal).toBe("Cochez au moins un jour.");
  });

  it("is kept under a tag a save of the words expires, beside its own", () => {
    const forms = provider(async () => ({}));
    const tags = forms.cacheTags?.("f1") ?? [];
    expect(tags).toHaveLength(2);
    expect(tags).toEqual(expect.arrayContaining(visitorWordsCacheTags()));
  });
});

describe("a placed form whose saved words can't be read", () => {
  const cases: [string, () => Promise<never>][] = [
    [
      "the read fails",
      async () => {
        throw new Error("connection lost");
      },
    ],
    [
      "the database is not migrated for them yet",
      async () => {
        throw new NextlyError({
          code: "ENTITY_NOT_MIGRATED",
          publicMessage: "Not migrated.",
        });
      },
    ],
  ];

  for (const [when, find] of cases) {
    it(`draws, and refuses, in the site's and the plugin's words when ${when}`, async () => {
      const logger = { warn: vi.fn() };
      const forms = provider(() => readSavedWords(find, logger), {
        words: { fr: { submit: "Soumettre" } },
      });
      const described = await forms.describe("f1", FRENCH);
      if ("unavailable" in described) throw new Error("described as gone");
      expect(described.submitText).toBe("Soumettre");
      expect(described.words?.choose).toBe("Sélectionnez…");
      expect(described.fields[0]?.refusal).toBe(
        "Veuillez sélectionner au moins une option."
      );
    });
  }

  it("draws in the plugin's words when the reader itself rejects", async () => {
    const forms = provider(async () => {
      throw new Error("not a reader that keeps its promise");
    });
    const described = await forms.describe("f1", FRENCH);
    if ("unavailable" in described) throw new Error("described as gone");
    expect(described.words?.choose).toBe("Sélectionnez…");
  });
});
