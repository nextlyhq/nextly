// @vitest-environment jsdom
/**
 * Escape closes a menu and gives the focus back to the button that opened
 * it, at once (WAI-ARIA APG, menu button). Radix hands the focus back from a
 * timer once the menu is gone, so until that timer runs nothing holds the
 * focus: a key pressed in that gap went to the page's body, and an editor
 * reading "nothing focused" acted on it as on the page. Every check below is
 * made with no timer run after the Escape, the moment a next key could come.
 *
 * Where the caller decides where the focus goes, its own close focus is
 * asked at once instead; an Escape it keeps leaves the focus where it is. A
 * modal menu gives the focus back once its focus trap has let go.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu";

import {
  afterRadixReturn,
  animateClosing,
  escape,
} from "./escape-focus-harness";

afterEach(cleanup);

type ContentProps = React.ComponentProps<typeof DropdownMenuContent>;

/** A menu opened from its trigger by the keyboard, as an author opens it. */
function openMenu(
  content: Partial<ContentProps> = {},
  modal?: boolean
): { trigger: HTMLElement; item: HTMLElement } {
  render(
    <div>
      <button type="button">Elsewhere</button>
      <DropdownMenu {...(modal === undefined ? {} : { modal })}>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent {...content}>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  const trigger = screen.getByRole("button", { name: "Actions" });
  act(() => trigger.focus());
  fireEvent.keyDown(trigger, { key: "Enter" });
  const item = screen.getByRole("menuitem", { name: "Duplicate" });
  act(() => item.focus());
  expect(document.activeElement).toBe(item);
  return { trigger, item };
}

describe("DropdownMenu, closed with Escape", () => {
  it("gives the focus back to its trigger at once, before any timer runs", () => {
    const { trigger, item } = openMenu();
    escape(item);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("takes the next key on its trigger, pressed with no time after the Escape", () => {
    const { trigger, item } = openMenu();
    const keys: string[] = [];
    trigger.addEventListener("keydown", event => keys.push(event.key));
    escape(item);
    // The next key goes where the focus is, as the browser sends it.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(keys).toEqual(["a"]);
  });

  it("is focused once, not again when Radix's own return runs", async () => {
    const { trigger, item } = openMenu();
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(item);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it("does not tell the caller the author left the menu: the Escape is not a move outside", () => {
    const onFocusOutside = vi.fn();
    const onInteractOutside = vi.fn();
    const { trigger, item } = openMenu({ onFocusOutside, onInteractOutside });
    escape(item);
    expect(document.activeElement).toBe(trigger);
    expect(onFocusOutside).not.toHaveBeenCalled();
    expect(onInteractOutside).not.toHaveBeenCalled();
  });

  it("still tells the caller of a real move outside", () => {
    const onFocusOutside = vi.fn();
    const { item } = openMenu({ onFocusOutside });
    expect(document.activeElement).toBe(item);
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    expect(onFocusOutside).toHaveBeenCalledTimes(1);
  });

  it("stays open, with the focus where it was, when the caller keeps the Escape", () => {
    const { item } = openMenu({
      onEscapeKeyDown: event => event.preventDefault(),
    });
    escape(item);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.activeElement).toBe(item);
  });

  it("leaves the focus where the caller's Escape put it", async () => {
    const { trigger, item } = openMenu({
      onEscapeKeyDown: () =>
        screen.getByRole("button", { name: "Elsewhere" }).focus(),
    });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(item);
    await afterRadixReturn();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Elsewhere" })
    );
    expect(focused).not.toHaveBeenCalled();
  });

  it("puts the focus where the caller's close focus chooses, at once, and asks it once", async () => {
    const elsewhere = (): HTMLElement =>
      screen.getByRole("button", { name: "Elsewhere" });
    const onCloseAutoFocus = vi.fn((event: Event) => {
      event.preventDefault();
      elsewhere().focus();
    });
    const { trigger, item } = openMenu({ onCloseAutoFocus });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(item);
    expect(document.activeElement).toBe(elsewhere());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(focused).not.toHaveBeenCalled();
  });

  it("does not tell the caller of a move outside while the closed menu is still drawn", () => {
    animateClosing();
    const onFocusOutside = vi.fn();
    const onInteractOutside = vi.fn();
    const { trigger, item } = openMenu({ onFocusOutside, onInteractOutside });
    escape(item);
    expect(
      document
        .querySelector("[data-radix-menu-content]")
        ?.getAttribute("data-state")
    ).toBe("closed");
    expect(document.activeElement).toBe(trigger);
    expect(onFocusOutside).not.toHaveBeenCalled();
    expect(onInteractOutside).not.toHaveBeenCalled();
  });

  it("gives a modal menu's focus back at once, after its trap has let go, and once", async () => {
    const { trigger, item } = openMenu({}, true);
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(item);
    // Moved once the menu has closed and its focus trap let go: never sent
    // to the trigger first and pulled back into the menu.
    expect(document.activeElement).toBe(trigger);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it("does not pull the focus back when the next key moved it on before Radix's return ran", async () => {
    const { item } = openMenu();
    escape(item);
    // Straight after the Escape, the author's next key takes the focus on.
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere);
  });

  it.each([
    ["gone at once", false],
    ["still drawn as it closes", true],
  ])(
    "tells a controlled menu's owner to close once per Escape (%s)",
    (_, animated) => {
      if (animated) animateClosing();
      const changes: boolean[] = [];
      function Controlled(): React.JSX.Element {
        const [open, setOpen] = React.useState(false);
        return (
          <DropdownMenu
            open={open}
            onOpenChange={next => {
              changes.push(next);
              setOpen(next);
            }}
          >
            <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuItem>Duplicate</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        );
      }
      render(<Controlled />);
      const trigger = screen.getByRole("button", { name: "Actions" });
      act(() => trigger.focus());
      fireEvent.keyDown(trigger, { key: "Enter" });
      const item = screen.getByRole("menuitem", { name: "Duplicate" });
      act(() => item.focus());
      escape(item);
      expect(document.activeElement).toBe(trigger);
      expect(changes).toEqual([true, false]);
    }
  );

  it("keeps the focus inside when a controlled owner keeps the menu open", () => {
    render(
      <DropdownMenu open onOpenChange={() => undefined}>
        <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Duplicate</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
    const item = screen.getByRole("menuitem", { name: "Duplicate" });
    act(() => item.focus());
    escape(item);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.activeElement).toBe(item);
  });

  it("still tells the caller of a real move outside after an Escape closed the menu before", () => {
    const onFocusOutside = vi.fn();
    const { trigger, item } = openMenu({ onFocusOutside });
    escape(item);
    fireEvent.keyDown(trigger, { key: "Enter" });
    act(() => screen.getByRole("menuitem", { name: "Duplicate" }).focus());
    act(() => screen.getByRole("button", { name: "Elsewhere" }).focus());
    expect(onFocusOutside).toHaveBeenCalledTimes(1);
  });

  it("gives the focus to its own trigger, not to the label, where the caller has relabelled the menu", () => {
    render(
      <div>
        <button type="button" id="label-button">
          Label button
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger>Actions</DropdownMenuTrigger>
          <DropdownMenuContent aria-labelledby="label-button">
            <DropdownMenuItem>Duplicate</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
    const trigger = screen.getByRole("button", { name: "Actions" });
    act(() => trigger.focus());
    fireEvent.keyDown(trigger, { key: "Enter" });
    const item = screen.getByRole("menuitem", { name: "Duplicate" });
    act(() => item.focus());
    escape(item);
    // The trigger is the element that says it controls the menu.
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves the focus to Radix where the caller replaced the menu's id", async () => {
    const { trigger, item } = openMenu({ id: "own-id" });
    escape(item);
    // No trigger says it controls this id, so nothing is focused at once.
    expect(document.activeElement).not.toBe(trigger);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
  });
});
