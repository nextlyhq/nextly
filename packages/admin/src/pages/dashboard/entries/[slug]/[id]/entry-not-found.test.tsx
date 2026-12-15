/**
 * An entry's page that cannot find its entry says so in plain words, naming
 * the kind of entry by its collection's label, and every way back from the
 * page names the collection's list by its label, never its slug.
 *
 * @module pages/dashboard/entries/[slug]/[id]/entry-not-found.test
 */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ApiError } from "@admin/lib/api/parseApiError";
import { labelInSentence } from "@admin/lib/collection-label";

import { renderWithProviders } from "../../../../../__tests__/utils";

/** What the page's two reads answer, set by each test. */
const page = vi.hoisted(() => ({
  collection: undefined as Record<string, unknown> | undefined,
  collectionError: null as Error | null,
  entryError: null as Error | null,
}));

/** An answer the server gave, as the admin's API client hands it on. */
function answered(status: number, code: string, message: string): ApiError {
  const error = new Error(message) as ApiError;
  error.status = status;
  error.code = code;
  return error;
}

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({
  useDocumentLock: () => ({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
  }),
}));
vi.mock("@admin/components/features/releases/ScheduledReleaseBanner", () => ({
  ScheduledReleaseBanner: () => null,
}));
vi.mock("@admin/components/features/releases/ScheduleDocumentAction", () => ({
  useScheduleDocumentAction: () => ({ dialog: null, contributed: null }),
}));
vi.mock(
  "@admin/components/features/entries/publish-parts/usePublishPartsAction",
  () => ({ usePublishPartsAction: () => ({ dialog: null, contributed: null }) })
);
vi.mock("@admin/hooks/queries/useCollections", () => ({
  useCollectionSchema: () => ({
    data: page.collection,
    isLoading: false,
    error: page.collectionError,
  }),
}));
vi.mock("@admin/hooks/queries/entry-read-start", () => ({
  useEntryReadStart: () => ({ ready: true, draft: false }),
}));
vi.mock("@admin/hooks/queries/useEntry", () => ({
  useEntry: () => ({ data: undefined, isLoading: false, error: null }),
}));
vi.mock("@admin/hooks/queries/useStoredReferences", () => ({
  useStoredEntry: () => ({ data: undefined, isLoading: false, error: null }),
  useWithStoredReferences: () => ({
    document: undefined,
    isLoading: false,
    error: page.entryError,
    latest: undefined,
  }),
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => "allowed",
}));
vi.mock("@admin/hooks/useCanRequest", () => ({
  useCanRequest: () => true,
  useAsksTranslationStatus: () => false,
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({ defaultLocale: "en", enabled: false, locales: [] }),
}));
vi.mock("@admin/hooks/useEditorLocale", () => ({
  useEditorLocale: () => ({
    locale: undefined,
    changeLocale: vi.fn(),
    resetLocale: vi.fn(),
    seedFromLocale: undefined,
    clearSeed: vi.fn(),
  }),
}));
vi.mock("@admin/hooks/useTranslationMode", () => ({
  useTranslationMode: () => ({
    translateFrom: undefined,
    enterTranslationMode: vi.fn(),
    exitTranslationMode: vi.fn(),
  }),
}));

import EditEntryPage from "./index";

/** A collection named for people: "Page" for one entry, "Pages" for the list. */
const PAGES = {
  name: "site_pages",
  label: "Page",
  labels: { singular: "Page", plural: "Pages" },
  slug: "site_pages",
  fields: [],
};

beforeEach(() => {
  page.collection = PAGES;
  page.collectionError = null;
  page.entryError = null;
});

describe("an entry the server cannot find", () => {
  it("says the page doesn't exist or was deleted, and leads back to Pages", () => {
    page.entryError = answered(404, "NOT_FOUND", "Not found.");
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "missing" }} />
    );
    expect(
      screen.getByText("This page doesn't exist, or it was deleted.")
    ).toBeTruthy();
    expect(screen.queryByText("Not found.")).toBeNull();
    expect(
      screen.getByRole("button", { name: "← Back to Pages" })
    ).toBeTruthy();
    expect(screen.queryByText(/site_pages/)).toBeNull();
  });

  it("says an entry doesn't exist where the collection names no kind of entry, and never shows its slug", () => {
    page.collection = {
      name: "site_pages",
      label: "",
      slug: "site_pages",
      fields: [],
    };
    page.entryError = answered(404, "NOT_FOUND", "Not found.");
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "missing" }} />
    );
    expect(
      screen.getByText("This entry doesn't exist, or it was deleted.")
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "← Back to the list" })
    ).toBeTruthy();
    expect(screen.queryByText(/site_pages/)).toBeNull();
  });

  it("names the kind as the admin's other sentences do, keeping a label written in capitals", () => {
    // One rule for a label inside a sentence (`labelInSentence`), shared with
    // the create dialog and the note on an entry whose stage was removed, so
    // the admin never reads one label two ways.
    for (const singular of ["Blog Post", "Page", "FAQ", "iPhone guide"]) {
      page.collection = { ...PAGES, labels: { singular, plural: "Items" } };
      page.entryError = answered(404, "NOT_FOUND", "Not found.");
      const { unmount } = renderWithProviders(
        <EditEntryPage params={{ slug: "site_pages", id: "missing" }} />
      );
      expect(
        screen.getByText(
          `This ${labelInSentence(singular)} doesn't exist, or it was deleted.`
        )
      ).toBeTruthy();
      unmount();
    }
    expect(labelInSentence("FAQ")).toBe("FAQ");
  });

  it("says entry where the collection has only a list's label, and leads back to it", () => {
    // A bare label often names the list ("Pages"), so it never stands for
    // one entry; the way back still reads it.
    page.collection = {
      name: "site_pages",
      label: "Pages",
      slug: "site_pages",
      fields: [],
    };
    page.entryError = answered(404, "NOT_FOUND", "Not found.");
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "missing" }} />
    );
    expect(
      screen.getByText("This entry doesn't exist, or it was deleted.")
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "← Back to Pages" })
    ).toBeTruthy();
  });

  it("never takes a collection the server can't find for a missing entry", () => {
    // Both reads answer not found: the collection's answer is shown as the
    // server gave it, since no entry of a missing collection was asked for.
    page.collection = undefined;
    page.collectionError = answered(404, "NOT_FOUND", "Collection not found.");
    page.entryError = answered(404, "NOT_FOUND", "Not found.");
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "p1" }} />
    );
    expect(screen.getByText("Collection not found.")).toBeTruthy();
    expect(screen.queryByText(/doesn't exist, or it was deleted/)).toBeNull();
  });

  it("shows any other answer as the server gave it, with the way back named by the label", () => {
    page.entryError = answered(403, "FORBIDDEN", "You can't see pages.");
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "p1" }} />
    );
    expect(screen.getByText("You can't see pages.")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "← Back to Pages" })
    ).toBeTruthy();
  });
});

describe("every way back from the page", () => {
  it("names the list by its label where the address has no entry id", () => {
    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "" }} />
    );
    expect(
      screen.getByRole("button", { name: "← Back to Pages" })
    ).toBeTruthy();
    expect(screen.queryByText(/site_pages/)).toBeNull();
  });
});
