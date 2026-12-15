/**
 * The history panel. What matters is that each state says something true: no
 * history yet is not an error, a failed load is not an empty document, and
 * previewing a version never implies it is the live one.
 */
import userEvent from "@testing-library/user-event";
import type { FieldConfig } from "nextly/config";
import { useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { answerMediaQueries } from "@admin/__tests__/helpers/media-query";
import { act, render, screen, waitFor, within } from "@admin/__tests__/utils";

const {
  useVersionsMock,
  useVersionMock,
  eventsMock,
  restoreMock,
  setLabelMock,
  mutateMock,
  toastErrorMock,
  toastSuccessMock,
  markSeenMock,
} = vi.hoisted(() => ({
  useVersionsMock: vi.fn(),
  useVersionMock: vi.fn(),
  // No events unless a case gives some: a document's versions alone.
  eventsMock: vi.fn(
    (): Record<string, unknown> => ({
      data: { pages: [{ items: [], meta: { total: 0 } }] },
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
      refetch: vi.fn(),
    })
  ),
  restoreMock: vi.fn(),
  setLabelMock: vi.fn(),
  mutateMock: vi.fn(),
  toastErrorMock: vi.fn(),
  toastSuccessMock: vi.fn(),
  // Resolves like the route; `clearAllMocks` keeps this between tests.
  markSeenMock: vi.fn(() =>
    Promise.resolve({ message: "Marked as seen.", item: {} })
  ),
}));

// The mark a shown version sends. Only this call is replaced; everything else
// the panel reads stays real.
vi.mock("@admin/services/versionApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/versionApi")
  >("@admin/services/versionApi");
  return {
    ...actual,
    versionApi: { ...actual.versionApi, markSeen: markSeenMock },
  };
});

vi.mock("@admin/components/ui", async () => {
  const actual = await vi.importActual<typeof import("@admin/components/ui")>(
    "@admin/components/ui"
  );
  return {
    ...actual,
    toast: { success: toastSuccessMock, error: toastErrorMock },
  };
});

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersions: (...a: unknown[]) => useVersionsMock(...a),
  useVersion: (...a: unknown[]) => useVersionMock(...a),
  useRestoreVersion: (...a: unknown[]) => restoreMock(...a),
  useSetVersionLabel: (...a: unknown[]) => setLabelMock(...a),
  useDocumentEvents: () => eventsMock(),
  useVersionDiff: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import {
  DocumentHistoryContext,
  type EditorRestoreSurface,
  type RestoreAffordance,
} from "../document-history-context";
import { VersionHistorySheet } from "../VersionHistorySheet";

// The grants the reader holds, set per case: none by default. Only the grant
// check is the case's; the rest of the reader's access is the real hook's.
const reader = vi.hoisted(() => ({ held: [] as string[] }));
vi.mock("@admin/hooks/useCurrentUserPermissions", async importOriginal => {
  const actual =
    await importOriginal<
      typeof import("@admin/hooks/useCurrentUserPermissions")
    >();
  return {
    ...actual,
    useCurrentUserPermissions: () => ({
      ...actual.useCurrentUserPermissions(),
      hasPermission: (slug: string) => reader.held.includes(slug),
    }),
  };
});
beforeEach(() => {
  reader.held = [];
});

const scope = { kind: "collection" as const, slug: "posts", entryId: "e1" };
const fields = [
  { name: "title", type: "text", label: "Title" },
] as FieldConfig[];

function listState(overrides: Record<string, unknown> = {}) {
  return {
    data: { pages: [{ items: [], meta: { hasNext: false } }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    error: null,
    ...overrides,
  };
}

/** The document's events as the query hands them over: none, unless given. */
function eventState(overrides: Record<string, unknown> = {}) {
  return {
    data: { pages: [{ items: [], meta: { total: 0 } }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    ...overrides,
  };
}

function detailState(overrides: Record<string, unknown> = {}) {
  return { data: undefined, isLoading: false, error: null, ...overrides };
}

function version(versionNo: number) {
  return {
    id: `v${versionNo}`,
    versionNo,
    status: "published",
    isAutosave: false,
    label: null,
    locale: null,
    sourceVersionNo: null,
    createdBy: "u1",
    author: { id: "u1", name: "Ada" },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function renderSheet(props: Record<string, unknown> = {}) {
  return render(
    <VersionHistorySheet open onOpenChange={vi.fn()} scope={scope} {...props} />
  );
}

/**
 * The row the panel's title sits in, located from the title itself.
 *
 * The close control's LOCATION is the property under test, not merely its
 * existence: a control that lives in the footer's action row is the defect,
 * because that row gains three compare buttons on selection and wraps at this
 * width, carrying the only exit off-screen. So the tests ask which region
 * holds the control. Scoping by the title's own row rather than by a class
 * keeps the assertion about structure the reader can see.
 */
function titleRow(): HTMLElement {
  const title = screen.getByRole("heading", {
    name: /^(History|Version \d+)$/,
  });
  const row = title.closest("div");
  if (!row) throw new Error("panel title row not found");
  return row;
}

/**
 * Whether an element is reachable to assistive technology: present, and with no
 * ancestor withdrawing it from the accessibility tree. A modal surface marks
 * everything outside itself this way, so this is the property that separates a
 * panel the document sits beside from one the document hides behind.
 */
function reachable(element: Element | null): boolean {
  if (!element) return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.getAttribute("aria-hidden") === "true") return false;
    if (node.hasAttribute("inert")) return false;
  }
  return true;
}

/**
 * Renders the panel with a document context and returns a reader for what it
 * publishes. The restore TRIGGER lives in the title bar now, so a test that wants
 * to exercise restoring asks the panel for it rather than clicking a control
 * this component no longer renders.
 */
function renderPublishing(
  props: Record<string, unknown> = {},
  editor?: EditorRestoreSurface
) {
  const setRestore = vi.fn();
  const setViewing = vi.fn();
  render(
    <DocumentHistoryContext.Provider
      value={{
        viewing: null,
        setViewing,
        restore: null,
        setRestore,
        ...(editor ? { editor } : {}),
      }}
    >
      <VersionHistorySheet
        open
        onOpenChange={vi.fn()}
        scope={scope}
        {...props}
      />
    </DocumentHistoryContext.Provider>
  );
  const published = () =>
    setRestore.mock.calls.at(-1)?.[0] as
      | {
          canRestore: boolean;
          request: () => void;
          returnToCurrent: () => void;
        }
      | undefined;
  return { setRestore, setViewing, published };
}

/** An editor a restore puts values into, holding "Now" in its title. */
function fakeEditor() {
  const undo = vi.fn();
  const apply = vi.fn(() => ({ undo }));
  const editor: EditorRestoreSurface = {
    restore: {
      apply,
      restoredFromForSave: vi.fn(),
      saved: vi.fn(),
      formReset: vi.fn(),
      holds: vi.fn(() => false),
    },
    fields: [{ name: "title", type: "text", label: "Title" } as FieldConfig],
    currentValues: () => ({ title: "Now" }),
    dirtyFields: () => new Set<string>(),
    canEdit: () => true,
  };
  return { editor, apply, undo };
}

describe("VersionHistorySheet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventsMock.mockReturnValue(eventState());
    // Every test starts from an address naming no panel, as a page load does.
    window.history.replaceState(null, "", "/");
    useVersionsMock.mockReturnValue(listState());
    useVersionMock.mockReturnValue(detailState());
    eventsMock.mockReturnValue(eventState());
    restoreMock.mockReturnValue({ mutate: mutateMock, isPending: false });
    setLabelMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  });

  it("offers a holder of “View activity log” this entry in the log, and a Single's for a Single", () => {
    reader.held = ["read-activity-log"];
    const { unmount } = renderSheet();
    expect(
      screen
        .getByRole("link", { name: "See this entry in the Activity log" })
        .getAttribute("href")
    ).toBe("/admin/settings/activity-log?target=entry%3Aposts%3Ae1");
    unmount();
    renderSheet({
      scope: { kind: "single", slug: "homepage", documentId: "d1" },
    });
    expect(
      screen
        .getByRole("link", { name: "See this Single in the Activity log" })
        .getAttribute("href")
    ).toBe("/admin/settings/activity-log?target=single%3Ahomepage");
  });

  it("offers no way into the log to a reader without the grant", () => {
    renderSheet();
    // The panel is drawn, so the link's absence is the gate.
    expect(
      screen.getByRole("heading", { name: "History" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Activity log/ })).toBeNull();
  });

  it("lists the versions it received", () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(2), version(1)], meta: { hasNext: false } },
          ],
        },
      })
    );

    renderSheet();

    expect(
      screen.getByRole("button", { name: /Version 2\b/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Version 1\b/ })
    ).toBeInTheDocument();
  });

  it("says a document with no history has none, rather than erroring", () => {
    renderSheet();

    // A heading, not a paragraph: it is the only content in an empty panel, so
    // it has to be something assistive technology can land on.
    expect(
      screen.getByRole("heading", { name: /No versions yet/ })
    ).toBeInTheDocument();
  });

  it("offers a retry when history could not be loaded", () => {
    // A failed load must not render as an empty history, which would claim the
    // document has never been saved.
    useVersionsMock.mockReturnValue(listState({ isError: true }));

    renderSheet();

    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Try again/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /No versions yet/ })
    ).toBeNull();
  });

  it("says history could not be loaded when its events failed, though its versions loaded", async () => {
    // Events read as none would drop unpublishes and discards from the story,
    // and pin a withdrawn version as currently published.
    const refetchVersions = vi.fn();
    const refetchEvents = vi.fn();
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(2)], meta: { hasNext: false } }] },
        refetch: refetchVersions,
      })
    );
    eventsMock.mockReturnValue(
      eventState({ data: undefined, isError: true, refetch: refetchEvents })
    );

    renderSheet();

    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText(/Currently published/)).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(
      [refetchVersions, refetchEvents].map(f => f.mock.calls.length)
    ).toEqual([1, 1]);
  });

  it("is loading while its events are", () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(2)], meta: { hasNext: false } }] },
      })
    );
    eventsMock.mockReturnValue(
      eventState({ data: undefined, isLoading: true })
    );

    renderSheet();

    expect(screen.getByRole("status")).toHaveTextContent(/Loading history/);
    expect(screen.queryByText(/Currently published/)).toBeNull();
  });

  it("warns that history may be out of date when its events' refresh failed", async () => {
    const refetchEvents = vi.fn();
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(2)], meta: { hasNext: false } }] },
      })
    );
    eventsMock.mockReturnValue(
      eventState({
        isError: true,
        isRefetchError: true,
        refetch: refetchEvents,
      })
    );

    renderSheet();

    expect(
      screen.getByText(/Couldn't refresh this history/)
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(refetchEvents).toHaveBeenCalledTimes(1);
  });

  it("offers a retry when a background refresh fails after history has loaded", async () => {
    // A focus or mount head revalidation can fail with rows already on screen.
    // They stay (possibly stale), so the freshness gate holds compare + load
    // more; without this control the only recovery is reopening the panel.
    const refetch = vi.fn();
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(2), version(1)], meta: { hasNext: false } },
          ],
        },
        isError: true,
        isRefetchError: true,
        refetch,
      })
    );

    renderSheet();

    // The loaded rows are kept, not replaced by the full-panel load error.
    expect(
      screen.getByRole("button", { name: /Version 2\b/ })
    ).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(
      screen.getByText(/Couldn't refresh this history/)
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("disables the retry while a refresh is already in flight", () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(2)], meta: { hasNext: false } }] },
        isRefetchError: true,
        isRefetching: true,
      })
    );

    renderSheet();

    expect(screen.getByRole("button", { name: /Retrying/ })).toBeDisabled();
  });

  it("shows the full-panel error, not the stale-history banner, when nothing loaded", () => {
    // With no rows the failure is a load error, not a stale refresh: the
    // full-panel message owns that state and the banner must stay out of it.
    useVersionsMock.mockReturnValue(
      listState({ isError: true, isRefetchError: true })
    );

    renderSheet();

    expect(screen.getByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument();
  });

  it("keeps a retry reachable from a preview when the head refresh fails", async () => {
    // In preview the freshness gate withholds the comparison; the retry has to
    // remain reachable or the comparison cannot recover without a reopen.
    const refetch = vi.fn();
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
        isError: true,
        isRefetchError: true,
        refetch,
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    // Beside the document, where the panel keeps its controls on screen
    // while a version is read.
    answerMediaQueries(true);
    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));

    expect(
      screen.queryByRole("button", { name: /Open full comparison/ })
    ).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(refetch).toHaveBeenCalled();
  });

  it("marks a version seen once when it is shown, and the list marks nothing", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));
    // Where the open panel's address stands.
    window.history.replaceState(
      null,
      "",
      "/admin/collections/posts/e1?history=1"
    );

    const { rerender } = renderSheet();
    // The list names versions without showing any of them.
    expect(markSeenMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));
    await waitFor(() => expect(markSeenMock).toHaveBeenCalledTimes(1));
    expect(markSeenMock).toHaveBeenCalledWith(scope, 2);

    // Staying on the same version is the same showing.
    rerender(<VersionHistorySheet open onOpenChange={vi.fn()} scope={scope} />);
    expect(markSeenMock).toHaveBeenCalledTimes(1);
    // Back to the list, as the address moves when the author leaves the
    // version, and the same version chosen again: a new showing, marked again.
    act(() => {
      window.history.replaceState(
        null,
        "",
        "/admin/collections/posts/e1?history=1"
      );
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await userEvent.click(
      await screen.findByRole("button", { name: /Version 2/ })
    );
    await waitFor(() => expect(markSeenMock).toHaveBeenCalledTimes(2));
    expect(markSeenMock).toHaveBeenLastCalledWith(scope, 2);
  });

  it("marks nothing for a document whose writes are refused", async () => {
    // Its collection or Single was removed from code, and the mark is a write.
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    renderSheet({ writesRefused: true });
    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));

    // The version is chosen and shown, as for any reader; only the mark,
    // which the same showing sends for any other document, is not.
    await waitFor(() =>
      expect(useVersionMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ versionNo: 2 })
      )
    );
    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("marks nothing while the chosen version has not arrived", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ isLoading: true }));

    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));

    expect(markSeenMock).not.toHaveBeenCalled();
  });

  it("offers no compare dialog: a comparison is read on its own page", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    // Beside the document, where the panel keeps its controls on screen
    // while a version is read.
    answerMediaQueries(true);
    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    // The version is chosen, so this is where the dialog was offered from.
    expect(
      screen.getByRole("button", { name: /Open full comparison/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Compare with/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /Compar/ })).toBeNull();
  });

  it("offers the full comparison only once the pair it would open is known", async () => {
    // Omitting the pair does not open "this version against nothing": the
    // destination reads an absent pair as the two NEWEST versions, so the
    // control would silently show a comparison the reader did not ask for.
    // Version 1 is the oldest loaded and has no predecessor.
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [{ items: [version(1)], meta: { hasNext: false } }],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: /Version 1/ }));

    expect(
      screen.queryByRole("button", { name: /Open full comparison/ })
    ).not.toBeInTheDocument();
  });

  it("offers it when a predecessor IS known", async () => {
    // The control for the test above: gating on a resolved pair must not hide
    // the action for every version.
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    // Beside the document, where the panel keeps its controls on screen
    // while a version is read.
    answerMediaQueries(true);
    renderSheet();
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    expect(
      screen.getByRole("button", { name: /Open full comparison/ })
    ).toBeInTheDocument();
  });

  it("opens the comparison of a past version with the newest in its language", async () => {
    // Localized: the newest version overall is another language's, so
    // "current" is the newest in the chosen version's own.
    const inLocale = (versionNo: number, locale: string) => ({
      ...version(versionNo),
      locale,
    });
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            {
              items: [
                inLocale(5, "es"),
                inLocale(4, "en"),
                inLocale(3, "en"),
                inLocale(2, "en"),
              ],
              meta: { hasNext: false },
            },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));
    answerMediaQueries(true);
    renderSheet();

    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));
    await userEvent.click(
      screen.getByRole("button", { name: "Compare with current" })
    );

    // The comparison page, naming the pair and the language it is in.
    const address = new URLSearchParams(window.location.search);
    expect(window.location.pathname).toMatch(/\/versions$/);
    expect({
      from: address.get("from"),
      to: address.get("to"),
      locale: address.get("locale"),
    }).toEqual({ from: "2", to: "4", locale: "en" });
  });

  it("leaves the document reachable while its history is open", () => {
    /*
     * A window wide enough to hold the panel BESIDE the document, which is the
     * condition this behaviour is now attached to. The panel is only non-modal
     * where the layout has made room for it; over a window too narrow for both
     * it covers the document, and modal is the honest state there — see
     * `VersionHistorySheet.reservation.test`.
     *
     * Stated rather than inherited: the global stub answers "no match" to every
     * query, so a test about the window's size that does not set one up is
     * asserting against the stub.
     */
    answerMediaQueries(true);
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(1)], meta: { hasNext: false } }] },
      })
    );

    render(
      <>
        <input aria-label="Title" defaultValue="the live document" />
        <VersionHistorySheet open onOpenChange={vi.fn()} scope={scope} />
      </>
    );

    // The panel and the document are both on screen, which is the point: an
    // editor reads a version against what is live. A modal surface withdraws
    // everything outside itself from the accessibility tree, so the document
    // being present is not enough — it has to still be reachable.
    expect(
      screen.getByRole("button", { name: /Version 1\b/ })
    ).toBeInTheDocument();
    expect(reachable(screen.getByLabelText("Title"))).toBe(true);
  });

  it("offers more only when another page exists", () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(1)], meta: { hasNext: false } }] },
        hasNextPage: false,
      })
    );
    const { unmount } = renderSheet();
    expect(
      screen.queryByRole("button", { name: /Load more/ })
    ).not.toBeInTheDocument();
    unmount();

    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(1)], meta: { hasNext: true } }] },
        hasNextPage: true,
      })
    );
    renderSheet();
    expect(
      screen.getByRole("button", { name: /Load more/ })
    ).toBeInTheDocument();
  });

  it("hands the document what a version is compared with, unknown while older pages remain", async () => {
    // Version 3 is the oldest LOADED, with more history beyond it: its
    // predecessor exists but has not arrived, so it must not be presented as
    // the first version, its changes left unmarked.
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: true } }] },
        hasNextPage: true,
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));
    const { setViewing } = renderPublishing();

    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() =>
      expect(setViewing.mock.calls.at(-1)?.[0]).toMatchObject({
        versionNo: 3,
        comparedWith: { kind: "unknown" },
      })
    );
  });

  it("hands the document the newest in a linked version's language, though its row is not loaded", async () => {
    // A link names version 1, beyond the loaded rows; its own read says it
    // holds English, and the newest English version is loaded.
    window.history.pushState(
      {},
      "",
      "/admin/collections/posts/e1?history=1&version=1"
    );
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            {
              items: [
                { ...version(6), locale: "es" },
                { ...version(5), locale: "en" },
              ],
              meta: { hasNext: true },
            },
          ],
        },
        hasNextPage: true,
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { ...version(1), locale: "en", snapshot: {} } })
    );
    const { setViewing } = renderPublishing();

    await waitFor(() =>
      expect(setViewing.mock.calls.at(-1)?.[0]).toMatchObject({
        versionNo: 1,
        newestInLocale: 5,
      })
    );
    window.history.pushState({}, "", "/");
  });

  it("hands the document the version before, once it is loaded", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(1)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));
    const { setViewing } = renderPublishing();

    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    // Version 2 was pruned: the version before 3 is 1.
    await waitFor(() =>
      expect(setViewing.mock.calls.at(-1)?.[0]).toMatchObject({
        comparedWith: { kind: "version", versionNo: 1 },
      })
    );
  });

  it("hands the chosen version to the document rather than previewing it", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Old title" }, locale: null } })
    );

    const setViewing = vi.fn();
    render(
      <DocumentHistoryContext.Provider
        value={{
          viewing: null,
          setViewing,
          restore: null,
          setRestore: vi.fn(),
        }}
      >
        <VersionHistorySheet open onOpenChange={vi.fn()} scope={scope} />
      </DocumentHistoryContext.Provider>
    );
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    // The panel no longer draws the version: a 480px column cannot show a page
    // as it read, so the document does it and the panel stays a timeline.
    await waitFor(() =>
      expect(setViewing).toHaveBeenCalledWith(
        expect.objectContaining({
          versionNo: 3,
          snapshot: { title: "Old title" },
        })
      )
    );
    expect(screen.queryByText(/Viewing version/)).toBeNull();
  });

  it("publishes whether the caller may restore, rather than rendering a button", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    const { published } = renderPublishing(
      { canRestore: true },
      fakeEditor().editor
    );
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    // The control is in the title bar over the version; this panel supplies the
    // permission and the trigger.
    await waitFor(() => expect(published()?.canRestore).toBe(true));
    expect(
      screen.queryByRole("button", { name: /Restore this version/ })
    ).toBeNull();
  });

  it("offers no restore where no editor is there to take the values", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(detailState({ data: { snapshot: {} } }));

    const { published } = renderPublishing({ canRestore: true });
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() => expect(published()).toBeDefined());
    expect(published()?.canRestore).toBe(false);
  });

  it("lists the fields before restoring, rather than restoring on the first request", async () => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then" } } })
    );
    const { editor, apply } = fakeEditor();

    const { published } = renderPublishing({ canRestore: true }, editor);
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
    await waitFor(() => expect(published()).toBeDefined());

    act(() => published()!.request());

    expect(apply).not.toHaveBeenCalled();
    expect(
      await screen.findByText(/^Restore from /)
    ).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Title/ })).toBeChecked();
  });

  it("opens the restore list for the version an address hands it from the comparison page", async () => {
    window.history.pushState(
      {},
      "",
      "/admin/collections/posts/e1?history=1&version=3&restore=1"
    );
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then" } } })
    );
    const { editor, apply } = fakeEditor();

    renderPublishing({ canRestore: true }, editor);

    expect(
      await screen.findByText(/^Restore from /)
    ).toBeInTheDocument();
    // Asked once: the address no longer says to restore.
    expect(window.location.search).not.toContain("restore=");
    expect(apply).not.toHaveBeenCalled();
    window.history.pushState({}, "", "/");
  });

  it("chooses the one field the comparison page asked for by name, and lists the rest", async () => {
    window.history.pushState(
      {},
      "",
      "/admin/collections/posts/e1?history=1&version=3&restore=views"
    );
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then", views: 1 } } })
    );
    const { editor } = fakeEditor();
    editor.fields = [
      { name: "title", type: "text", label: "Title" } as FieldConfig,
      { name: "views", type: "number", label: "Views" } as FieldConfig,
    ];
    editor.currentValues = () => ({ title: "Now", views: 2 });

    renderPublishing({ canRestore: true }, editor);

    expect(
      await screen.findByRole("checkbox", { name: /Views/ })
    ).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Title/ })).not.toBeChecked();
    expect(window.location.search).not.toContain("restore=");
    window.history.pushState({}, "", "/");
  });

  /** The English editor of a translated document: Title translated, Price shared. */
  function englishEditor() {
    const made = fakeEditor();
    made.editor.fields = [
      { name: "title", type: "text", label: "Title" } as FieldConfig,
      { name: "price", type: "number", label: "Price" } as FieldConfig,
    ];
    made.editor.currentValues = () => ({ title: "Now", price: 9 });
    made.editor.translatable = new Set(["title"]);
    made.editor.language = "English";
    made.editor.locale = "en";
    return made;
  }

  /** A Spanish version 3, as a translation page's "Restore in the document" names it. */
  function spanishVersion(restore: string) {
    window.history.pushState(
      {},
      "",
      `/admin/collections/posts/e1?history=1&version=3&restore=${restore}`
    );
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            {
              items: [{ ...version(3), locale: "es" }],
              meta: { hasNext: false },
            },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({
        data: { locale: "es", snapshot: { title: "Entonces", price: 5 } },
      })
    );
  }

  it("opens the restore list for a shared field another language's version is handed over for", async () => {
    spanishVersion("price");
    const { editor, apply } = englishEditor();

    renderPublishing({ canRestore: true }, editor);

    // Only the field asked for is chosen; the Spanish title stays with Spanish.
    expect(
      await screen.findByRole("checkbox", { name: /Price/ })
    ).toBeChecked();
    const title = screen.getByRole("checkbox", { name: /Title/ });
    expect(title).not.toBeChecked();
    expect(title).toBeDisabled();
    expect(
      screen.getByText("Restored on its language's translation page")
    ).toBeInTheDocument();
    expect(window.location.search).not.toContain("restore=");

    await userEvent.click(
      screen.getByRole("button", { name: /Restore 1 field/ })
    );
    expect(apply).toHaveBeenCalledWith({ price: 5 }, 3, expect.any(Function));
    window.history.pushState({}, "", "/");
  });

  it("still offers Restore… for a handed-over version after its list is cancelled", async () => {
    spanishVersion("price");
    const { editor } = englishEditor();

    const { published } = renderPublishing({ canRestore: true }, editor);
    expect(
      await screen.findByRole("checkbox", { name: /Price/ })
    ).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(screen.queryByText(/^Restore from /)).toBeNull()
    );

    // The document's "Restore…" stays, and asks again for the same field.
    expect(published()?.canRestore).toBe(true);
    act(() => published()!.request());
    expect(
      await screen.findByRole("checkbox", { name: /Price/ })
    ).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Title/ })).not.toBeChecked();
    window.history.pushState({}, "", "/");
  });

  it("drops a hand-off for a translated field of another language's version", async () => {
    spanishVersion("title");
    const { editor } = englishEditor();

    renderPublishing({ canRestore: true }, editor);

    await waitFor(() =>
      expect(window.location.search).not.toContain("restore=")
    );
    expect(screen.queryByText(/^Restore from /)).toBeNull();
    window.history.pushState({}, "", "/");
  });

  it("puts the chosen values into the editor, never writing, and offers Undo", async () => {
    // Over the document, as a page: the panel steps away and the notice is a
    // toast.
    answerMediaQueries(false);
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then" } } })
    );
    const { editor, apply, undo } = fakeEditor();

    const { published } = renderPublishing({ canRestore: true }, editor);
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
    await waitFor(() => expect(published()).toBeDefined());
    act(() => published()!.request());
    await userEvent.click(
      await screen.findByRole("button", { name: /Restore 1 field/ })
    );

    // With each field's type, which the restore compares the field by.
    // And the version's name for the field's mark: its time, as it has none.
    expect(apply).toHaveBeenCalledWith(
      { title: "Then" },
      3,
      expect.any(Function),
      expect.stringMatching(/\d:\d\d/)
    );
    // Nothing goes to the server: the person's save is the only write.
    expect(mutateMock).not.toHaveBeenCalled();
    expect(toastSuccessMock).toHaveBeenCalledWith(
      expect.stringMatching(/^1 field restored from /),
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      })
    );
    const options = toastSuccessMock.mock.calls.at(-1)?.[1] as {
      action: { onClick: () => void };
    };
    options.action.onClick();
    expect(undo).toHaveBeenCalled();
  });

  it("stays open beside the document after a restore, with its notice and Undo at its foot", async () => {
    answerMediaQueries(true);
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            {
              items: [{ ...version(3), label: "Launch copy" }],
              meta: { hasNext: false },
            },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then", excerpt: "Then" } } })
    );
    const { editor, apply, undo } = fakeEditor();
    editor.fields = [
      { name: "title", type: "text", label: "Title" } as FieldConfig,
      { name: "excerpt", type: "text", label: "Excerpt" } as FieldConfig,
    ];
    editor.currentValues = () => ({ title: "Now", excerpt: "Now" });
    const onOpenChange = vi.fn();

    const { published } = renderPublishing(
      { canRestore: true, onOpenChange },
      editor
    );
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
    await waitFor(() => expect(published()).toBeDefined());
    act(() => published()!.request());
    await userEvent.click(
      await screen.findByRole("button", { name: /Restore 2 fields/ })
    );

    expect(apply).toHaveBeenCalledWith(
      { title: "Then", excerpt: "Then" },
      3,
      expect.any(Function),
      "“Launch copy”"
    );
    // The panel is not closed: it is back on the list, beside the document.
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByRole("heading", { name: "History" })).toBeVisible();
    // The notice is at the panel's foot, in a live region, and is no toast.
    const foot = document.querySelector<HTMLElement>("[data-restore-notice]");
    expect(foot).not.toBeNull();
    expect(foot!.closest("[data-history-panel]")).not.toBeNull();
    expect(foot).toHaveAttribute("role", "status");
    expect(foot).toHaveAttribute("aria-live", "polite");
    expect(foot).toHaveTextContent(
      "2 fields restored from “Launch copy”. Not saved yet."
    );
    expect(toastSuccessMock).not.toHaveBeenCalled();

    await userEvent.click(within(foot!).getByRole("button", { name: "Undo" }));

    expect(undo).toHaveBeenCalledTimes(1);
    expect(foot).toHaveTextContent(
      "Restore undone. Your earlier values are back."
    );
    expect(within(foot!).queryByRole("button", { name: "Undo" })).toBeNull();
    // Focus stays in the notice, its Undo gone.
    await waitFor(() =>
      expect(within(foot!).getByRole("button", { name: "Dismiss" })).toHaveFocus()
    );
  });

  it("takes the restore's notice away once its fields are saved", async () => {
    answerMediaQueries(true);
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Then" } } })
    );
    const { editor } = fakeEditor();
    // What is restored, as the editor's restore tells it.
    const listeners = new Set<() => void>();
    let marked = true;
    editor.restore = {
      ...editor.restore,
      markOf: () => (marked ? "a time" : undefined),
      subscribe: listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };

    const { published } = renderPublishing({ canRestore: true }, editor);
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
    await waitFor(() => expect(published()).toBeDefined());
    act(() => published()!.request());
    await userEvent.click(
      await screen.findByRole("button", { name: /Restore 1 field/ })
    );
    const foot = document.querySelector<HTMLElement>("[data-restore-notice]");
    expect(foot).toHaveTextContent(/^1 field restored from .*Not saved yet\.$/);

    // The document is saved.
    act(() => {
      marked = false;
      for (const listener of listeners) listener();
    });

    expect(foot).toHaveTextContent("");
    expect(foot).toHaveAttribute("role", "status");
  });

  it("does not query while closed", () => {
    render(
      <VersionHistorySheet open={false} onOpenChange={vi.fn()} scope={scope} />
    );

    // Mounted but idle: the panel exists in the header regardless of state, so
    // it must not fetch a document's history until asked for.
    expect(useVersionsMock).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false })
    );
  });
});

describe("VersionHistorySheet — renaming", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    eventsMock.mockReturnValue(eventState());
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(detailState());
    restoreMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
    setLabelMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
  });

  it("does not offer renaming to a caller who may not write the document", () => {
    // Renaming writes to history and needs the same permission restoring does.
    // Offering it otherwise opens a dialog whose save the route rejects.
    render(
      <VersionHistorySheet
        open
        onOpenChange={vi.fn()}
        scope={scope}
        canRestore={false}
      />
    );

    expect(
      screen.queryByRole("button", { name: /name version/i })
    ).not.toBeInTheDocument();
  });

  it("offers renaming to a caller who may", () => {
    render(
      <VersionHistorySheet
        open
        onOpenChange={vi.fn()}
        scope={scope}
        canRestore
      />
    );

    expect(
      screen.getAllByRole("button", { name: /name version/i }).length
    ).toBeGreaterThan(0);
  });
});

describe("VersionHistorySheet — what it publishes to the document", () => {
  function renderWithDocument(canRestore = true, onOpenChange = vi.fn()) {
    const setViewing = vi.fn();
    const setRestore = vi.fn();
    render(
      <DocumentHistoryContext.Provider
        value={{ viewing: null, setViewing, restore: null, setRestore }}
      >
        <VersionHistorySheet
          open
          onOpenChange={onOpenChange}
          scope={scope}
          canRestore={canRestore}
        />
      </DocumentHistoryContext.Provider>
    );
    const published = () =>
      setRestore.mock.calls.at(-1)?.[0] as
        | { returnToCurrent: () => void; backToHistory?: () => void }
        | undefined;
    return { setViewing, setRestore, published };
  }

  beforeEach(() => {
    useVersionsMock.mockReturnValue(
      listState({
        data: { pages: [{ items: [version(3)], meta: { hasNext: false } }] },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Old" }, locale: null } })
    );
  });

  it("offers restoring to the document only when the caller may write", async () => {
    const { setRestore } = renderWithDocument(false);
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() =>
      expect(setRestore).toHaveBeenCalledWith(
        expect.objectContaining({ canRestore: false })
      )
    );
  });

  it("returns to the live document THROUGH the panel, clearing its own row", async () => {
    // Beside the document, where the list stays on screen to be read.
    answerMediaQueries(true);
    const { setRestore } = renderWithDocument();
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() => expect(setRestore).toHaveBeenCalled());
    const published = setRestore.mock.calls.at(-1)?.[0] as {
      returnToCurrent: () => void;
    };

    // Back to current cannot clear this panel's selection itself, so it asks. Going
    // back must leave no row marked active for a version off screen.
    expect(screen.getByRole("button", { name: /Version 3/ })).toHaveAttribute(
      "aria-current",
      "true"
    );
    // ONLY the published callback: the panel offers no other way back, so the
    // assertion turns on what `returnToCurrent` does.
    published.returnToCurrent();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /Version 3/ })
      ).not.toHaveAttribute("aria-current", "true")
    );
  });

  it("closes from a control beside its title", async () => {
    const onOpenChange = vi.fn();
    renderSheet({ onOpenChange });

    // The sheet primitive renders no close icon of its own, so the panel has
    // to supply one. Beside the title is where a dismissible surface keeps it.
    const close = within(titleRow()).getByRole("button", { name: /close/i });
    await userEvent.click(close);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps the close control beside the title once a version is selected", async () => {
    // Beside the document, where the panel stays open on a chosen version.
    answerMediaQueries(true);
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(2), version(1)], meta: { hasNext: false } },
          ],
        },
      })
    );
    renderSheet();

    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));

    // Selecting adds the compare actions to the footer. The exit must not be
    // among them: that row wraps at this width, which is what put the only
    // close control off-screen. Exactly one close control, and it is beside
    // the title.
    const closes = screen.getAllByRole("button", { name: /close/i });
    expect(closes).toHaveLength(1);
    expect(within(titleRow()).getByRole("button", { name: /close/i })).toBe(
      closes[0]
    );
  });

  it("beside the document, keeps its heading and the whole list, and needs no way back to it", async () => {
    answerMediaQueries(true);
    const { published } = renderWithDocument();
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() => expect(published()).toBeDefined());
    expect(
      screen.getByRole("heading", { name: "History" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Version 3/ })).toHaveAttribute(
      "aria-current",
      "true"
    );
    expect(published()?.backToHistory).toBeUndefined();
  });

  it("without room beside the document, steps its page aside for a version and leads back to the list", async () => {
    // Too narrow for the panel beside the document: it is a page over it.
    answerMediaQueries(false);
    const { published } = renderWithDocument();
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    // The version is read in the document, so the page over it steps aside.
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    );
    const backToHistory = published()?.backToHistory;
    expect(backToHistory).toBeTypeOf("function");

    // Back to the list: the page returns, no version chosen.
    act(() => backToHistory?.());
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Version 3/ })
    ).not.toHaveAttribute("aria-current", "true");
  });

  it("without room beside the document, reaches the live document by leaving history", async () => {
    answerMediaQueries(false);
    const onOpenChange = vi.fn();
    const { published } = renderWithDocument(true, onOpenChange);
    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));
    await waitFor(() => expect(published()).toBeDefined());

    // Clearing only the version would bring the page back over the document.
    act(() => published()?.returnToCurrent());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("VersionHistorySheet — the comparison where the page steps aside", () => {
  beforeEach(() => {
    restoreMock.mockReturnValue({ mutate: mutateMock, isPending: false });
    setLabelMock.mockReturnValue({ mutate: vi.fn(), isPending: false });
    useVersionsMock.mockReturnValue(
      listState({
        data: {
          pages: [
            { items: [version(3), version(2)], meta: { hasNext: false } },
          ],
        },
      })
    );
    useVersionMock.mockReturnValue(
      detailState({ data: { snapshot: { title: "Old" }, locale: null } })
    );
  });

  /**
   * The editor's own arrangement: the published affordance held in state, and
   * the panel given a scope object rebuilt on every render, as the header
   * builds it. A published action that changed each render would loop here.
   */
  // Stable, as the editor's own setter is.
  const keepOpen = () => {};
  function Editor({
    onPublished,
  }: {
    onPublished: (r: RestoreAffordance | null) => void;
  }) {
    const [restore, setRestore] = useState<RestoreAffordance | null>(null);
    onPublished(restore);
    return (
      <DocumentHistoryContext.Provider
        value={{ viewing: null, setViewing: () => {}, restore, setRestore }}
      >
        <VersionHistorySheet
          open
          onOpenChange={keepOpen}
          scope={{ kind: "collection", slug: "posts", entryId: "e1" }}
        />
      </DocumentHistoryContext.Provider>
    );
  }

  it("hands the version the comparison on a narrow window, and settles", async () => {
    answerMediaQueries(false);
    const seen: { restore: RestoreAffordance | null } = { restore: null };
    render(<Editor onPublished={r => (seen.restore = r)} />);

    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() => expect(seen.restore?.compare).toBeTypeOf("function"));
  });

  it("hands the version the comparison with current on a narrow window", async () => {
    answerMediaQueries(false);
    const seen: { restore: RestoreAffordance | null } = { restore: null };
    render(<Editor onPublished={r => (seen.restore = r)} />);

    await userEvent.click(screen.getByRole("button", { name: /Version 2/ }));
    await waitFor(() =>
      expect(seen.restore?.compareCurrent).toBeTypeOf("function")
    );
    act(() => seen.restore?.compareCurrent?.());

    const address = new URLSearchParams(window.location.search);
    expect([address.get("from"), address.get("to")]).toEqual(["2", "3"]);
  });

  it("keeps the comparison in the panel beside the document", async () => {
    answerMediaQueries(true);
    const seen: { restore: RestoreAffordance | null } = { restore: null };
    render(<Editor onPublished={r => (seen.restore = r)} />);

    await userEvent.click(screen.getByRole("button", { name: /Version 3/ }));

    await waitFor(() => expect(seen.restore).not.toBeNull());
    expect(seen.restore?.compare).toBeUndefined();
    expect(
      screen.getByRole("button", { name: "Open full comparison" })
    ).toBeInTheDocument();
  });
});
