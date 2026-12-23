// @vitest-environment jsdom
/**
 * Escape closes a dialog and gives the focus back at once: to the trigger
 * that opened it (WAI-ARIA APG, dialog pattern), or where the caller's own
 * close focus puts it. Radix hands the focus back from a timer once the
 * dialog is gone, so until it runs nothing holds the focus and a key pressed
 * in that gap went to the page's body. A dialog is modal by default: its
 * focus trap holds the focus inside until the dialog has closed, so the
 * focus is given back only after that, never sent out and pulled back in.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { fireEvent } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../dialog";

import {
  afterRadixReturn,
  animateClosing,
  endClosing,
  escape,
  isHidden,
} from "./escape-focus-harness";

afterEach(cleanup);

type ContentProps = React.ComponentProps<typeof DialogContent>;

const elsewhere = (): HTMLElement =>
  screen.getByRole("button", { name: "Elsewhere" });

/** A dialog opened from its trigger, the focus on the field inside it. */
function openDialog(
  content: Partial<ContentProps> = {},
  modal?: boolean
): { trigger: HTMLElement; field: HTMLElement } {
  render(
    <div>
      <button type="button">Elsewhere</button>
      <Dialog {...(modal === undefined ? {} : { modal })}>
        <DialogTrigger>Rename</DialogTrigger>
        <DialogContent {...content}>
          <DialogTitle>Rename the page</DialogTitle>
          <DialogDescription>Its new name.</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    </div>
  );
  const trigger = screen.getByRole("button", { name: "Rename" });
  act(() => trigger.focus());
  fireEvent.click(trigger);
  const field = screen.getByRole("textbox", { name: "Name" });
  act(() => field.focus());
  expect(document.activeElement).toBe(field);
  return { trigger, field };
}

describe("Dialog, closed with Escape", () => {
  it("gives the focus back to its trigger at once, after its trap has let go", () => {
    const { trigger, field } = openDialog();
    escape(field);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("takes the next key on its trigger, pressed with no time after the Escape", () => {
    const { trigger, field } = openDialog();
    const keys: string[] = [];
    trigger.addEventListener("keydown", event => keys.push(event.key));
    escape(field);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(keys).toEqual(["a"]);
  });

  it("is focused once, and not pulled back once the next key moved the focus on", async () => {
    const { trigger, field } = openDialog();
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    act(() => elsewhere().focus());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(focused).toHaveBeenCalledTimes(1);
  });

  it("leaves a modal dialog still drawn on its way out to Radix: the page stays hidden until it is gone", async () => {
    animateClosing();
    const { trigger, field } = openDialog();
    escape(field);
    const dialog = screen.getByRole("dialog", { hidden: true });
    // The page around it is still hidden from a screen reader, so the focus
    // is not put there yet.
    expect(isHidden(trigger)).toBe(true);
    expect(document.activeElement).not.toBe(trigger);
    endClosing(dialog);
    await afterRadixReturn();
    expect(screen.queryByRole("dialog", { hidden: true })).toBeNull();
    expect(isHidden(trigger)).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it("puts the focus on a trigger the page no longer hides, once the dialog has gone", () => {
    const { trigger, field } = openDialog();
    escape(field);
    expect(document.activeElement).toBe(trigger);
    expect(isHidden(trigger)).toBe(false);
  });

  it("does the same for a dialog that is not modal, without telling the caller of a move outside", () => {
    animateClosing();
    const onFocusOutside = vi.fn();
    const onInteractOutside = vi.fn();
    const { trigger, field } = openDialog(
      { onFocusOutside, onInteractOutside },
      false
    );
    escape(field);
    expect(document.activeElement).toBe(trigger);
    expect(onFocusOutside).not.toHaveBeenCalled();
    expect(onInteractOutside).not.toHaveBeenCalled();
  });

  it("stays open, with the focus where it was, when the caller keeps the Escape", () => {
    const { field } = openDialog({
      onEscapeKeyDown: event => event.preventDefault(),
    });
    escape(field);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("puts the focus where the caller's close focus chooses, at once, and asks it once", async () => {
    const onCloseAutoFocus = vi.fn((event: Event) => {
      event.preventDefault();
      elsewhere().focus();
    });
    const { trigger, field } = openDialog({ onCloseAutoFocus });
    const focused = vi.fn();
    trigger.addEventListener("focus", focused);
    escape(field);
    expect(document.activeElement).toBe(elsewhere());
    await afterRadixReturn();
    expect(document.activeElement).toBe(elsewhere());
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
    expect(focused).not.toHaveBeenCalled();
  });

  it("applies the close focus of a dialog opened with no trigger at once", () => {
    function Opened(): React.JSX.Element {
      const opener = React.useRef<HTMLButtonElement>(null);
      const [open, setOpen] = React.useState(true);
      return (
        <>
          <button type="button" ref={opener}>
            Opener
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent
              onCloseAutoFocus={event => {
                event.preventDefault();
                opener.current?.focus();
              }}
            >
              <DialogTitle>Rename the page</DialogTitle>
              <DialogDescription>Its new name.</DialogDescription>
              <input aria-label="Name" />
            </DialogContent>
          </Dialog>
        </>
      );
    }
    render(<Opened />);
    const field = screen.getByRole("textbox", { name: "Name" });
    act(() => field.focus());
    escape(field);
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Opener" })
    );
  });

  it("keeps the focus inside when a controlled owner keeps the dialog open", () => {
    render(
      <Dialog open onOpenChange={() => undefined}>
        <DialogTrigger>Rename</DialogTrigger>
        <DialogContent>
          <DialogTitle>Rename the page</DialogTitle>
          <DialogDescription>Its new name.</DialogDescription>
          <input aria-label="Name" />
        </DialogContent>
      </Dialog>
    );
    const field = screen.getByRole("textbox", { name: "Name" });
    act(() => field.focus());
    escape(field);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(field);
  });

  it("leaves the focus to a caller that keeps the Escape and closes the dialog itself", () => {
    // Such a caller places the focus itself, later; nothing is focused for it.
    function SelfClosing(): React.JSX.Element {
      const [open, setOpen] = React.useState(true);
      return (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger>Rename</DialogTrigger>
          <DialogContent
            onEscapeKeyDown={event => {
              event.preventDefault();
              setOpen(false);
            }}
          >
            <DialogTitle>Rename the page</DialogTitle>
            <DialogDescription>Its new name.</DialogDescription>
            <input aria-label="Name" />
          </DialogContent>
        </Dialog>
      );
    }
    render(<SelfClosing />);
    const field = screen.getByRole("textbox", { name: "Name" });
    act(() => field.focus());
    escape(field);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: "Rename" })
    );
  });
});
