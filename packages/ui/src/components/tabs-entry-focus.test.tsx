// @vitest-environment jsdom
/**
 * Where the keyboard lands on entering a tab list: on the selected tab, in
 * one Tab press, as the WAI-ARIA tabs pattern has it. The list itself is never
 * a stop of its own.
 *
 * Radix makes the list focusable (`tabIndex=0`) and, when the keyboard
 * focuses it, passes focus on to the selected tab, unless the focus came
 * from a mouse press on the list. It tells the two apart by a flag set on
 * mousedown and cleared on the next focus. Its tab triggers focus themselves
 * inside their own mousedown, so that focus clears the flag before the press
 * reaches the list and sets it again, and nothing clears it after. The next
 * keyboard entry was then read as a mouse press and stopped on the list
 * (https://github.com/radix-ui/primitives/issues/4224).
 *
 * jsdom moves no focus for a Tab key, so the list is focused as Tab would
 * focus it (it is the first stop in the list's order). A click is its
 * mousedown, mouseup and click; the trigger focuses itself in its mousedown,
 * as it does in a browser.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

afterEach(cleanup);

function renderTabs(list: { fit?: boolean } = {}) {
  render(
    <>
      <button type="button">Before</button>
      <Tabs defaultValue="one">
        <TabsList
          aria-label="Panels"
          {...(list.fit === true
            ? {
                fit: { label: "Panels", value: "one", onValueChange: () => {} },
              }
            : {})}
        >
          <TabsTrigger value="one">One</TabsTrigger>
          <TabsTrigger value="two">Two</TabsTrigger>
          <TabsTrigger value="three">Three</TabsTrigger>
        </TabsList>
        <TabsContent value="one">first</TabsContent>
        <TabsContent value="two">second</TabsContent>
        <TabsContent value="three">third</TabsContent>
      </Tabs>
    </>
  );
  return screen.getByRole("tablist", { name: "Panels" });
}

/** A primary-button press on `element`, as the browser sends it. */
function press(element: HTMLElement): void {
  fireEvent.mouseDown(element, { button: 0 });
  fireEvent.mouseUp(element, { button: 0 });
  fireEvent.click(element, { button: 0 });
}

/** Focus leaves the list, then the keyboard comes back into it. */
function tabBackIn(list: HTMLElement): void {
  screen.getByRole("button", { name: "Before" }).focus();
  list.focus();
}

describe("entering a tab list from the keyboard", () => {
  it("lands on the selected tab", () => {
    const list = renderTabs();
    tabBackIn(list);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "One" })
    );
  });

  it("still lands on the selected tab after a tab was clicked", () => {
    const list = renderTabs();
    press(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByRole("tab", { name: "Two" })).toHaveProperty(
      "ariaSelected",
      "true"
    );

    tabBackIn(list);

    expect(document.activeElement).not.toBe(list);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Two" })
    );
  });

  it("lands on the selected tab after the selected tab itself was clicked", () => {
    const list = renderTabs();
    press(screen.getByRole("tab", { name: "One" }));
    tabBackIn(list);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "One" })
    );
  });

  it("does the same in a list that fits its tabs to the row", () => {
    const list = renderTabs({ fit: true });
    press(screen.getByRole("tab", { name: "Three" }));
    tabBackIn(list);
    expect(document.activeElement).toBe(
      screen.getByRole("tab", { name: "Three" })
    );
  });
});

describe("pressing the list's own background", () => {
  it("leaves focus where the press put it, as Radix does", () => {
    const list = renderTabs();
    fireEvent.mouseDown(list, { button: 0 });
    list.focus();
    expect(document.activeElement).toBe(list);
  });
});
