/**
 * A save that moves the run on to the next field, through the history the
 * admin really has: the address the queue writes passes the item's
 * unsaved-changes guard, which in the breath after a save still reads the form
 * as the dirty one it last drew. Nothing here stands in for the address
 * writes, the router's patch of history, or the guard; only the requests and
 * the reader's permissions are replaced.
 */
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { renderWithProviders } from "@admin/__tests__/utils";
import { useRouter } from "@admin/hooks/useRouter";

import TranslationsPage from "@admin/pages/dashboard/translations";

const api = vi.hoisted(() => ({
  findByID: vi.fn(),
  update: vi.fn(),
  entryUnits: vi.fn(),
}));
const schemas = vi.hoisted(() => ({
  collection: undefined as unknown,
}));
const reader = vi.hoisted(() => ({
  update: "allowed" as "allowed" | "refused",
  readsTranslations: true,
}));
const branding = vi.hoisted(() => ({
  value: {} as Record<string, unknown>,
  status: { isPending: false, isUnavailable: false },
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
vi.mock("@admin/hooks/useCanRequest", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useCanRequest")>()),
  useCanRequest: () => reader.readsTranslations,
}));
vi.mock("@admin/hooks/useUpdateAnswer", async importOriginal => ({
  ...(await importOriginal<typeof import("@admin/hooks/useUpdateAnswer")>()),
  useUpdateAnswer: () => reader.update,
}));
vi.mock("@admin/hooks/queries/useDocumentLockHolder", () => ({
  useDocumentLockHolder: () => null,
}));
vi.mock("@admin/hooks/useCurrentUserId", () => ({
  useCurrentUserId: () => "me",
}));
vi.mock("@admin/context/providers/BrandingProvider", () => ({
  useBranding: () => branding.value,
  useBrandingStatus: () => branding.status,
}));

const COLLECTION = {
  name: "pages",
  label: "Pages",
  localized: true,
  status: true,
  draftsEnabled: false,
  admin: { useAsTitle: "title" },
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "textarea", label: "Summary" },
  ],
};
const WRITTEN = {
  id: "a1",
  title: "Sobre",
  summary: "",
  status: "published",
  _rev: "3.es:1",
  _translations: {
    en: { translated: true, status: "published" },
    es: { translated: true, status: "published" },
  },
};
const LIVE = {
  ...WRITTEN,
  _translations: undefined,
  _allLocales: {
    title: { en: "About", es: "Sobre" },
    summary: { en: "A summary", es: "" },
  },
};
const UNITS = [
  {
    address: [{ field: "title" }],
    key: "title",
    path: "title",
    value: "Sobre",
    canEdit: true,
    sources: [{ locale: "en", value: "About", fingerprint: "f1" }],
    suggestion: null,
  },
  {
    address: [{ field: "summary" }],
    key: "summary",
    path: "summary",
    value: null,
    canEdit: true,
    sources: [{ locale: "en", value: "A summary", fingerprint: "f2" }],
    suggestion: null,
  },
];

/** The run's two fields, in the order the list shows them. */
const FIRST = { id: "a1", title: "About" };
const SECOND = { id: "a2", title: "Again" };
const queueItem = (field: { id: string; title: string }) => ({
  kind: "collection",
  collection: "pages",
  collectionLabel: "Pages",
  id: field.id,
  title: field.title,
  updatedAt: "2026-12-06T10:00:00.000Z",
  fields: [{ name: "title", label: "Title", state: "missing" }],
});

/** Mounts the admin's router, whose history patch lets the page see a write. */
function RouterSeat(): null {
  useRouter();
  return null;
}

/** The queue's reads, answered in place of the server's; restored after each test. */
let queueRead: MockInstance | undefined;
afterEach(() => {
  queueRead?.mockRestore();
  queueRead = undefined;
});

/** The page opened on the run's first field, its list answered by `answer`. */
async function openTheRun(
  answer: () => { items: unknown[]; meta: { total: number; limit: number } }
): Promise<void> {
  const { protectedApi } = await import("@admin/lib/api/protectedApi");
  const realGet = protectedApi.get;
  queueRead = vi
    .spyOn(protectedApi, "get")
    .mockImplementation(
      <T,>(path: string): Promise<T> =>
        path.startsWith("/translations/fields")
          ? Promise.resolve(answer() as T)
          : realGet<T>(path)
    );
  renderWithProviders(
    <>
      <RouterSeat />
      <TranslationsPage />
    </>
  );
  await screen.findByRole("button", {
    name: "About, Missing, Pages · Title",
  });
}

describe("a save that moves the run on", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.history.replaceState(
      null,
      "",
      "/admin/translations?locale=es&document=collection:pages:a1&field=title"
    );
    branding.value = {
      plugins: [],
      locales: {
        defaultLocale: "en",
        fallback: true,
        locales: [
          { code: "en", label: "English", rtl: false, fallbackLocale: [] },
          { code: "es", label: "Spanish", rtl: false, fallbackLocale: ["en"] },
        ],
      },
    };
    branding.status = { isPending: false, isUnavailable: false };
    reader.update = "allowed";
    reader.readsTranslations = true;
    schemas.collection = COLLECTION;
    api.entryUnits.mockResolvedValue(UNITS);
    api.findByID.mockImplementation(
      (_slug: string, _id: string, read: { everyLanguage?: boolean }) =>
        Promise.resolve(read.everyLanguage ? LIVE : WRITTEN)
    );
    api.update.mockResolvedValue({ item: { ...WRITTEN, _rev: "3.es:2" } });
  });

  it("reaches the next field, though the guard still reads the saved form as unsaved", async () => {
    // Once the first field is saved, the answer lists the second alone.
    await openTheRun(() =>
      api.update.mock.calls.length > 0
        ? { items: [queueItem(SECOND)], meta: { total: 1, limit: 50 } }
        : {
            items: [queueItem(FIRST), queueItem(SECOND)],
            meta: { total: 2, limit: 50 },
          }
    );
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );

    // The address moved to the second field, and its form is the one drawn.
    // A held write would leave the address on the saved field, which is off
    // the list now: nothing would be drawn.
    await waitFor(() =>
      expect(window.location.search).toContain(`pages%3A${SECOND.id}`)
    );
    await screen.findByRole("form", { name: "Again, Spanish translation" });
    expect(
      screen.queryByText("Choose a field on the left to work on it here.")
    ).toBeNull();
  });

  it("reaches the next field when Skip's unsaved words are discarded, asking once", async () => {
    await openTheRun(() => ({
      items: [queueItem(FIRST), queueItem(SECOND)],
      meta: { total: 2, limit: 50 },
    }));
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Borrador");
    await userEvent.click(screen.getByRole("button", { name: "Skip" }));

    // The queue asks, and its Discard is the only answer the move needs: the
    // item's own guard is told the question was answered, and does not ask it
    // again as the address moves.
    const ask = await screen.findByRole("alertdialog", {
      name: "Leave with unsaved changes?",
    });
    await userEvent.click(within(ask).getByRole("button", { name: "Discard" }));
    await waitFor(() =>
      expect(window.location.search).toContain(`pages%3A${SECOND.id}`)
    );
    await screen.findByRole("form", { name: "Again, Spanish translation" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("reaches the next field after Save anyway too", async () => {
    const { parseApiError } = await import("@admin/lib/api/parseApiError");
    // Someone saved the document after it was read: the first save is
    // refused, and the one made over theirs is stored.
    api.update.mockRejectedValueOnce(
      parseApiError(
        {
          error: {
            code: "STALE_VERSION",
            message: "The document changed.",
            data: { currentVersion: "3.es:2" },
          },
        },
        409
      )
    );
    await openTheRun(() => ({
      items: [queueItem(FIRST), queueItem(SECOND)],
      meta: { total: 2, limit: 50 },
    }));
    const group = await screen.findByRole("group", { name: "Title" });
    const input = within(group).getByRole("textbox", { name: "Title" });
    await userEvent.clear(input);
    await userEvent.type(input, "Acerca");
    await userEvent.click(
      screen.getByRole("button", { name: "Save and next" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Save anyway" })
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Replace their changes" })
    );

    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(window.location.search).toContain(`pages%3A${SECOND.id}`)
    );
    await screen.findByRole("form", { name: "Again, Spanish translation" });
  });
});
