// @vitest-environment jsdom
/**
 * The palette's go-to keys on an editing surface.
 *
 * `g` then `d`, `u`, `r` or `s` goes to the dashboard, users, roles or
 * settings from anywhere in the admin that is not a field. An editing surface
 * (the Page Builder's canvas and panels, any `role="application"` widget) is
 * not a field either, but an author types there: `background` holds `g` then
 * `r`, and typing it navigated to Roles. Such a surface declares itself, and
 * the go-to keys are held to the typing rule inside it, while ⌘K still opens
 * the palette from there and the go-to keys still work everywhere else.
 */
import { EDITING_SHORTCUT_SCOPE, ShortcutProvider } from "@nextlyhq/ui";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./use-palette-results", () => ({
  usePaletteResults: () => ({
    collections: [
      {
        id: "collection:posts",
        label: "Posts",
        value: "Posts posts",
        href: "/admin/collections/posts",
      },
    ],
    singles: [],
    pages: [],
    actions: [],
    lists: { complete: true, failed: false, retry: () => {} },
  }),
}));
// A reader who may open everything, so every go-to key leads somewhere and
// only where the keystroke lands decides whether one runs.
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({
    hasPermission: () => true,
    isSuperAdmin: true,
  }),
}));

const navigateTo = vi.fn();
vi.mock("@admin/lib/navigation", () => ({
  navigateTo: (path: string) => navigateTo(path),
}));
vi.mock("@admin/hooks/queries/useRecentItems", async importOriginal => ({
  ...(await importOriginal<object>()),
  useRecentItems: () => ({ data: [] }),
  useRecordPick: () => () => {},
}));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => () => "",
}));
vi.mock("@admin/hooks/queries/useAdminSearch", async importOriginal => ({
  ...(await importOriginal<object>()),
  useAdminSearch: () => ({ rows: [], searching: false }),
}));

import { ROUTES } from "@admin/constants/routes";

import { AdminCommandPalette } from "./index";
import { setPaletteOpen } from "./palette-store";

afterEach(() => {
  cleanup();
  act(() => setPaletteOpen(false));
  navigateTo.mockClear();
});

/** The admin with its palette, and three places focus can be. */
function AdminPage(): ReactElement {
  return (
    <ShortcutProvider>
      <AdminCommandPalette />
      <button type="button">Ordinary control</button>
      <div tabIndex={0} aria-label="Canvas" {...EDITING_SHORTCUT_SCOPE} />
      <div role="application" aria-label="Colour area">
        <span tabIndex={0}>Thumb</span>
      </div>
    </ShortcutProvider>
  );
}

function press(target: Element, key: string, init: KeyboardEventInit = {}) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...init,
      })
    );
  });
}

/** Each character of `text` pressed on `target`, as typing it does. */
function type(target: Element, text: string): void {
  for (const key of text) press(target, key);
}

describe("the go-to keys", () => {
  it("still go to roles on g r from an ordinary admin control (the control)", () => {
    render(<AdminPage />);
    const control = screen.getByRole("button", { name: "Ordinary control" });
    press(control, "g");
    press(control, "r");
    expect(navigateTo).toHaveBeenCalledWith(ROUTES.SECURITY_ROLES);
  });

  it("go nowhere when a word holding g r is typed on an editing surface", () => {
    render(<AdminPage />);
    type(screen.getByLabelText("Canvas"), "background");
    expect(navigateTo).not.toHaveBeenCalled();
  });

  it("go nowhere when it is typed inside a role=application widget", () => {
    render(<AdminPage />);
    type(screen.getByText("Thumb"), "background");
    expect(navigateTo).not.toHaveBeenCalled();
  });
});

describe("⌘K on an editing surface", () => {
  it("still opens the palette", () => {
    render(<AdminPage />);
    // Ctrl off Apple, which is where the manager finds itself under jsdom.
    press(screen.getByLabelText("Canvas"), "k", { ctrlKey: true });
    expect(screen.queryAllByRole("dialog")).toHaveLength(1);
  });
});
