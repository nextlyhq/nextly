// @vitest-environment jsdom
/**
 * Escape closes a select's list and gives the focus back to the select at
 * once (WAI-ARIA APG, select-only combobox), or where the caller's own close
 * focus puts it. Radix hands the focus back from a timer once the list is
 * gone, so until it runs nothing holds the focus and a key pressed in that
 * gap went to the page's body. The list holds the focus in a trap while it
 * is open, so the focus is given back only once it has closed.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Select, SelectContent, SelectItem, SelectTrigger } from "../select";

import {
  afterRadixReturn,
  animateClosing,
  escape,
} from "./escape-focus-harness";

afterEach(cleanup);

/** The drawing the list observes that jsdom does not draw. */
beforeEach(() => {
  Element.prototype.scrollIntoView ??= () => {};
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});

type ContentProps = React.ComponentProps<typeof SelectContent>;

const elsewhere = (): HTMLElement =>
  screen.getByRole("button", { name: "Elsewhere" });

/** A select opened from the keyboard, the focus on an option in its list. */
function openSelect(content: Partial<ContentProps> = {}): {
  trigger: HTMLElement;
  option: HTMLElement;
} {
  render(
    <div>
      <button type="button">Elsewhere</button>
      <Select defaultValue="draft">
        <SelectTrigger aria-label="Status" />
        <SelectContent {...content}>
          <SelectItem value="draft">Draft</SelectItem>
          <SelectItem value="published">Published</SelectItem>
        </SelectContent>
      </Select>
    </div>
  );
  const trigger = screen.getByRole("combobox", { name: "Status" });
  act(() => trigger.focus());
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = screen.getByRole("option", { name: "Published" });
  act(() => option.focus());
  expect(document.activeElement).toBe(option);
  return { trigger, option };
}

describe("Select, closed with Escape", () => {
  it("gives the focus back to the select at once, before any timer runs", () => {
    const { trigger, option } = openSelect();
    escape(option);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("takes the next key on the select, pressed with no time after the Escape", () => {
    const { trigger, option } = openSelect();
    const keys: string[] = [];
    trigger.addEventListener("keydown", event => keys.push(event.key));
    escape(option);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(keys).toEqual(["a"]);
  });

  it("is focused once, and not pulled back once the next key moved the focus on", async () => {
    const { trigger, option } = openSelect();
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(option);
    act(() => elsewhere().focus());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it("gives the focus back at once while the closed list is still drawn", () => {
    animateClosing();
    const { trigger, option } = openSelect();
    escape(option);
    expect(document.activeElement).toBe(trigger);
  });

  it("gives the focus back without scrolling the page, as Radix's select does", () => {
    const { trigger, option } = openSelect();
    const focus = vi.spyOn(trigger, "focus");
    escape(option);
    expect(document.activeElement).toBe(trigger);
    expect(focus.mock.calls[0]).toEqual([{ preventScroll: true }]);
  });

  it("stays open, with the focus where it was, when the caller keeps the Escape", () => {
    const { option } = openSelect({
      onEscapeKeyDown: event => event.preventDefault(),
    });
    escape(option);
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(document.activeElement).toBe(option);
  });

  it("puts the focus where the caller's close focus chooses, at once, and asks it once", async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => {
      event.preventDefault();
      elsewhere().focus();
    });
    const { trigger, option } = openSelect({ onCloseAutoFocus });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(option);
    expect(document.activeElement).toBe(elsewhere());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(focused).not.toHaveBeenCalled();
  });
});
