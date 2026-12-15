// @vitest-environment jsdom
/**
 * History in the page editor's top bar: drawn only where the page's history
 * is offered, pressed while the list is open, and opening it shows a hidden
 * right panel first, since the list opens there.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  history: null as Record<string, unknown> | null,
  details: null as { shown: boolean } | null,
  showInspector: vi.fn(),
}));

vi.mock("@nextlyhq/plugin-sdk/admin", () => ({
  useDocumentViewHistory: () => state.history,
  useDocumentDetails: () => state.details,
  DocumentHistoryPanel: () => null,
}));
vi.mock("@nextlyhq/builder/shell", () => ({
  useShowInspector: () => state.showInspector,
}));

const { HistoryToggle } = await import("./history-toggle");

afterEach(() => {
  cleanup();
  state.history = null;
  state.details = null;
  state.showInspector.mockReset();
});

describe("History in the page editor's bar", () => {
  it("is not drawn where the page's history is not offered", () => {
    state.history = { offered: false, open: false, setOpen: vi.fn() };
    render(<HistoryToggle />);
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
  });

  it("opens the list, showing a hidden right panel first", () => {
    const setOpen = vi.fn();
    state.history = { offered: true, open: false, setOpen };
    render(<HistoryToggle />);

    const button = screen.getByRole("button", { name: "History" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(state.showInspector).toHaveBeenCalled();
    expect(setOpen).toHaveBeenCalledWith(true);
  });

  it("is pressed while the list is open, and closes it", () => {
    const setOpen = vi.fn();
    state.history = { offered: true, open: true, setOpen };
    render(<HistoryToggle />);

    const button = screen.getByRole("button", { name: "History" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(setOpen).toHaveBeenCalledWith(false);
    expect(state.showInspector).not.toHaveBeenCalled();
  });

  it("leaves the right panel as the author set it when opened from Details", () => {
    const setOpen = vi.fn();
    state.history = { offered: true, open: false, setOpen };
    state.details = { shown: true };
    render(<HistoryToggle />);

    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(setOpen).toHaveBeenCalledWith(true);
    expect(state.showInspector).not.toHaveBeenCalled();
  });
});
