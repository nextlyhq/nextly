// @vitest-environment jsdom
/**
 * A fitting tab list keeps every tab on one row at a compact spacing, with no
 * sideways scroller, and where the row is still wider than its container it
 * shows one menu button naming the open tab instead, listing every tab.
 *
 * jsdom computes no layout, so the overflow is stated through the two widths
 * the list compares: its content's (`scrollWidth`) and its row's
 * (`clientWidth`). The geometry itself is checked in a browser.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

function Fitting() {
  const [value, setValue] = useState("one");
  return (
    <Tabs value={value} onValueChange={setValue}>
      <TabsList fit={{ value, onValueChange: setValue, label: "Sections" }}>
        <TabsTrigger value="one">One</TabsTrigger>
        <TabsTrigger value="two">Two</TabsTrigger>
        <TabsTrigger value="three" disabled>
          Three
        </TabsTrigger>
      </TabsList>
      <TabsContent value="one">First panel</TabsContent>
      <TabsContent value="two">Second panel</TabsContent>
    </Tabs>
  );
}

/** The list's content as `content` px wide, in a row `row` px wide. */
function widths(content: number, row: number): () => void {
  const saved = ["scrollWidth", "clientWidth"].map(
    key =>
      [
        key,
        Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
      ] as const
  );
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === "tabs-list" ? content : 0;
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.slot === "tabs-list-fit" ? row : 0;
    },
  });
  return () => {
    for (const [key, descriptor] of saved)
      if (descriptor)
        Object.defineProperty(HTMLElement.prototype, key, descriptor);
  };
}

let restore: (() => void) | undefined;
afterEach(() => {
  // This package runs vitest without globals, so testing-library registers
  // no teardown of its own.
  cleanup();
  restore?.();
  restore = undefined;
});

describe("fitting TabsList", () => {
  it("draws every tab on one row with no scroller where the row fits", () => {
    restore = widths(300, 400);
    render(<Fitting />);
    const list = screen.getByRole("tablist");
    expect(list.parentElement?.dataset.slot).toBe("tabs-list-fit");
    expect(list.closest("[data-slot='tabs-list-scroller']")).toBeNull();
    // The compact spacing: a fixed gap, and the triggers' padding narrowed.
    expect(list.className).toContain("gap-4");
    expect(list.className).toContain("[&>[data-slot=tabs-trigger]]:px-0.5");
    expect(list.className).not.toMatch(/(^|\s)invisible(\s|$)/);
    expect(screen.queryByRole("button", { name: /Sections/ })).toBeNull();
  });

  it("shows a menu button naming the open tab where the row overflows", () => {
    restore = widths(500, 300);
    render(<Fitting />);
    const list = screen.getByRole("tablist", { hidden: true });
    expect(list.className).toMatch(/(^|\s)invisible(\s|$)/);

    // Opened from the keyboard: Radix opens its menu on Enter.
    fireEvent.keyDown(screen.getByRole("button", { name: "Sections: One" }), {
      key: "Enter",
    });
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map(item => item.textContent)).toEqual([
      "One",
      "Two",
      "Three",
    ]);
    // A disabled tab is offered disabled, as its trigger is.
    expect(items[2]?.hasAttribute("data-disabled")).toBe(true);

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Two" }));
    expect(screen.getByText("Second panel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sections: Two" })).toBeTruthy();
  });

  it("reads as fitting where it cannot be measured", () => {
    // No layout at all: both widths 0.
    render(<Fitting />);
    expect(screen.getByRole("tablist")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Sections/ })).toBeNull();
  });
});
