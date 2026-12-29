// @vitest-environment jsdom

/**
 * Where the "Applied style" row puts focus as its cards close, asked as the
 * shared popover's Escape asks it while the cards are still drawn closing:
 * at once, with an event no element has dispatched, so its `target` is
 * null. The row reads the cards from its own hold on them, never from the
 * event, so focus still in the closing cards goes back to "Change".
 *
 * @module applied-style-row.test
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AppliedStyleRow } from "./applied-style-row";

/** The close-focus handler the row hands the cards' popover, as last drawn. */
let closeFocus: ((event: Event) => void) | undefined;

vi.mock("../../popups/block-popover", async importOriginal => {
  const actual =
    await importOriginal<typeof import("../../popups/block-popover")>();
  // The cards drawn in place, their ref and their close-focus handler kept,
  // so the test can ask it as the popover's Escape does.
  const BlockPopoverContent = React.forwardRef<
    HTMLDivElement,
    {
      readonly children?: React.ReactNode;
      readonly onCloseAutoFocus?: (event: Event) => void;
    }
  >(function Cards({ children, onCloseAutoFocus }, ref) {
    closeFocus = onCloseAutoFocus;
    return (
      <div ref={ref} role="dialog" aria-label="Applied style">
        {children}
      </div>
    );
  });
  return { ...actual, BlockPopoverContent };
});

afterEach(() => {
  cleanup();
  closeFocus = undefined;
});

/** The event the shared popover asks with, never dispatched: no target. */
function undispatched(): Event {
  return new CustomEvent("focusScope.autoFocusOnUnmount", {
    bubbles: false,
    cancelable: true,
  });
}

describe("focus as the cards close, asked before they are gone", () => {
  it("goes back to Change from a card, though the event names no target", () => {
    render(
      <AppliedStyleRow
        name="Hero"
        swatch={undefined}
        open
        onOpenChange={() => {}}
      >
        <button type="button">Hero tile</button>
      </AppliedStyleRow>
    );
    const card = screen.getByRole("button", { name: "Hero tile" });
    act(() => card.focus());
    expect(document.activeElement).toBe(card);
    const event = undispatched();
    expect(event.target).toBeNull();
    act(() => closeFocus?.(event));
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Change applied style: Hero" })
    );
  });

  it("leaves focus that is already outside the cards where it is", () => {
    render(
      <>
        <button type="button">Elsewhere</button>
        <AppliedStyleRow
          name="Hero"
          swatch={undefined}
          open
          onOpenChange={() => {}}
        >
          <button type="button">Hero tile</button>
        </AppliedStyleRow>
      </>
    );
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    act(() => closeFocus?.(undispatched()));
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("focus as the cards close on a row the filter has hidden", () => {
  /** The row in a panel, hidden as Set here hides it, between its tab and `after`. */
  function hiddenRowIn(after: React.ReactNode): HTMLElement {
    render(
      <div className="nx-inspector">
        <button type="button" role="tab" aria-selected="true">
          Style
        </button>
        <button type="button" role="tab" aria-selected="false">
          Layout
        </button>
        <button type="button">Before the row</button>
        <div hidden>
          <AppliedStyleRow
            name="Hero"
            swatch={undefined}
            open
            onOpenChange={() => {}}
          >
            <button type="button">Hero tile</button>
          </AppliedStyleRow>
          <button type="button">Hidden beside the row</button>
        </div>
        {after}
      </div>
    );
    const card = screen.getByRole("button", {
      name: "Hero tile",
      hidden: true,
    });
    act(() => card.focus());
    act(() => closeFocus?.(undispatched()));
    return document.activeElement as HTMLElement;
  }

  it("goes to the first control drawn after the row, skipping hidden ones", () => {
    const focused = hiddenRowIn(
      <>
        <div hidden>
          <button type="button">Hidden after the row</button>
        </div>
        <button type="button">Next control</button>
        <button type="button">Later control</button>
      </>
    );
    expect(focused).toBe(screen.getByRole("button", { name: "Next control" }));
  });

  it("goes to the panel's chosen tab when no control is drawn after the row", () => {
    const focused = hiddenRowIn(null);
    expect(focused).toBe(screen.getByRole("tab", { name: "Style" }));
  });
});
