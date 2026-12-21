// @vitest-environment jsdom
/**
 * The Content panel's box, "Search or jump to…": the command palette's way
 * in, never a filter of the panel. Typing opens the palette holding what was
 * typed; a click, Enter or Space opens it; focus alone does not. Its shortcut
 * reads ⌘K on an Apple machine and Ctrl K elsewhere.
 */
import { ShortcutProvider } from "@nextlyhq/ui";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@admin/components/shared/command-palette/use-palette-results", () => ({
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
// The entries found by title, which the palette asks the server for once text
// is typed, and where one opens (read from the collections list); this box's
// cases are about the text reaching the palette, not those reads.
vi.mock("@admin/hooks/queries/useAdminSearch", () => ({
  useAdminSearch: () => ({ rows: [], searching: false }),
}));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => () => "/admin",
}));
vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: () => ({ hasPermission: () => false }),
}));
vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

// The person's recently visited items are read through the page's query
// client, which this test does not mount: none are listed here.
vi.mock("@admin/hooks/queries/useRecentItems", async importOriginal => ({
  ...(await importOriginal<object>()),
  useRecentItems: () => ({ data: [] }),
  useRecordPick: () => () => {},
}));
vi.mock("@admin/lib/navigation/useDocumentAddress", () => ({
  useDocumentAddress: () => () => "",
}));

import { AdminCommandPalette } from "@admin/components/shared/command-palette";
import {
  isPaletteOpen,
  setPaletteOpen,
} from "@admin/components/shared/command-palette/palette-store";

import { PaletteSearchBox, paletteShortcut } from "../SidebarSearch";

afterEach(() => {
  cleanup();
  act(() => setPaletteOpen(false));
  vi.restoreAllMocks();
});

function renderBoxWithPalette() {
  render(
    <ShortcutProvider>
      <PaletteSearchBox />
      <AdminCommandPalette />
    </ShortcutProvider>
  );
  return screen.getByRole("button", { name: /^Search or jump to…/ });
}

/** The palette's own search box, once it is open. */
const paletteInput = () =>
  screen.getByPlaceholderText<HTMLInputElement>("Search or jump to…");

describe("the Content panel's box", () => {
  it("opens the palette holding what was typed into it", async () => {
    const user = userEvent.setup();
    const box = renderBoxWithPalette();
    box.focus();
    await user.keyboard("pos");
    expect(isPaletteOpen()).toBe(true);
    expect(paletteInput().value).toBe("pos");
  });

  it("opens the palette empty on a click, Enter or Space", async () => {
    const user = userEvent.setup();
    const box = renderBoxWithPalette();
    await user.click(box);
    expect(isPaletteOpen()).toBe(true);
    expect(paletteInput().value).toBe("");
    act(() => setPaletteOpen(false));

    // Pressed as a keyboard does, so the button's own activation opens it.
    for (const key of ["{Enter}", " "]) {
      box.focus();
      await user.keyboard(key);
      expect(isPaletteOpen()).toBe(true);
      expect(paletteInput().value).toBe("");
      act(() => setPaletteOpen(false));
    }
  });

  it("keeps a letter typed with AltGr or Option, in another alphabet, or outside the basic plane", () => {
    const box = renderBoxWithPalette();
    const typed = [
      // AltGr arrives as Ctrl and Alt together.
      { key: "ą", ctrlKey: true, altKey: true },
      { key: "п" },
      // Two UTF-16 units, one character.
      { key: "😀" },
    ];
    for (const key of typed) {
      fireEvent.keyDown(box, key);
      expect([key.key, isPaletteOpen()]).toEqual([key.key, true]);
      expect(paletteInput().value).toBe(key.key);
      act(() => setPaletteOpen(false));
    }
  });

  it("takes Alt and a letter for a menu key off Apple, and Option and a letter on a Mac for text", () => {
    // Off Apple, Alt alone opens the browser's menus and access keys.
    // Fails against taking every Alt for AltGr or Option.
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const windows = renderBoxWithPalette();
    fireEvent.keyDown(windows, { key: "f", altKey: true });
    expect(isPaletteOpen()).toBe(false);
    cleanup();
    // On a Mac, Option types letters ("é").
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    const mac = renderBoxWithPalette();
    fireEvent.keyDown(mac, { key: "é", altKey: true });
    expect(isPaletteOpen()).toBe(true);
    expect(paletteInput().value).toBe("é");
  });

  it("keeps what reaches the box while the palette is still opening", () => {
    const box = renderBoxWithPalette();
    // A fast typist: the next key arrives at the box before focus has moved.
    fireEvent.keyDown(box, { key: "p" });
    fireEvent.keyDown(box, { key: "o" });
    expect(paletteInput().value).toBe("po");
  });

  it("opens the palette empty for an input method's composition, which carries on there", () => {
    const box = renderBoxWithPalette();
    fireEvent.keyDown(box, { key: "Process" });
    expect(isPaletteOpen()).toBe(true);
    expect(paletteInput().value).toBe("");
  });

  it("opens nothing on focus alone, nor on a shortcut held with a modifier", () => {
    const box = renderBoxWithPalette();
    fireEvent.focus(box);
    box.focus();
    expect(isPaletteOpen()).toBe(false);
    fireEvent.keyDown(box, { key: "c", ctrlKey: true });
    fireEvent.keyDown(box, { key: "c", metaKey: true });
    fireEvent.keyDown(box, { key: "Tab" });
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(isPaletteOpen()).toBe(false);
  });

  it("is a button, not a text field, so the panel has nothing to filter", () => {
    renderBoxWithPalette();
    expect(screen.queryByRole("textbox", { name: /search/i })).toBeNull();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("the shortcut the box shows", () => {
  it("reads ⌘K on an Apple machine and Ctrl K elsewhere", () => {
    expect(paletteShortcut(true)).toBe("⌘K");
    expect(paletteShortcut(false)).toBe("Ctrl K");
  });

  it("is drawn for the platform the page runs on", () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const { unmount } = render(<PaletteSearchBox />);
    expect(screen.getByRole("button").textContent).toContain("Ctrl K");
    unmount();
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<PaletteSearchBox />);
    expect(screen.getByRole("button").textContent).toContain("⌘K");
  });
});
