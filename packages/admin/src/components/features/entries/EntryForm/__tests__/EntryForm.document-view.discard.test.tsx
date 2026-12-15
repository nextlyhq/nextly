/**
 * Discarding a working draft from inside a document view draws the view
 * afresh over the live values, as a restore does: a view that keeps its own
 * copy of the document read once at mount (the page editor does) would
 * otherwise go on showing, and later saving back, the draft just thrown away.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
} from "@admin/__tests__/utils";
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";

const { useDocumentLock, discard, mounted } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  discard: vi.fn(),
  mounted: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
vi.mock("@admin/hooks/queries/useDiscardWorkingDraft", () => ({
  useDiscardWorkingDraft: () => ({ mutateAsync: discard, isPending: false }),
}));
vi.mock("@admin/hooks/useDocumentAutosave", async importOriginal => ({
  ...(await importOriginal<
    typeof import("@admin/hooks/useDocumentAutosave")
  >()),
  useDocumentAutosave: () => ({ status: "idle", lastSavedAt: null }),
}));
vi.mock("@admin/hooks/useLocalization", () => ({
  useLocalization: () => ({
    enabled: false,
    locales: [],
    defaultLocale: "en",
    fallback: true,
    getLocale: () => undefined,
  }),
}));

import { EntryForm } from "../EntryForm";
import { useDocumentActions } from "../useDocumentActionHooks";

const VIEW = "@acme/pb/admin#Builder";

/** A view that counts its mounts and offers the document's Discard draft. */
function BuilderView(): ReactElement {
  useEffect(() => {
    mounted();
  }, []);
  const actions = useDocumentActions();
  return (
    <button type="button" onClick={() => void actions?.run("discard-draft")}>
      Discard draft
    </button>
  );
}

function Providers({ children }: { children: ReactNode }): ReactElement {
  return (
    <QueryClientProvider client={createTestQueryClient()}>
      <ShortcutProvider isApple={false}>{children}</ShortcutProvider>
    </QueryClientProvider>
  );
}

/** A live page whose changes are saved as a draft over it. */
const collection = {
  name: "pages",
  label: "Pages",
  status: true,
  draftsEnabled: true,
  fields: [{ name: "title", type: "text", label: "Title" }],
} as never;
const entry = {
  id: "e1",
  title: "Draft title",
  status: "published",
  _isWorkingDraft: true,
} as never;

beforeEach(() => {
  vi.clearAllMocks();
  registerComponent(VIEW, BuilderView);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  discard.mockResolvedValue({
    item: { id: "e1", title: "Live title", status: "published" },
  });
});

afterEach(() => {
  cleanup();
  clearRegistry();
});

describe("a document view and a discarded working draft", () => {
  it("draws the view afresh once the draft is discarded, and not before", async () => {
    render(
      <EntryForm
        collection={collection}
        entry={entry}
        mode="edit"
        documentView={{ component: VIEW, onExit: vi.fn() }}
      />,
      { wrapper: Providers }
    );
    await waitFor(() => expect(mounted).toHaveBeenCalledTimes(1));

    await userEvent.click(
      screen.getByRole("button", { name: "Discard draft" })
    );
    const ask = await screen.findByRole("alertdialog");
    // Asked first: nothing is discarded, nor the view drawn again, yet.
    expect(discard).not.toHaveBeenCalled();
    expect(mounted).toHaveBeenCalledTimes(1);

    await userEvent.click(
      Array.from(ask.querySelectorAll("button")).find(
        button => button.textContent === "Discard draft"
      ) as HTMLElement
    );
    await waitFor(() => expect(discard).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(mounted).toHaveBeenCalledTimes(2));
  });
});
