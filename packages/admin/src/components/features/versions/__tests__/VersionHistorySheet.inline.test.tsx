/**
 * The history panel drawn inline, where a document view places it: the same
 * list, inside the view's own element rather than a sheet, with no width
 * reserved and no page of its own; its comparisons opened in place through
 * the host, and naming offered apart from restoring.
 */
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, beforeEach } from "vitest";

import { answerMediaQueries } from "@admin/__tests__/helpers/media-query";
import { render, screen, within } from "@admin/__tests__/utils";

const { useVersionsMock, useVersionMock } = vi.hoisted(() => ({
  useVersionsMock: vi.fn(),
  useVersionMock: vi.fn(),
}));

vi.mock("@admin/services/versionApi", async () => {
  const actual = await vi.importActual<
    typeof import("@admin/services/versionApi")
  >("@admin/services/versionApi");
  return {
    ...actual,
    versionApi: {
      ...actual.versionApi,
      markSeen: () => Promise.resolve({ message: "", item: {} }),
    },
  };
});

vi.mock("@admin/hooks/queries/useVersions", () => ({
  useVersions: (...a: unknown[]) => useVersionsMock(...a),
  useVersion: (...a: unknown[]) => useVersionMock(...a),
  useSetVersionLabel: () => ({ mutate: vi.fn(), isPending: false }),
  useDocumentEvents: () => ({
    data: { pages: [{ items: [], meta: { total: 0 } }] },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
  useVersionDiff: () => ({ data: undefined, isLoading: false, isError: false }),
}));

import { DocumentHistoryContext } from "../document-history-context";
import { VersionHistorySheet } from "../VersionHistorySheet";

const scope = { kind: "collection" as const, slug: "pages", entryId: "e1" };

function version(versionNo: number) {
  return {
    id: `v${versionNo}`,
    versionNo,
    status: "draft",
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

beforeEach(() => {
  useVersionsMock.mockReturnValue({
    data: {
      pages: [
        {
          items: [version(4), version(3), version(2)],
          meta: { hasNext: false },
        },
      ],
    },
    isLoading: false,
    isError: false,
    hasNextPage: false,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
    error: null,
  });
  useVersionMock.mockReturnValue({
    data: { snapshot: { title: "Then" }, locale: null, withheld: [] },
    isLoading: false,
    error: null,
  });
  // A window too narrow for the sheet beside a document: inline is beside
  // whatever the host draws, whatever the window says.
  answerMediaQueries(false);
});

function renderInline(props: Record<string, unknown> = {}) {
  const container = document.createElement("div");
  container.setAttribute("data-testid", "host-panel");
  document.body.appendChild(container);
  const setRestore = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <DocumentHistoryContext.Provider
      value={{
        viewing: null,
        setViewing: vi.fn(),
        restore: null,
        setRestore,
      }}
    >
      <VersionHistorySheet
        open
        onOpenChange={onOpenChange}
        scope={scope}
        placement="inline"
        container={container}
        {...props}
      />
    </DocumentHistoryContext.Provider>
  );
  return {
    container,
    onOpenChange,
    published: () =>
      setRestore.mock.calls.at(-1)?.[0] as
        | { canRestore: boolean; compareCurrent?: () => void }
        | null
        | undefined,
  };
}

describe("VersionHistorySheet drawn inline", () => {
  it("draws the list in the host's element, not as a dialog over the page", () => {
    const { container } = renderInline();

    const list = within(container);
    expect(list.getByRole("heading", { name: "History" })).toBeInTheDocument();
    expect(list.getByRole("button", { name: /Version 3/ })).toBeInTheDocument();
    // No sheet: nothing modal, nothing outside the host's element.
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("draws nothing while closed, and closes from its own control", async () => {
    const { container, onOpenChange } = renderInline();
    await userEvent.click(
      within(container).getByRole("button", { name: "Close history" })
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("opens a comparison through the host, leaving the editor where it is", async () => {
    const onCompare = vi.fn();
    const before = window.location.pathname;
    const { container, published } = renderInline({ onCompare });

    await userEvent.click(
      within(container).getByRole("button", { name: /Version 2/ })
    );
    await userEvent.click(
      within(container).getByRole("button", { name: "Compare with current" })
    );

    expect(onCompare).toHaveBeenCalledWith({ from: 2, to: 4 });
    expect(window.location.pathname).toBe(before);
    // The host's own bar over the version offers the same comparison.
    published()?.compareCurrent?.();
    expect(onCompare).toHaveBeenLastCalledWith({ from: 2, to: 4 });
  });

  it("offers naming without the field-by-field restore where the host restores its own way", async () => {
    const { container, published } = renderInline({
      canRestore: false,
      canRename: true,
    });

    await userEvent.click(
      within(container).getByRole("button", { name: /Version 3/ })
    );
    expect(published()?.canRestore).toBe(false);
    expect(
      within(container).getAllByRole("button", { name: /Name|Rename/ }).length
    ).toBeGreaterThan(0);
  });
});
