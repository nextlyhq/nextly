/**
 * A Single's document view offers the Single's history, as a collection
 * entry's does: the view reads it from the host, and the list it opens is the
 * Single's own, read at the Single's address. Whether a restore is offered,
 * and how the restored draft is read back, are the shared view history's
 * rules (`entry-view-history.test.tsx`).
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import {
  registerComponent,
  clearRegistry,
} from "@admin/lib/plugins/component-registry";
import type { VersionScope } from "@admin/services/versionApi";

const { useDocumentLock, listed } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  // What the history list was drawn with, last.
  listed: { current: null as { scope: VersionScope; open: boolean } | null },
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
// Whether the person may read history is the offer's own rule, tested with it.
vi.mock("@admin/components/features/versions/history-offered", () => ({
  useHistoryOffered: () => true,
}));
// The list itself is the form's panel, tested on its own; here it says which
// document's history it was drawn for.
vi.mock("@admin/components/features/versions/LazyVersionHistorySheet", () => ({
  LazyVersionHistorySheet: (props: { scope: VersionScope; open: boolean }) => {
    listed.current = { scope: props.scope, open: props.open };
    return null;
  },
}));

import { useDocumentViewHistory } from "@admin/components/features/versions/document-view-history";

import {
  SingleForm,
  type SingleDocumentData,
  type SingleSchema,
} from "../SingleForm";

const VIEW = "@acme/pb/admin#History";
const schema = {
  slug: "homepage",
  label: "Homepage",
  status: true,
  draftsEnabled: true,
  versions: { enabled: true },
  fields: [{ type: "text", name: "heroTitle", label: "Hero Title" }],
} as unknown as SingleSchema;
const singleDocument = {
  id: "single-1",
  updatedAt: "2026-01-01T00:00:00.000Z",
  heroTitle: "Welcome",
} as unknown as SingleDocumentData;

/** A view that offers History as the page editor's bar does. */
function HistoryView(): ReactElement {
  const history = useDocumentViewHistory();
  if (history === null) return <p>No history</p>;
  return (
    <div>
      <p>{history.offered ? "History offered" : "History not offered"}</p>
      <button type="button" onClick={() => history.setOpen(true)}>
        History
      </button>
      <div ref={history.panel} />
    </div>
  );
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  listed.current = null;
  registerComponent(VIEW, HistoryView);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
});

afterEach(() => {
  cleanup();
  clearRegistry();
});

describe("a Single's document view and its history", () => {
  it("offers the Single's history, and opens the list read at the Single's own address", async () => {
    render(
      <SingleForm
        schema={schema}
        document={singleDocument}
        onSubmit={vi.fn(async () => {})}
        documentView={{ component: VIEW, onExit: vi.fn() }}
      />,
      { wrapper: Providers }
    );

    expect(screen.getByText("History offered")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "History" }));

    await waitFor(() => expect(listed.current?.open).toBe(true));
    // A Single has one document, addressed by its slug, not an entry id.
    expect(listed.current?.scope).toEqual({
      kind: "single",
      slug: "homepage",
      documentId: "single-1",
    });
  });
});
