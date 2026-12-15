/**
 * The page over its own reads and its own save: only the requests and the
 * reader's permissions are replaced, so what it asks for, what it draws of the
 * answers and what it sends are the code's own.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";
import { parseApiError } from "@admin/lib/api/parseApiError";
import { protectedApi } from "@admin/lib/api/protectedApi";

import { TranslationPage } from "../TranslationPage";

const api = vi.hoisted(() => ({
  findByID: vi.fn(),
  update: vi.fn(),
  getDocument: vi.fn(),
  updateDocument: vi.fn(),
  entryUnits: vi.fn(),
  singleUnits: vi.fn(),
  dismissSuggestion: vi.fn(),
}));
const schemas = vi.hoisted(() => ({
  collection: undefined as unknown,
  single: undefined as unknown,
}));
const reader = vi.hoisted(() => ({
  update: "allowed" as "allowed" | "refused" | "unknown",
  readsTranslations: true,
}));
const branding = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  status: { isPending: false, isUnavailable: false },
  retry: vi.fn(),
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("@admin/services/entryApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/entryApi")>();
  return {
    ...actual,
    entryApi: {
      ...actual.entryApi,
      findByID: api.findByID,
      update: api.update,
      translationUnits: api.entryUnits,
    },
  };
});
vi.mock("@admin/services/translationUnits", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/translationUnits")>();
  return {
    ...actual,
    dismissTranslationSuggestion: api.dismissSuggestion,
  };
});
vi.mock("@admin/services/singleApi", async importOriginal => {
  const actual =
    await importOriginal<typeof import("@admin/services/singleApi")>();
  return {
    ...actual,
    singleApi: {
      ...actual.singleApi,
      getDocument: api.getDocument,
      updateDocument: api.updateDocument,
      translationUnits: api.singleUnits,
    },
  };
});
vi.mock("@admin/hooks/queries/useCollections", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/queries/useCollections")
  >()),
  useCollectionSchema: (slug: string | undefined) => ({
    data: slug === undefined ? undefined : schemas.collection,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/queries/useSingles", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/queries/useSingles")>()),
  useSingleSchema: (slug: string | undefined) => ({
    data: slug === undefined ? undefined : schemas.single,
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => reader.readsTranslations,
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => reader.update,
}));
vi.mock("@admin/hooks/useCan", () => ({ useCan: () => false }));
vi.mock("@admin/hooks/queries/useDocumentLockHolder", () => ({
  useDocumentLockHolder: () => null,
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "me",
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding.value,
  useBrandingStatus: () => ({
    ...branding.status,
    isBrandingUnavailable: false,
    retry: branding.retry,
  }),
}));
vi.mock("@admin/components/ui/toaster", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/components/ui/toaster")>()),
  toast,
}));

const LOCALES = {
  defaultLocale: "en",
  fallback: true,
  locales: [
    { code: "en", label: "English", rtl: false, fallbackLocale: [] },
    { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
    { code: "fr", label: "French", rtl: false, fallbackLocale: ["en"] },
  ],
};

const COLLECTION = {
  name: "authors",
  label: "Authors",
  localized: true,
  status: true,
  draftsEnabled: true,
  admin: { useAsTitle: "name" },
  fields: [
    { name: "name", type: "text", label: "Name", localized: false },
    { name: "bio", type: "textarea", label: "Biography", required: true },
    { name: "jobTitle", type: "text", label: "Role / Title" },
    { name: "articleCount", type: "number", label: "Article count" },
    { name: "secret", type: "text", label: "Secret" },
  ],
};

const PUBLISHED = { translated: true, status: "published" };

/** The document as its language stands, with what the reader may read. */
const WRITTEN = {
  id: "a1",
  name: "Grace Hopper",
  articleCount: 4,
  status: "published",
  bio: "Una pionera",
  jobTitle: null,
  _rev: "7.es:3",
  _translations: {
    en: PUBLISHED,
    es: {
      ...PUBLISHED,
      fields: { bio: { origin: "person", outOfDate: true } },
    },
    fr: {
      ...PUBLISHED,
      fields: { bio: { origin: "person", outOfDate: false } },
    },
  },
};
/** The document as served, with every language's values. */
const LIVE = {
  ...WRITTEN,
  _translations: undefined,
  _allLocales: {
    bio: { en: "A pioneer", es: "Una pionera", fr: "Une pionnière" },
    // Nothing published to translate from.
    jobTitle: { en: null, es: null, fr: null },
  },
};

const ENTRY = { kind: "collection", slug: "authors", id: "a1" } as const;

const go = (
  search: string,
  path = "/admin/translations/collections/authors/a1"
) => window.history.replaceState(null, "", `${path}${search}`);
const here = () => `${window.location.pathname}${window.location.search}`;

const field = (name: string) => screen.findByRole("group", { name });
const bio = async () =>
  within(await field("Biography")).getByRole("textbox", { name: "Biography" });
const saveButton = () =>
  screen.getByRole("button", { name: /^Save( draft)?$/ });

type Read = { everyLanguage?: boolean };

beforeEach(() => {
  vi.clearAllMocks();
  go("?locale=es");
  branding.value = { plugins: [], locales: LOCALES };
  branding.status = { isPending: false, isUnavailable: false };
  reader.update = "allowed";
  reader.readsTranslations = true;
  schemas.collection = COLLECTION;
  schemas.single = undefined;
  // A document whose texts the server lists none of is judged by its reads.
  api.entryUnits.mockResolvedValue([]);
  api.singleUnits.mockResolvedValue([]);
  api.findByID.mockImplementation((_slug: string, _id: string, read: Read) =>
    Promise.resolve(read.everyLanguage ? LIVE : WRITTEN)
  );
  api.update.mockImplementation(
    (_slug: string, _id: string, payload: Record<string, unknown>) =>
      Promise.resolve({ item: { ...WRITTEN, ...payload, _rev: "7.es:4" } })
  );
  api.dismissSuggestion.mockResolvedValue(undefined);
});

describe("what the page reads", () => {
  it("reads the language with its held draft, and the sources without one", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    const reads = api.findByID.mock.calls.map(call => call[2] as object);
    expect(reads).toHaveLength(2);
    expect(reads).toContainEqual({
      locale: "es",
      draft: true,
      translationStatus: true,
      fallbackLocale: "none",
      depth: 0,
    });
    expect(reads).toContainEqual({
      locale: "es",
      draft: false,
      everyLanguage: true,
      fallbackLocale: "none",
      depth: 0,
    });
  });

  it("asks no standings of a reader the server does not let read them", async () => {
    reader.readsTranslations = false;
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    for (const [, , read] of api.findByID.mock.calls as [
      string,
      string,
      { translationStatus?: boolean },
    ][]) {
      expect(read.translationStatus ?? false).toBe(false);
    }
  });

  it("reads a Single by its slug, and calls it by its own name", async () => {
    go("?locale=es", "/admin/translations/singles/banner");
    schemas.single = {
      slug: "banner",
      label: "Banner",
      localized: true,
      status: true,
      draftsEnabled: false,
      fields: [{ name: "headline", type: "text", label: "Headline" }],
    };
    api.getDocument.mockImplementation((_slug: string, read: Read) =>
      Promise.resolve(
        read.everyLanguage
          ? {
              id: "s1",
              status: "published",
              _allLocales: { headline: { en: "Welcome", es: null } },
            }
          : {
              id: "s1",
              status: "published",
              headline: null,
              _rev: "1.es:0",
              _translations: { en: PUBLISHED },
            }
      )
    );
    renderWithProviders(
      <TranslationPage document={{ kind: "single", slug: "banner" }} />
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Banner" })
    ).toBeInTheDocument();
    expect(
      within(await field("Headline")).getByText("Welcome")
    ).toBeInTheDocument();
    expect(api.findByID).not.toHaveBeenCalled();
    expect(api.singleUnits).toHaveBeenCalledWith("banner", "es");
    expect(api.entryUnits).not.toHaveBeenCalled();
  });

  it("reads the texts the server lists, in the language being written", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    expect(api.entryUnits).toHaveBeenCalledWith("authors", "a1", "es");
  });

  it("waits for the list, so no field is offered that may not be changed", async () => {
    api.entryUnits.mockReturnValue(new Promise(() => undefined));
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await waitFor(() => expect(api.findByID).toHaveBeenCalledTimes(2));
    expect(
      screen.getByRole("status", { name: "Loading the translation" })
    ).toBeInTheDocument();
  });

  it("says why the list could not be read, in the server's words", async () => {
    api.entryUnits.mockRejectedValue(
      parseApiError(
        { error: { code: "NOT_FOUND", message: "Not found." } },
        404
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(await screen.findByText("Not found.")).toBeInTheDocument();
  });
});

describe("what the server lists of a text", () => {
  const ENGLISH = {
    locale: "en",
    value: "A pioneer, listed",
    fingerprint: "e".repeat(64),
  };
  const FRENCH = {
    locale: "fr",
    value: "Une pionnière, listed",
    fingerprint: "f".repeat(64),
  };
  const listed = (unit: object) =>
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "bio" }],
        path: "bio",
        canEdit: true,
        sources: [ENGLISH, FRENCH],
        ...unit,
      },
    ]);
  const chooseFrench = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(
      within(await field("Biography")).getByRole("combobox", {
        name: "Source language for Biography",
      })
    );
    await user.click(screen.getByRole("option", { name: "French" }));
  };
  const sent = () => api.update.mock.calls[0]?.[2] as Record<string, unknown>;

  it("is what it is translated from, over what the page's reads say", async () => {
    listed({ sources: [FRENCH] });
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Biography");
    expect(within(row).getByText("Une pionnière, listed")).toBeInTheDocument();
    expect(within(row).queryByText("A pioneer")).not.toBeInTheDocument();
  });

  it("is written as original where the list has no source of it", async () => {
    listed({ sources: [] });
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Biography")).getByText(
        /written here as original Spanish/
      )
    ).toBeInTheDocument();
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toMatchObject({
      _provenance: { bio: { origin: "original" } },
    });
  });

  it("is not called original where its source is only being saved", async () => {
    listed({ sources: undefined });
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Biography")).getByText("A pioneer")
    ).toBeInTheDocument();
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toEqual({ bio: "Una pionera!", _rev: "7.es:3" });
  });

  it("is not called original where its first source is being saved", async () => {
    listed({ sources: undefined });
    api.findByID.mockImplementation((_s: string, _i: string, read: Read) =>
      Promise.resolve(
        read.everyLanguage
          ? { ...LIVE, _allLocales: { bio: { en: null, es: "Una pionera" } } }
          : WRITTEN
      )
    );
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toEqual({ bio: "Una pionera!", _rev: "7.es:3" });
  });

  it("holds a text the reader may not change, and no other", async () => {
    listed({ canEdit: false });
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(await bio()).toHaveAttribute("readonly");
    expect(
      within(await field("Role / Title")).getByRole("textbox")
    ).not.toHaveAttribute("readonly");
  });

  it.each([
    [true, 1],
    [false, 0],
  ])("is out of date as the list says: %s", async (outOfDate, marks) => {
    listed({ outOfDate });
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Biography")).queryAllByText("out of date")
    ).toHaveLength(marks);
  });

  it("is claimed as made from the source shown, as it was shown", async () => {
    listed({});
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await chooseFrench(user);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toEqual({
      bio: "Una pionera!",
      _provenance: {
        bio: {
          origin: "translated",
          sourceLocale: "fr",
          sourceFingerprint: FRENCH.fingerprint,
        },
      },
      _rev: "7.es:3",
    });
  });

  it("is claimed so of the default language's text too", async () => {
    listed({});
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toMatchObject({
      _provenance: {
        bio: {
          origin: "translated",
          sourceLocale: "en",
          sourceFingerprint: ENGLISH.fingerprint,
        },
      },
    });
  });

  it("is read again where a save is refused for its source, and keeps the words", async () => {
    listed({});
    const user = userEvent.setup();
    api.update.mockRejectedValue(
      parseApiError(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Validation failed.",
            data: {
              errors: [
                {
                  path: "_provenance.bio.sourceLocale",
                  code: "PROVENANCE_SOURCE_NOT_ELIGIBLE",
                  message: "The source isn't published.",
                },
              ],
            },
          },
        },
        400
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await chooseFrench(user);
    await user.type(await bio(), "!");
    // French was taken offline meanwhile.
    listed({ sources: [ENGLISH] });
    await user.click(saveButton());
    const row = await field("Biography");
    expect(await within(row).findByText(ENGLISH.value)).toBeInTheDocument();
    expect(within(row).queryByText(FRENCH.value)).not.toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledOnce();
    expect(await bio()).toHaveValue("Una pionera!");
    expect(saveButton()).toBeEnabled();
  });
});

describe("a suggestion the server holds for a text", () => {
  const suggestion = {
    id: "s1",
    value: "Una pionera, sugerida",
    origin: "ai",
    sourceLocale: "en",
    sourceFingerprint: "a".repeat(64),
    createdAt: "2026-12-04T10:00:00.000Z",
  };
  const listed = (unit: object) =>
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "bio" }],
        path: "bio",
        canEdit: true,
        sources: [
          {
            locale: "en",
            value: "A pioneer, listed",
            fingerprint: "e".repeat(64),
          },
        ],
        ...unit,
      },
    ]);
  const shown = () =>
    screen.findByRole("group", { name: "Suggestion for Biography" });

  it("is shown beside the field, and Use puts it in the field", async () => {
    listed({ suggestion });
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const block = await shown();
    expect(
      within(block).getByText("Una pionera, sugerida")
    ).toBeInTheDocument();
    await user.click(
      within(block).getByRole("button", {
        name: /Use the suggestion for Biography/,
      })
    );
    expect(await bio()).toHaveValue("Una pionera, sugerida");
    expect(api.update).not.toHaveBeenCalled();
  });

  it("goes into the field by Edit, and the save sends it as written there", async () => {
    listed({ suggestion });
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const block = await shown();
    await user.click(
      within(block).getByRole("button", {
        name: /Edit the suggestion for Biography/,
      })
    );
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({
      bio: "Una pionera, sugerida!",
    });
  });

  it("says what the suggestion was made from, not the source on screen", async () => {
    // The suggestion was made from the published French; the page shows
    // English beside the field.
    const fromFrench = {
      ...suggestion,
      sourceLocale: "fr",
      sourceFingerprint: "c".repeat(64),
    };
    listed({
      sources: [
        {
          locale: "en",
          value: "A pioneer, listed",
          fingerprint: "e".repeat(64),
        },
        {
          locale: "fr",
          value: "Une pionnière, listée",
          fingerprint: "d".repeat(64),
        },
      ],
      suggestion: fromFrench,
    });
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const block = await shown();
    await user.click(
      within(block).getByRole("button", {
        name: /Use the suggestion for Biography/,
      })
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({
      _provenance: {
        bio: {
          origin: "translated",
          sourceLocale: "fr",
          sourceFingerprint: "c".repeat(64),
        },
      },
    });
  });

  it("is taken off the document where the translator dismisses it", async () => {
    // The list answers the suggestion once, and after it is dismissed it
    // answers the text without one — so the test holds that the block leaves
    // the page, not only that the request went out.
    const bare = {
      address: [{ field: "bio" }],
      path: "bio",
      canEdit: true,
      sources: [
        {
          locale: "en",
          value: "A pioneer, listed",
          fingerprint: "e".repeat(64),
        },
      ],
    };
    api.entryUnits
      .mockResolvedValueOnce([{ ...bare, suggestion }])
      .mockResolvedValue([bare]);
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const block = await shown();
    await user.click(
      within(block).getByRole("button", {
        name: /Dismiss the suggestion for Biography/,
      })
    );
    await waitFor(() => expect(api.dismissSuggestion).toHaveBeenCalledOnce());
    expect(api.dismissSuggestion).toHaveBeenCalledWith(
      "/collections/authors/entries/a1",
      "s1",
      "es"
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("group", { name: "Suggestion for Biography" })
      ).not.toBeInTheDocument()
    );
  });

  it("offers none of its choices to a reader who may not change the text", async () => {
    listed({ suggestion, canEdit: false });
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const block = await shown();
    expect(
      within(block).getByText("Una pionera, sugerida")
    ).toBeInTheDocument();
    expect(within(block).queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("what the page shows", () => {
  it("sets each field beside its source, under the entry's title", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Biography");
    expect(within(row).getByText("A pioneer")).toBeInTheDocument();
    expect(await bio()).toHaveValue("Una pionera");
    expect(
      screen.getByRole("heading", { level: 1, name: "Grace Hopper" })
    ).toBeInTheDocument();
    expect(screen.getByText(/^Translating from/)).toHaveTextContent(
      "Translating from English into Spanish · 1 field out of date"
    );
  });

  it("marks a field whose source changed since, and no other", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Biography")).getByText("out of date")
    ).toBeInTheDocument();
    expect(
      within(await field("Role / Title")).queryByText("out of date")
    ).not.toBeInTheDocument();
  });

  it("writes a field with no source as original, beside one that has one", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Role / Title")).getByText(
        /written here as original Spanish/
      )
    ).toBeInTheDocument();
    expect(
      within(await field("Biography")).queryByText(/as original Spanish/)
    ).not.toBeInTheDocument();
  });

  it("names the shared fields without offering them, and no field withheld", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const shared = await screen.findByRole("region", { name: "Shared fields" });
    expect(
      within(shared)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Name", "Article count"]);
    expect(within(shared).queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByText("Secret")).not.toBeInTheDocument();
  });

  it("says in the panel where the language stands, and where shared fields are edited", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    const panel = screen.getByRole("complementary", { name: "Spanish" });
    expect(
      within(panel).getByRole("region", { name: "Status" })
    ).toHaveTextContent("Live, 1 out of date");
    expect(
      within(panel).getByRole("link", { name: "Edited in the document" })
    ).toHaveAttribute("href", "/admin/collections/authors/a1");
  });

  it("colours the source that changed since, and no other", async () => {
    api.findByID.mockImplementation((_s: string, _i: string, read: Read) =>
      Promise.resolve(
        read.everyLanguage
          ? {
              ...LIVE,
              _allLocales: {
                ...LIVE._allLocales,
                jobTitle: { en: "Admiral", es: null, fr: null },
              },
            }
          : WRITTEN
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const value = async (name: string) =>
      (await field(name)).querySelector(
        '[data-slot="translation-source-value"]'
      );
    expect(await value("Biography")).toHaveClass("bg-warning-surface");
    expect(await value("Role / Title")).not.toHaveClass("bg-warning-surface");
  });

  it("heads the source card with the page's source, and offers the others", async () => {
    go("?locale=es&source=fr");
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Biography");
    expect(
      screen.getByText("French (source)", { selector: "span" })
    ).toBeInTheDocument();
    expect(screen.getByText(/^Translating from/)).toHaveTextContent(
      "Translating from French into Spanish"
    );
    expect(within(row).getByRole("combobox")).toBeInTheDocument();
  });

  it("is one card where nothing has a source", async () => {
    api.findByID.mockImplementation((_s: string, _i: string, read: Read) =>
      Promise.resolve(
        read.everyLanguage
          ? {
              ...LIVE,
              _allLocales: {
                bio: { en: null, es: null, fr: null },
                jobTitle: { en: null, es: null, fr: null },
              },
            }
          : WRITTEN
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    expect(screen.getByText(/^Writing/)).toHaveTextContent(
      "Writing Spanish as original content"
    );
    expect(screen.queryByText(/\(source\)/)).not.toBeInTheDocument();
  });

  it("starts from the source the address asks for", async () => {
    go("?locale=es&source=fr");
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      within(await field("Biography")).getByText("Une pionnière")
    ).toBeInTheDocument();
  });

  it("changes one field's source and leaves what was written", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Biography");
    await user.type(await bio(), " de la informática");
    await user.click(
      within(row).getByRole("combobox", {
        name: "Source language for Biography",
      })
    );
    await user.click(screen.getByRole("option", { name: "French" }));
    expect(within(row).getByText("Une pionnière")).toBeInTheDocument();
    expect(await bio()).toHaveValue("Una pionera de la informática");
  });
});

describe("what a save sends", () => {
  it("sends the changed field alone, in the language, from the version read", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.clear(await bio());
    await user.type(await bio(), "Una precursora");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    const [slug, id, payload, options] = api.update.mock.calls[0] as [
      string,
      string,
      object,
      { locale: string },
    ];
    expect([slug, id, options.locale]).toEqual(["authors", "a1", "es"]);
    // No status, no shared field, no unchanged field, no claim.
    expect(payload).toEqual({ bio: "Una precursora", _rev: "7.es:3" });
    await waitFor(() =>
      expect(toast.success).toHaveBeenCalledWith("Spanish saved")
    );
  });

  it.each([
    ["keeps drafts", true],
    ["keeps none", false],
  ])(
    "names no status for a published language of a collection that %s",
    async (_what, draftsEnabled) => {
      const user = userEvent.setup();
      schemas.collection = { ...COLLECTION, draftsEnabled };
      renderWithProviders(<TranslationPage document={ENTRY} />);
      await user.type(await bio(), "!");
      await user.click(saveButton());
      await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
      // The body's own keys: an equality would pass over a status of
      // undefined, which is a status named all the same.
      const payload = api.update.mock.calls[0]?.[2] as object;
      expect(Object.keys(payload).sort()).toEqual(["_rev", "bio"]);
    }
  );

  it("claims a field written with no source as original", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(
      within(await field("Role / Title")).getByRole("textbox"),
      "Almirante"
    );
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(api.update.mock.calls[0]?.[2]).toEqual({
      jobTitle: "Almirante",
      _provenance: { jobTitle: { origin: "original" } },
      _rev: "7.es:3",
    });
  });

  it("saves again from the version the save stored", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    // The reads after the save answer what it stored.
    api.findByID.mockImplementation((_s: string, _i: string, read: Read) =>
      Promise.resolve({
        ...(read.everyLanguage ? LIVE : WRITTEN),
        bio: "Una pionera!",
        _rev: "7.es:4",
      })
    );
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    expect(api.update.mock.calls[1]?.[2]).toMatchObject({ _rev: "7.es:4" });
  });

  it("lets a required field stay empty in a language other than the default", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.clear(await bio());
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(api.update.mock.calls[0]?.[2]).toMatchObject({ bio: null });
  });

  it("sends nothing until something changed", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    expect(saveButton()).toBeDisabled();
  });

  it("puts a refusal of one field on that field", async () => {
    const user = userEvent.setup();
    api.update.mockRejectedValue(
      parseApiError(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Validation failed.",
            data: {
              errors: [
                {
                  path: "bio",
                  code: "TOO_LONG",
                  message: "Too long for a bio.",
                },
              ],
            },
          },
        },
        400
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    expect(
      await within(await field("Biography")).findByText("Too long for a bio.")
    ).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    // The words are still there, and still unsaved.
    expect(await bio()).toHaveValue("Una pionera!");
    expect(saveButton()).toBeEnabled();
  });

  it("asks before saving over a change made since it was read", async () => {
    const user = userEvent.setup();
    api.update.mockRejectedValueOnce(
      parseApiError(
        {
          error: {
            code: "STALE_VERSION",
            message: "The document changed.",
            data: { currentVersion: "8.es:3" },
          },
        },
        409
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    expect(
      await screen.findByRole("alertdialog", {
        name: "This document changed since you started editing",
      })
    ).toBeInTheDocument();
    expect(api.update).toHaveBeenCalledOnce();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("who may write", () => {
  it("is told plainly, and offered no save, where the reader may only look", async () => {
    reader.update = "refused";
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const textarea = await bio();
    expect(
      screen.getByText(/Your access lets you view this, but not change it/)
    ).toBeInTheDocument();
    expect(textarea).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("button", { name: /^Save( draft)?$/ })
    ).not.toBeInTheDocument();
  });

  it("shows no such notice to a reader who may write", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await field("Biography");
    expect(
      screen.queryByText(/Your access lets you view this/)
    ).not.toBeInTheDocument();
  });
});

describe("a translator who may read only this language", () => {
  /** Spanish as the server answers it for them: no other language's state. */
  const OWN = { ...WRITTEN, _translations: undefined };
  const sent = () => api.update.mock.calls[0]?.[2] as Record<string, unknown>;

  beforeEach(() => {
    reader.readsTranslations = false;
    // The read of every language is refused them.
    api.findByID.mockImplementation((_s: string, _i: string, read: Read) =>
      read.everyLanguage
        ? Promise.reject(
            parseApiError(
              { error: { code: "FORBIDDEN", message: "You may not." } },
              403
            )
          )
        : Promise.resolve(OWN)
    );
    // The list names the sources they may read of a text: here none. Role /
    // Title it lists nothing of.
    api.entryUnits.mockResolvedValue([
      { address: [{ field: "bio" }], path: "bio", canEdit: true, sources: [] },
    ]);
  });

  it("opens, with the language's own fields and their values", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(await bio()).toHaveValue("Una pionera");
    expect(
      within(await field("Role / Title")).getByRole("textbox")
    ).toBeInTheDocument();
    expect(screen.queryByText("You may not.")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Grace Hopper" })
    ).toBeInTheDocument();
  });

  it("names the shared fields they may read as shared, and no field withheld", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const shared = await screen.findByRole("region", { name: "Shared fields" });
    expect(
      within(shared)
        .getAllByRole("listitem")
        .map(item => item.textContent)
    ).toEqual(["Name", "Article count"]);
    expect(screen.queryByText("Secret")).not.toBeInTheDocument();
  });

  it("writes a text with no source as original content, as the list says", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Biography");
    expect(
      within(row).getByText(/written here as original Spanish/)
    ).toBeInTheDocument();
    expect(within(row).queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText(/^Writing/)).toHaveTextContent(
      "Writing Spanish as original content"
    );
    await user.type(await bio(), "!");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toMatchObject({
      _provenance: { bio: { origin: "original" } },
    });
  });

  it("claims nothing of a text whose sources it can't know", async () => {
    const user = userEvent.setup();
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const row = await field("Role / Title");
    expect(
      row.querySelector('[data-slot="translation-source-value"]')
    ).toBeNull();
    await user.type(within(row).getByRole("textbox"), "Almirante");
    await user.click(saveButton());
    await waitFor(() => expect(api.update).toHaveBeenCalledOnce());
    expect(sent()).toEqual({ jobTitle: "Almirante", _rev: "7.es:3" });
  });

  it("reads the language again without calling the refused read a failure", async () => {
    const user = userEvent.setup();
    api.update.mockRejectedValueOnce(
      parseApiError(
        {
          error: {
            code: "STALE_VERSION",
            message: "The document changed.",
            data: { currentVersion: "8.es:3" },
          },
        },
        409
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await user.type(await bio(), "!");
    await user.click(saveButton());
    const dialog = await screen.findByRole("alertdialog", {
      name: "This document changed since you started editing",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Load current version" })
    );
    await waitFor(() =>
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    );
    expect(
      screen.queryByText("The current version couldn't be loaded.")
    ).not.toBeInTheDocument();
    expect(await bio()).toHaveValue("Una pionera");
  });
});

describe("reviewing a field whose source changed", () => {
  const { get: send, post } = protectedApi;
  /** What the review asks for; everything else is asked as it was. */
  const asked = vi.fn();
  const kept = vi.fn();

  beforeEach(() => {
    asked.mockResolvedValue({
      available: true,
      sourceLocale: "en",
      before: "A pioneer of code",
      after: "A pioneer",
      valueFingerprint: "a".repeat(64),
      sourceFingerprint: "b".repeat(64),
    });
    kept.mockResolvedValue({ message: "Translation kept as it is." });
    vi.spyOn(protectedApi, "get").mockImplementation((path, options) =>
      path.includes("/source-change") ? asked(path) : send(path, options)
    );
    vi.spyOn(protectedApi, "post").mockImplementation((path, body, options) =>
      path.endsWith("/keep-current")
        ? kept(path, body)
        : post(path, body, options)
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const review = (name: string) =>
    screen.findByRole("button", { name: `What changed: ${name}` });

  it("is offered on that field alone, and reads nothing until it is opened", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await review("Biography");
    expect(
      screen.queryByRole("button", { name: "What changed: Role / Title" })
    ).toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });

  it("says there is no suggestion yet where the list holds none for the field", async () => {
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "bio" }],
        path: "bio",
        canEdit: true,
        outOfDate: true,
        sources: [
          { locale: "en", value: "A pioneer", fingerprint: "b".repeat(64) },
        ],
        suggestion: null,
      },
    ]);
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await userEvent.click(await review("Biography"));
    const shown = await screen.findByRole("group", {
      name: "Out of date: Biography",
    });
    expect(within(shown).getByText("No suggestion yet")).toBeInTheDocument();
  });

  it("says nothing of a suggestion where an older server leaves it out", async () => {
    api.entryUnits.mockResolvedValue([
      {
        address: [{ field: "bio" }],
        path: "bio",
        canEdit: true,
        outOfDate: true,
        sources: [
          { locale: "en", value: "A pioneer", fingerprint: "b".repeat(64) },
        ],
      },
    ]);
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await userEvent.click(await review("Biography"));
    const shown = await screen.findByRole("group", {
      name: "Out of date: Biography",
    });
    expect(within(shown).queryByText("No suggestion yet")).toBeNull();
  });

  it("says nothing of a suggestion where the list doesn't name the field", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await userEvent.click(await review("Biography"));
    const shown = await screen.findByRole("group", {
      name: "Out of date: Biography",
    });
    expect(within(shown).queryByText("No suggestion yet")).toBeNull();
  });

  it("keeps the translation, reads the document again and leaves the keyboard on the field", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await userEvent.click(await review("Biography"));
    const keep = await screen.findByRole("button", {
      name: "Keep current: Biography",
    });
    expect(asked).toHaveBeenCalledWith(
      "/collections/authors/entries/a1/source-change?locale=es&field=bio"
    );

    // As the document reads once its translation is kept.
    const upToDate = {
      ...WRITTEN,
      _translations: {
        ...WRITTEN._translations,
        es: {
          ...PUBLISHED,
          fields: { bio: { origin: "person", outOfDate: false } },
        },
      },
    };
    api.findByID.mockImplementation((_slug: string, _id: string, read: Read) =>
      Promise.resolve(read.everyLanguage ? LIVE : upToDate)
    );
    await userEvent.click(keep);

    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "What changed: Biography" })
      ).toBeNull()
    );
    expect(kept).toHaveBeenCalledWith(
      "/collections/authors/entries/a1/keep-current",
      {
        locale: "es",
        field: "bio",
        valueFingerprint: "a".repeat(64),
        sourceFingerprint: "b".repeat(64),
      }
    );
    expect(api.update).not.toHaveBeenCalled();
    expect(await bio()).toHaveFocus();
    expect(await bio()).toHaveValue("Una pionera");
  });

  it("keeps the words being written elsewhere on the page", async () => {
    renderWithProviders(<TranslationPage document={ENTRY} />);
    const job = within(await field("Role / Title")).getByRole("textbox");
    await userEvent.type(job, "Almirante");
    await userEvent.click(await review("Biography"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Keep current: Biography" })
    );

    await waitFor(() => expect(kept).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(job).toHaveValue("Almirante");
  });

  it("shows a reader who may only look what changed, and no choice", async () => {
    reader.update = "refused";
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await userEvent.click(await review("Biography"));
    await screen.findByRole("group", { name: "Out of date: Biography" });
    expect(
      screen.queryByRole("button", { name: "Keep current: Biography" })
    ).toBeNull();
  });
});

describe("where the page is offered", () => {
  const EDITOR = "/admin/collections/authors/a1";

  it.each([
    ["the default language", "?locale=en"],
    ["a language the site does not have", "?locale=xx"],
    ["no language", ""],
  ])("goes to the editor for %s", async (_what, search) => {
    go(search);
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await waitFor(() => expect(here()).toBe(EDITOR));
    expect(api.findByID).not.toHaveBeenCalled();
  });

  it("goes to the editor on a site with one language", async () => {
    branding.value = {
      plugins: [],
      locales: { ...LOCALES, locales: LOCALES.locales.slice(0, 1) },
    };
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await waitFor(() => expect(here()).toBe(EDITOR));
  });

  it("goes to the editor for a document with one text for every language", async () => {
    schemas.collection = { ...COLLECTION, localized: false };
    renderWithProviders(<TranslationPage document={ENTRY} />);
    await waitFor(() => expect(here()).toBe(EDITOR));
    expect(api.findByID).not.toHaveBeenCalled();
  });

  it("waits for the site's languages before sending anyone away", () => {
    branding.value = {};
    branding.status = { isPending: true, isUnavailable: false };
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      screen.getByRole("status", { name: "Loading the translation" })
    ).toBeInTheDocument();
    expect(here()).toBe("/admin/translations/collections/authors/a1?locale=es");
  });

  it("says when the languages never arrived, and asks again", async () => {
    const user = userEvent.setup();
    branding.value = {};
    branding.status = { isPending: false, isUnavailable: true };
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(
      screen.getByText("The site's languages couldn't be loaded.")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(branding.retry).toHaveBeenCalledOnce();
    expect(here()).toBe("/admin/translations/collections/authors/a1?locale=es");
  });

  it("says why a document could not be read, in the server's words", async () => {
    api.findByID.mockRejectedValue(
      parseApiError(
        { error: { code: "NOT_FOUND", message: "Not found." } },
        404
      )
    );
    renderWithProviders(<TranslationPage document={ENTRY} />);
    expect(await screen.findByText("Not found.")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open in editor" })
    ).toHaveAttribute("href", EDITOR);
  });
});
