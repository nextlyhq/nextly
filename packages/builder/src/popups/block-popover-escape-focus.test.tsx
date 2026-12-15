// @vitest-environment jsdom
/**
 * A builder popup closed with Escape gives the focus back at once: to the
 * control that opened it, or where the popup's own close focus puts it (back
 * into the words, to the chip it was opened from). Radix hands the focus
 * back from a timer once the popup is gone; a key pressed before it ran went
 * to the page's body, which the canvas reads as "on the page". Every check
 * is made with no timer run after the Escape, the moment a next key could
 * come.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { Popover, PopoverAnchor, PopoverTrigger } from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EditingBar } from "../inspector/style-inspector/editing-bar";

import { BlockPopoverContent } from "./block-popover";

afterEach(cleanup);

/** Escape where the focus is, with no timer run after it. */
function escape(): void {
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
  });
}

/** Radix's own late return: its focus scope's unmount timer. */
async function afterRadixReturn(): Promise<void> {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

/** A field that writes when it is finished: Enter, or leaving it. */
function FinishedField({
  onWrite,
}: {
  onWrite: (value: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState("64");
  return (
    <input
      type="text"
      aria-label="Padding top"
      value={draft}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== "64") onWrite(draft);
      }}
    />
  );
}

/** A popup that edits a block, opened from its own button. */
function Triggered({
  onWrite = () => undefined,
}: {
  onWrite?: (value: string) => void;
}): React.JSX.Element {
  return (
    <Popover modal={false}>
      <PopoverTrigger asChild>
        <button type="button">Open padding</button>
      </PopoverTrigger>
      <BlockPopoverContent side="bottom">
        <FinishedField onWrite={onWrite} />
        <input type="search" aria-label="Search" />
      </BlockPopoverContent>
    </Popover>
  );
}

const opener = (): HTMLElement =>
  screen.getByRole("button", { name: "Open padding" });
const field = (): HTMLInputElement =>
  screen.getByRole("textbox", { name: "Padding top" });

function openTriggered(): void {
  act(() => opener().focus());
  fireEvent.click(opener());
  act(() => field().focus());
}

describe("a builder popup closed with Escape", () => {
  it("gives the focus to the control that opened it at once", () => {
    render(<Triggered />);
    openTriggered();
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("takes the next key on that control, pressed with no time after the Escape", () => {
    render(<Triggered />);
    openTriggered();
    const keys: string[] = [];
    opener().addEventListener("keydown", event => keys.push(event.key));
    escape();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "a" });
    expect(keys).toEqual(["a"]);
  });

  it("keeps a value still being typed, and gives the focus back at once", () => {
    // Finishing the typing takes the focus off the field, onto nothing:
    // still the popup's to give back.
    const onWrite = vi.fn();
    render(<Triggered onWrite={onWrite} />);
    openTriggered();
    fireEvent.change(field(), { target: { value: "96" } });
    fireEvent.keyDown(field(), { key: "Enter" });
    escape();
    expect(onWrite).toHaveBeenCalledWith("96");
    expect(document.activeElement).toBe(opener());
  });

  it("puts typed text back and stays open, the focus kept in the field, then closes on the next Escape", () => {
    render(<Triggered />);
    openTriggered();
    const search = screen.getByRole("searchbox", { name: "Search" });
    act(() => search.focus());
    fireEvent.keyDown(search, { key: "a" });
    fireEvent.input(search, { target: { value: "a" } });
    escape();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(search);
    escape();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("puts the focus back into the words at once where the popup chooses that", async () => {
    // As the link and rich text popups do: opened beside the words, with no
    // trigger of their own, their close focus goes back into the text.
    const onCloseAutoFocus = vi.fn();
    function BesideTheWords(): React.JSX.Element {
      const words = React.useRef<HTMLDivElement>(null);
      const [open, setOpen] = React.useState(true);
      return (
        <Popover open={open} onOpenChange={setOpen} modal={false}>
          <PopoverAnchor asChild>
            <div
              ref={words}
              contentEditable
              suppressContentEditableWarning
              role="textbox"
              aria-label="Words"
            >
              Read more
            </div>
          </PopoverAnchor>
          <BlockPopoverContent
            side="bottom"
            onCloseAutoFocus={event => {
              onCloseAutoFocus();
              event.preventDefault();
              words.current?.focus();
            }}
          >
            <input type="url" aria-label="Link" />
          </BlockPopoverContent>
        </Popover>
      );
    }
    render(<BesideTheWords />);
    act(() => screen.getByRole("textbox", { name: "Link" }).focus());
    escape();
    const words = screen.getByRole("textbox", { name: "Words" });
    expect(document.activeElement).toBe(words);
    await afterRadixReturn();
    expect(document.activeElement).toBe(words);
    expect(onCloseAutoFocus).toHaveBeenCalledTimes(1);
  });
});

describe("the shared style picker, opened from the editing bar's chip", () => {
  it("gives the focus back to the chip at once on Escape", async () => {
    render(
      <EditingBar
        target={{ kind: "block" }}
        device="Desktop"
        deviceReach="All devices"
        state="base"
        apply={{
          picker: () => <input type="search" aria-label="Find a style" />,
        }}
        save={{ run: () => {} }}
        onTargetChange={() => {}}
      />
    );
    const chip = screen.getByRole("button", { name: /^Editing: / });
    fireEvent.pointerDown(chip, { button: 0, ctrlKey: false });
    fireEvent.click(
      screen.getByRole("menuitem", { name: /Apply a shared style/ })
    );
    // The picker opens once the menu has gone.
    await afterRadixReturn();
    const find = screen.getByRole("searchbox", { name: "Find a style" });
    act(() => find.focus());
    escape();
    expect(
      screen.queryByRole("searchbox", { name: "Find a style" })
    ).toBeNull();
    expect(document.activeElement).toBe(chip);
  });
});
