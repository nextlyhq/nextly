/**
 * A document view showing the document's own form body as its second view.
 *
 * The view keeps its surface and its state; the form's body (its tabs and its
 * fields, the view's own field left out) is drawn where the view places it,
 * and the address says which of the two shows, so Back, a reload and a shared
 * link open the same one. Moving between them saves nothing and asks
 * nothing, and a refused field's "Show me" opens the body at the field.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  act,
  cleanup,
  createTestQueryClient,
  screen,
  waitFor,
  within,
} from "@admin/__tests__/utils";
import {
  clearRegistry,
  registerComponent,
} from "@admin/lib/plugins/component-registry";
import {
  clearDocumentViews,
  registerDocumentViews,
} from "@admin/lib/plugins/document-view-registry";

const { useDocumentLock, update } = vi.hoisted(() => ({
  useDocumentLock: vi.fn(),
  update: vi.fn(),
}));

vi.mock("@admin/hooks/queries/useDocumentLock", () => ({ useDocumentLock }));
// A save is observed where it leaves the editor: the update mutation.
vi.mock("@admin/hooks/queries/useUpdateEntry", () => ({
  useUpdateEntry: () => ({ mutateAsync: update, isPending: false }),
}));
vi.mock("@admin/hooks/useAutosaveRecovery", () => ({
  useAutosaveRecovery: () => ({
    offer: null,
    isResolved: true,
    dismiss: () => {},
    discard: () => {},
    restore: () => {},
    restoreChecked: () => Promise.resolve("changed"),
    take: () => {},
  }),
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

import {
  DocumentDetailsBody,
  useDocumentDetails,
  type DocumentDetails,
} from "../DocumentViewBody";
import { EntryForm } from "../EntryForm";
import { useFieldReveal } from "../field-reveal";

const VIEW = "@acme/pb/admin#Builder";
const collection = {
  name: "pages",
  label: "Pages",
  fields: [
    { name: "title", type: "text", label: "Title" },
    { name: "summary", type: "text", label: "Summary" },
    { name: "layout", type: "blocks", label: "Layout" },
  ],
} as never;
const entry = { id: "e1", title: "Hello", summary: "Short" } as never;

/** Whether the view offers its second view to the author. */
const offering = { current: true };

/** What the view was last told of its second view. */
const told: { details: DocumentDetails | null } = { details: null };
const mounted = vi.fn();

/**
 * A view as the page builder draws one: its own surface, and the form's body
 * in its place while the address shows it, kept drawn (hidden) otherwise.
 */
function TwoViews(): ReactElement {
  const details = useDocumentDetails({ offer: offering.current });
  told.details = details;
  const reveal = useFieldReveal();
  useEffect(() => {
    mounted();
  }, []);
  const shown = details?.shown === true;
  return (
    <div>
      <button type="button" onClick={() => details?.show(!shown)}>
        Switch
      </button>
      <button type="button" onClick={() => reveal?.("summary")?.()}>
        Show summary
      </button>
      <div data-testid="surface" hidden={shown}>
        surface
      </div>
      <div data-testid="details" hidden={!shown}>
        <DocumentDetailsBody />
      </div>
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

function renderEditor(address = "/admin/collections/pages/e1/builder"): void {
  window.history.pushState(null, "", address);
  render(
    <EntryForm
      collection={collection}
      entry={entry}
      mode="edit"
      documentView={{
        component: VIEW,
        onExit: () => {},
        fieldType: "blocks",
      }}
    />,
    { wrapper: Providers }
  );
}

/** The admin's router says the address moved, as its patched history does. */
function routerHears(): void {
  act(() => {
    window.dispatchEvent(new Event("locationchange"));
  });
}

const details = () => screen.getByTestId("details");

/** The second view the address names, if any. */
const viewInAddress = () =>
  new URLSearchParams(window.location.search).get("view");

beforeEach(() => {
  vi.clearAllMocks();
  told.details = null;
  offering.current = true;
  registerComponent(VIEW, TwoViews);
  // The view is an address the admin registered, as the leave guard reads it.
  registerDocumentViews([
    { fieldType: "blocks", path: "builder", component: VIEW },
  ]);
  useDocumentLock.mockReturnValue({
    state: { status: "held-by-me" },
    takeOver: vi.fn(),
    requestAccess: vi.fn(),
  });
  update.mockResolvedValue({ item: { id: "e1", title: "Saved" } });
});

afterEach(() => {
  cleanup();
  clearRegistry();
  clearDocumentViews();
});

describe("a document view's second view, the form's own body", () => {
  it("shows the view's own surface on its plain address", () => {
    renderEditor();

    expect(told.details?.shown).toBe(false);
    expect(screen.getByTestId("surface")).toBeVisible();
  });

  it("opens on the form's body where the address names it, as a reload or a shared link does", () => {
    renderEditor("/admin/collections/pages/e1/builder?view=details");

    expect(told.details?.shown).toBe(true);
    expect(within(details()).getByLabelText("Summary")).toHaveValue("Short");
  });

  it("draws the form's fields inside its own Save form, and leaves the view's field out", () => {
    renderEditor("/admin/collections/pages/e1/builder?view=details");

    const form = details().querySelector("form#entry-form");
    expect(form).not.toBeNull();
    expect(
      within(form as HTMLElement).getByLabelText("Summary")
    ).toBeInTheDocument();
    // The view draws its own field; the body has no second copy of it.
    expect(within(details()).queryByText("Layout")).toBeNull();
  });

  it("moves between the two as a new history entry, which Back undoes", async () => {
    renderEditor();
    const entries = window.history.length;

    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    routerHears();

    expect(viewInAddress()).toBe("details");
    expect(window.history.length).toBe(entries + 1);
    expect(told.details?.shown).toBe(true);

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(viewInAddress()).toBeNull());
    routerHears();
    expect(told.details?.shown).toBe(false);
  });

  it("keeps what was typed in the body, and the view itself, across a switch, saving nothing", async () => {
    const user = userEvent.setup();
    renderEditor("/admin/collections/pages/e1/builder?view=details");
    const viewMounts = mounted.mock.calls.length;

    const summary = within(details()).getByLabelText("Summary");
    await user.clear(summary);
    await user.type(summary, "Longer text");
    await user.click(screen.getByRole("button", { name: "Switch" }));
    routerHears();
    await user.click(screen.getByRole("button", { name: "Switch" }));
    routerHears();

    expect(within(details()).getByLabelText("Summary")).toHaveValue(
      "Longer text"
    );
    // The same field element: the body was kept, not drawn afresh.
    expect(within(details()).getByLabelText("Summary")).toBe(summary);
    // The view was never drawn afresh, so its own state is kept as well.
    expect(mounted.mock.calls.length).toBe(viewMounts);
    expect(update).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("shows a refused field in the body, where the view cannot show it", async () => {
    renderEditor();

    await userEvent.click(screen.getByRole("button", { name: "Show summary" }));
    routerHears();

    expect(viewInAddress()).toBe("details");
    expect(told.details?.shown).toBe(true);
    // The field itself, in the body, once it is drawn.
    await waitFor(() =>
      expect(within(details()).getByLabelText("Summary")).toHaveFocus()
    );
  });

  it("leaves Show me to a view that never offers its second view", async () => {
    offering.current = false;
    renderEditor();

    await userEvent.click(screen.getByRole("button", { name: "Show summary" }));
    routerHears();

    // The control: the same view, offering, is shown the body above.
    expect(viewInAddress()).toBeNull();
    expect(told.details?.shown).toBe(false);
  });
});
