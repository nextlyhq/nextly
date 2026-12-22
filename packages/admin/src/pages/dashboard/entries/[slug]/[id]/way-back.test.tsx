/**
 * The way back under an entry's page that cannot load its collection leads
 * where the reader may go. The schema builder's Collections list refuses a
 * reader who may not change the schema, so for them, and while the workspace
 * answer has not arrived, it leads to the Dashboard; a reader who may
 * change the schema goes back to the Collections list.
 *
 * The plausible broken page keeps the builder's list for everyone, which ends
 * a non-changer's click on "You don't have access to this page".
 *
 * @module pages/dashboard/entries/[slug]/[id]/way-back.test
 */
import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { renderWithProviders } from "../../../../../__tests__/utils";

/** What the server's workspace answer says of the reader. */
const reader = vi.hoisted(() => ({
  workspace: {} as { showBuilder?: boolean; mayChangeSchema?: boolean },
}));
vi.mock("@admin/context/providers/BrandingProvider", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/context/providers/BrandingProvider")
  >()),
  useBranding: () => reader.workspace,
}));

/** What the page's two reads answer, set by each test. */
const page = vi.hoisted(() => ({
  collection: undefined as Record<string, unknown> | undefined,
  collectionError: null as Error | null,
  entryError: null as Error | null,
}));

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

const SCHEMA_CHANGER = { showBuilder: true, mayChangeSchema: true };
const NON_CHANGER = { showBuilder: true, mayChangeSchema: false };

beforeEach(() => {
  reader.workspace = {};
  page.collection = undefined;
  page.collectionError = null;
  page.entryError = null;
});

// No collection read, and no error: the page says the collection is not found.
describe("the way back under an entry whose collection is not found", () => {
  it.each([
    [
      "a reader who may not change the schema",
      NON_CHANGER,
      "/admin",
      "← Back to Dashboard",
    ],
    [
      "a reader whose answer has not arrived",
      {},
      "/admin",
      "← Back to Dashboard",
    ],
    [
      "a reader who may change the schema",
      SCHEMA_CHANGER,
      "/admin/builder/collections",
      "← Back to Collections",
    ],
  ] as const)("leads %s where they may go", (_who, workspace, href, words) => {
    reader.workspace = workspace;

    renderWithProviders(
      <EditEntryPage params={{ slug: "site_pages", id: "one" }} />
    );

    expect(screen.getByRole("link", { name: words }).getAttribute("href")).toBe(
      href
    );
  });
});
