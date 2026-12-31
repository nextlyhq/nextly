// @vitest-environment jsdom
/**
 * The builder's ⋯ menu. On a page: the entry form's own ⋯ rows, read from
 * the document's actions and run through them, Delete asking first, and the
 * way to the form only where the view is handed no history. On any
 * other document: "Open in the content editor", and the editor's own pin
 * action, run through the document's actions so its words, toast and Undo
 * are the entry page's.
 *
 * @module admin/editor/top-bar/editor-more-menu.test
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Action = { id: string; label: string; disabledReason?: string };

let actions: { actions: Action[]; run: (id: string) => unknown } | null = null;
let menu: { document: Action[]; danger: Action[] } | null = null;
/** The history the view is handed: null where it is handed none. */
let history: { offered: boolean } | null = null;
const run = vi.fn(() => Promise.resolve({ ok: true }));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  // The id core gives the pin action, as the SDK publishes it.
  PIN_TO_DASHBOARD_ACTION: "pin-to-dashboard",
  useDocumentActions: () => actions,
  useDocumentMenuActions: () => menu,
  useDocumentViewHistory: () => history,
}));

const { EditorMoreMenu } = await import("./editor-more-menu");

// What Radix's menu reaches for and jsdom lacks.
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.scrollIntoView ??= () => {};

/** The document's actions, as the editor lists them, with Save among them. */
function offering(...extra: Action[]): void {
  actions = {
    actions: [{ id: "save", label: "Save" }, ...extra],
    run,
  };
}

const PIN: Action = { id: "pin-to-dashboard", label: "Pin to dashboard" };

async function openMenu(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: "More actions" }));
}

const rows = (): string[] =>
  screen.getAllByRole("menuitem").map(row => row.textContent ?? "");

beforeEach(() => {
  actions = null;
  menu = null;
  history = null;
  run.mockClear();
});
afterEach(cleanup);

describe("the builder's ⋯ menu", () => {
  it("offers Open in the content editor and the pin, in that order, and Open in the content editor leaves for the form", async () => {
    offering(PIN);
    const openAsForm = vi.fn();
    render(<EditorMoreMenu onOpenAsForm={openAsForm} />);
    await openMenu();

    // Save is the bar's own; the menu holds only what the bar doesn't.
    expect(rows()).toEqual(["Open in the content editor", "Pin to dashboard"]);
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Open in the content editor" })
    );
    expect(openAsForm).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("runs the editor's own pin action, in the words the editor gives it", async () => {
    // Unpinning is the same action in its other words: the menu shows what
    // the editor says, rather than deciding the verb itself.
    offering({ ...PIN, label: "Unpin from dashboard" });
    render(<EditorMoreMenu onOpenAsForm={vi.fn()} />);
    await openMenu();

    await userEvent.click(
      screen.getByRole("menuitem", { name: "Unpin from dashboard" })
    );
    expect(run).toHaveBeenCalledWith("pin-to-dashboard");
  });

  it("shows why the pin can't run now, and doesn't run it", async () => {
    offering({ ...PIN, disabledReason: "Saving your pin…" });
    render(<EditorMoreMenu onOpenAsForm={vi.fn()} />);
    await openMenu();

    const row = screen.getByRole("menuitem", { name: /^Pin to dashboard/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    // Said in the row, as a disabled row can't be hovered for a tooltip.
    expect(row.textContent).toContain("Saving your pin…");
    expect(row.getAttribute("title")).toBe("Saving your pin…");
    await userEvent.click(row);
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves the pin out where the document offers none, and keeps Open in the content editor", async () => {
    offering();
    render(<EditorMoreMenu onOpenAsForm={vi.fn()} />);
    await openMenu();

    expect(rows()).toEqual(["Open in the content editor"]);
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("leaves Open in the content editor out where the editor offers no way out, and keeps the pin", async () => {
    offering(PIN);
    render(<EditorMoreMenu onOpenAsForm={undefined} />);
    await openMenu();

    expect(rows()).toEqual(["Pin to dashboard"]);
  });

  it("draws nothing where neither is offered", () => {
    offering();
    render(<EditorMoreMenu onOpenAsForm={undefined} />);
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });
});

/** The entry form's own ⋯ rows for a live page with a draft over it. */
function pageMenu(over: Partial<Record<string, Partial<Action>>> = {}): void {
  const row = (id: string, label: string): Action => ({
    id,
    label,
    ...over[id],
  });
  menu = {
    document: [
      row("duplicate", "Duplicate"),
      row("copy-id", "Copy ID"),
      row("view-api", "View API response"),
      row("pin-to-dashboard", "Pin to dashboard"),
    ],
    danger: [
      row("discard-changes", "Discard changes"),
      row("discard-draft", "Discard draft"),
      row("delete", "Delete"),
    ],
  };
  actions = { actions: [...menu.document, ...menu.danger], run };
}

const PAGE = { title: "Pricing" };

describe("a page's ⋯ menu", () => {
  it.each([
    ["with a history", true],
    ["whose history is turned off", false],
  ])(
    "lists the entry form's own rows and no way to the form on a page %s",
    async (_page, offered) => {
      pageMenu();
      history = { offered };
      render(<EditorMoreMenu onOpenAsForm={vi.fn()} page={PAGE} />);
      await openMenu();

      expect(rows()).toEqual([
        "Duplicate",
        "Copy ID",
        "View API response",
        "Pin to dashboard",
        "Discard changes",
        "Discard draft",
        "Delete page…",
      ]);
      // Between the two groups only: none above the first row.
      expect(screen.getAllByRole("separator")).toHaveLength(1);
    }
  );

  it("draws nothing on a page with a history and no rows", () => {
    history = { offered: true };
    render(<EditorMoreMenu onOpenAsForm={vi.fn()} page={PAGE} />);
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });

  it("lists the way to the form first where the view is handed no history, then the form's own rows", async () => {
    pageMenu();
    render(<EditorMoreMenu onOpenAsForm={vi.fn()} page={PAGE} />);
    await openMenu();

    expect(rows()).toEqual([
      "Open in the content editor",
      "Duplicate",
      "Copy ID",
      "View API response",
      "Pin to dashboard",
      "Discard changes",
      "Discard draft",
      "Delete page…",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
  });

  it("opens the form from its row, and leaves it out where the editor offers no way out", async () => {
    pageMenu();
    const openAsForm = vi.fn();
    const { unmount } = render(
      <EditorMoreMenu onOpenAsForm={openAsForm} page={PAGE} />
    );
    await openMenu();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Open in the content editor" })
    );
    expect(openAsForm).toHaveBeenCalledTimes(1);
    unmount();

    render(<EditorMoreMenu onOpenAsForm={undefined} page={PAGE} />);
    await openMenu();
    expect(rows()).not.toContain("Open in the content editor");
    expect(rows()[0]).toBe("Duplicate");
  });

  it.each([
    ["Duplicate", "duplicate"],
    ["Copy ID", "copy-id"],
    ["View API response", "view-api"],
    ["Pin to dashboard", "pin-to-dashboard"],
    ["Discard changes", "discard-changes"],
    ["Discard draft", "discard-draft"],
  ])("runs %s through the document's actions", async (name, id) => {
    pageMenu();
    render(<EditorMoreMenu onOpenAsForm={undefined} page={PAGE} />);
    await openMenu();
    await userEvent.click(screen.getByRole("menuitem", { name }));
    expect(run).toHaveBeenCalledWith(id);
  });

  it("asks before Delete page…, naming the page, and deletes only once confirmed", async () => {
    pageMenu();
    render(<EditorMoreMenu onOpenAsForm={undefined} page={PAGE} />);
    await openMenu();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Delete page…" })
    );
    const ask = screen.getByRole("alertdialog", { name: "Delete “Pricing”?" });
    expect(run).not.toHaveBeenCalled();

    await userEvent.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(run).not.toHaveBeenCalled();

    await openMenu();
    await userEvent.click(
      screen.getByRole("menuitem", { name: "Delete page…" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete page" }));
    expect(run).toHaveBeenCalledWith("delete");
  });

  it("holds a row the form holds, saying why, and runs nothing", async () => {
    pageMenu({ delete: { disabledReason: "You can't delete pages." } });
    render(<EditorMoreMenu onOpenAsForm={undefined} page={PAGE} />);
    await openMenu();
    const row = screen.getByRole("menuitem", { name: /^Delete page…/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("You can't delete pages.");
    await userEvent.click(row);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves out what the form doesn't offer, Discard draft on a page with no draft over a live version among them", async () => {
    pageMenu();
    menu = {
      document: menu?.document ?? [],
      danger: (menu?.danger ?? []).filter(row => row.id !== "discard-draft"),
    };
    render(<EditorMoreMenu onOpenAsForm={undefined} page={PAGE} />);
    await openMenu();
    expect(rows()).not.toContain("Discard draft");
  });
});
