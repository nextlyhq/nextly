// @vitest-environment jsdom
/**
 * A destructive menu item keeps its red while it is highlighted. The shared
 * item highlight sets `data-[highlighted]:text-foreground`, which outranks a
 * caller's `focus:text-destructive`, so a Delete item hovered or reached by
 * keyboard turned black at the moment it was chosen. `variant="destructive"`
 * replaces the highlight's colours rather than adding beside them.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu";

afterEach(cleanup);

/** The class tokens an element carries. */
function classesOf(element: HTMLElement): string[] {
  return element.className.split(/\s+/).filter(Boolean);
}

/** What a highlighted item's text and surface resolve to, by its classes. */
function highlight(element: HTMLElement): { text: string[]; bg: string[] } {
  const all = classesOf(element);
  return {
    text: all.filter(c => c.startsWith("data-[highlighted]:text-")),
    bg: all.filter(c => c.startsWith("data-[highlighted]:bg-")),
  };
}

describe("a destructive menu item", () => {
  it("stays red on the danger surface when highlighted, in a dropdown menu", () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Rename</DropdownMenuItem>
          <DropdownMenuItem variant="destructive">Delete…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    const del = screen.getByRole("menuitem", { name: "Delete…" });
    expect(classesOf(del)).toContain("text-destructive");
    expect(highlight(del)).toEqual({
      text: ["data-[highlighted]:text-destructive"],
      bg: ["data-[highlighted]:bg-danger-surface"],
    });
    expect(del.getAttribute("data-variant")).toBe("destructive");
    // An ordinary item keeps the shared highlight.
    const rename = screen.getByRole("menuitem", { name: "Rename" });
    expect(highlight(rename)).toEqual({
      text: ["data-[highlighted]:text-foreground"],
      bg: ["data-[highlighted]:bg-muted"],
    });
  });

  it("stays red on the danger surface when highlighted, in a context menu", () => {
    render(
      <ContextMenu>
        <ContextMenuTrigger>Row</ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem variant="destructive">Delete</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    );
    fireEvent.contextMenu(screen.getByText("Row"));
    const del = screen.getByRole("menuitem", { name: "Delete" });
    expect(highlight(del)).toEqual({
      text: ["data-[highlighted]:text-destructive"],
      bg: ["data-[highlighted]:bg-danger-surface"],
    });
  });
});
