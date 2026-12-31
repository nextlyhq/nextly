// @vitest-environment jsdom
/**
 * Escape closes a popover and gives the focus back at once: to the trigger
 * that opened it (WAI-ARIA APG), or where the caller's own close focus puts
 * it. Radix hands the focus back from a timer once the popover is gone, so
 * until that timer runs nothing holds the focus, and a key pressed in that
 * gap went to the page's body. Every check below is made with no timer run
 * after the Escape, the moment a next key could come.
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
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "../popover";

import {
  afterRadixReturn,
  animateClosing,
  endClosing,
  escape,
  isHidden,
} from "./escape-focus-harness";

afterEach(cleanup);

type ContentProps = React.ComponentProps<typeof PopoverContent>;

const elsewhere = (): HTMLElement =>
  screen.getByRole("button", { name: "Elsewhere" });

/** A popover opened from its trigger, the focus on the field inside it. */
function openPopover(
  content: Partial<ContentProps> = {},
  modal?: boolean
): { trigger: HTMLElement; field: HTMLElement } {
  render(
    <div>
      <button type="button">Elsewhere</button>
      <Popover {...(modal === undefined ? {} : { modal })}>
        <PopoverTrigger>Spacing</PopoverTrigger>
        <PopoverContent {...content}>
          <input aria-label="Top" />
        </PopoverContent>
      </Popover>
    </div>
  );
  const trigger = screen.getByRole("button", { name: "Spacing" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  const field = screen.getByRole("textbox", { name: "Top" });
  act(() => field.focus());
  expect(document.activeElement).toBe(field);
  return { trigger, field };
}

/** The popover's content, drawn or not. */
const drawn = (): Element | null =>
  document.querySelector('[data-slot="popover-content"]');

describe("Popover, closed with Escape", () => {
  it("gives the focus back to its trigger at once, before any timer runs", () => {
    const { trigger, field } = openPopover();
    escape(field);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("takes the next key on its trigger, pressed with no time after the Escape", () => {
    const { trigger, field } = openPopover();
    const keys: string[] = [];
    trigger.addEventListener("keydown", event => keys.push(event.key));
    escape(field);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(keys).toEqual(["a"]);
  });

  it("is focused once, not again when Radix's own return runs", async () => {
    const { trigger, field } = openPopover();
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it("does not pull the focus back when the next key moved it on before Radix's return ran", async () => {
    const { field } = openPopover();
    escape(field);
    act(() => elsewhere().focus());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
  });

  it("does not tell the caller the author left the popover: the Escape is not a move outside", () => {
    const onFocusOutside = vi.fn();
    const onInteractOutside = vi.fn();
    const { trigger, field } = openPopover({
      onFocusOutside,
      onInteractOutside,
    });
    escape(field);
    expect(document.activeElement).toBe(trigger);
    expect(onFocusOutside).not.toHaveBeenCalled();
    expect(onInteractOutside).not.toHaveBeenCalled();
  });

  it("does not tell the caller of a move outside while the closed popover is still drawn", () => {
    // Still drawn as its closing animation runs, its layer still hears the
    // focus leave it as the trigger takes it.
    animateClosing();
    const onFocusOutside = vi.fn();
    const onInteractOutside = vi.fn();
    const { trigger, field } = openPopover({
      onFocusOutside,
      onInteractOutside,
    });
    escape(field);
    expect(drawn()?.getAttribute("data-state")).toBe("closed");
    expect(document.activeElement).toBe(trigger);
    expect(onFocusOutside).not.toHaveBeenCalled();
    expect(onInteractOutside).not.toHaveBeenCalled();
  });

  it("still tells the caller of a real move outside, after an Escape closed it before", () => {
    const onFocusOutside = vi.fn();
    const { trigger, field } = openPopover({ onFocusOutside });
    escape(field);
    fireEvent.click(trigger);
    act(() => screen.getByRole("textbox", { name: "Top" }).focus());
    act(() => elsewhere().focus());
    expect(onFocusOutside).toHaveBeenCalledTimes(1);
  });

  it("stays open, with the focus where it was, when the caller keeps the Escape", () => {
    const { field } = openPopover({
      onEscapeKeyDown: event => event.preventDefault(),
    });
    escape(field);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("leaves the focus where the caller's Escape put it", async () => {
    const { trigger, field } = openPopover({
      onEscapeKeyDown: () => elsewhere().focus(),
    });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(focused).not.toHaveBeenCalled();
  });

  it("puts the focus where the caller's close focus chooses, at once, and asks it once", async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => {
      event.preventDefault();
      elsewhere().focus();
    });
    const { trigger, field } = openPopover({ onCloseAutoFocus });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    expect(document.activeElement).toBe(elsewhere());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(focused).not.toHaveBeenCalled();
  });

  it("gives the focus to the trigger at once where the caller's close focus keeps the default", async () => {
    const onCloseAutoFocus = vi.fn();
    const { trigger, field } = openPopover({ onCloseAutoFocus });
    escape(field);
    expect(document.activeElement).toBe(trigger);
    await afterRadixReturn();
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
  });

  it("gives a modal popover's focus back at once, after its trap has let go, and once", async () => {
    const { trigger, field } = openPopover({}, true);
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    expect(document.activeElement).toBe(trigger);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["gone at once", false],
    ["still drawn as it closes", true],
  ])(
    "tells a controlled popover's owner to close once per Escape (%s)",
    (_, animated) => {
      if (animated) animateClosing();
      const changes: boolean[] = [];
      function Controlled(): React.JSX.Element {
        const [open, setOpen] = React.useState(false);
        return (
          <Popover
            open={open}
            onOpenChange={next => {
              changes.push(next);
              setOpen(next);
            }}
          >
            <PopoverTrigger>Spacing</PopoverTrigger>
            <PopoverContent>
              <input aria-label="Top" />
            </PopoverContent>
          </Popover>
        );
      }
      render(<Controlled />);
      const trigger = screen.getByRole("button", { name: "Spacing" });
      fireEvent.click(trigger);
      const field = screen.getByRole("textbox", { name: "Top" });
      act(() => field.focus());
      escape(field);
      expect(drawn() !== null).toBe(animated);
      expect(document.activeElement).toBe(trigger);
      expect(changes).toEqual([true, false]);
    }
  );

  it("keeps the focus inside when a controlled owner keeps the popover open", () => {
    render(
      <Popover open onOpenChange={() => undefined}>
        <PopoverTrigger>Spacing</PopoverTrigger>
        <PopoverContent>
          <input aria-label="Top" />
        </PopoverContent>
      </Popover>
    );
    const field = screen.getByRole("textbox", { name: "Top" });
    act(() => field.focus());
    escape(field);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("asks the caller's close focus again after it opened again during its closing animation", async () => {
    // The Escape's close never reached Radix's return: the popover opened
    // again first. Its next close, by its own button, is handled afresh.
    animateClosing();
    const onCloseAutoFocus = vi.fn();
    const { trigger, field } = openPopover({ onCloseAutoFocus });
    escape(field);
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    expect(drawn()?.getAttribute("data-state")).toBe("open");
    act(() => screen.getByRole("textbox", { name: "Top" }).focus());
    await act(async () => {});
    fireEvent.click(trigger);
    endClosing(drawn() as Element);
    await afterRadixReturn();
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(trigger);
  });

  it("takes an Escape pressed while it is still drawn on its way out as no second close", async () => {
    animateClosing();
    const onCloseAutoFocus = vi.fn();
    const { trigger, field } = openPopover({ onCloseAutoFocus });
    escape(field);
    expect(document.activeElement).toBe(trigger);
    escape(trigger);
    // The author moves on; the closing popover's end does not pull it back.
    act(() => elsewhere().focus());
    endClosing(drawn() as Element);
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
  });

  it("leaves a modal popover still drawn on its way out to Radix: the page stays hidden until it is gone", async () => {
    animateClosing();
    const { trigger, field } = openPopover({}, true);
    escape(field);
    expect(isHidden(trigger)).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
    endClosing(drawn() as Element);
    await afterRadixReturn();
    expect(isHidden(trigger)).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves the focus to Radix when the Escape never reaches the page's root, and no later key settles it", async () => {
    const { trigger, field } = openPopover();
    // A listener after Radix's on the document that stops the Escape there.
    const stop = (event: KeyboardEvent): void => event.stopPropagation();
    document.addEventListener("keydown", stop, { capture: true });
    try {
      escape(field);
    } finally {
      document.removeEventListener("keydown", stop, { capture: true });
    }
    expect(document.activeElement).not.toBe(trigger);
    // A later key is not that Escape: it settles nothing.
    fireEvent.keyDown(document.body, { key: "a" });
    expect(document.activeElement).not.toBe(trigger);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
  });

  it("leaves the focus to Radix where the caller replaced the popover's id", async () => {
    const { trigger, field } = openPopover({ id: "own-id" });
    escape(field);
    // No trigger says it controls this id, so nothing is focused at once.
    expect(document.activeElement).not.toBe(trigger);
    await afterRadixReturn();
    expect(document.activeElement).toBe(trigger);
  });

  it("applies the close focus of a popover opened from an anchor, with no trigger, at once", () => {
    function Anchored(): React.JSX.Element {
      const chip = React.useRef<HTMLButtonElement>(null);
      const [open, setOpen] = React.useState(true);
      return (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverAnchor asChild>
            <button type="button" ref={chip}>
              Chip
            </button>
          </PopoverAnchor>
          <PopoverContent
            onCloseAutoFocus={event => {
              event.preventDefault();
              chip.current?.focus();
            }}
          >
            <input aria-label="Top" />
          </PopoverContent>
        </Popover>
      );
    }
    render(<Anchored />);
    const field = screen.getByRole("textbox", { name: "Top" });
    act(() => field.focus());
    escape(field);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Chip" })
    );
  });
});
