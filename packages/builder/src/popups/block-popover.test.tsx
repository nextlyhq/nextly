// @vitest-environment jsdom
/**
 * A popup that edits a block: what it changes is on the page as it is made,
 * it is kept however the popup closes (a click outside, Escape, its close
 * button), one undo takes the popup's change back, and Escape while typing
 * puts the field's text back without closing it.
 *
 * Drawn over a real editor, with a popup of the three kinds of control the
 * builder's popups hold: a choice that writes as it is pressed, a field that
 * writes when it is finished (Enter or leaving it), and a search that writes
 * nothing.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { BlockDocument } from "@nextlyhq/blocks-engine";
import { Popover, PopoverTrigger } from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";

import { BlockPopoverContent, BlockPopupSteps } from "./block-popover";

/**
 * A press outside, down to the click that ends it. A Radix popover closes on
 * that click, not on the pointerdown that starts the press, so a pointerdown
 * alone leaves it open. Run inside an async `act`: the close lands on a
 * microtask after the click.
 */
function pressOutside(target: Element = document.body): void {
  fireEvent.pointerDown(target, { button: 0 });
  fireEvent.pointerUp(target, { button: 0 });
  fireEvent.click(target, { button: 0 });
}

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(cleanup);

const start: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    { id: "hero", type: "core/box", version: 1, props: { padding: "64" } },
  ],
};

const write = (padding: string) => ({
  kind: "update" as const,
  id: "hero",
  patch: { props: { padding } },
});

const padding = (editor: EditorState): unknown =>
  editor.document.nodes[0]?.props.padding;

/** A field that writes when it is finished: Enter, or leaving it. */
function FinishedField({
  stored,
  onWrite,
}: {
  stored: string;
  onWrite: (value: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = React.useState(stored);
  React.useEffect(() => setDraft(stored), [stored]);
  return (
    <input
      type="text"
      aria-label="Padding top"
      value={draft}
      onChange={event => setDraft(event.target.value)}
      onBlur={() => {
        if (draft !== stored) onWrite(draft);
      }}
      onKeyDown={event => {
        if (event.key === "Enter" && draft !== stored) onWrite(draft);
      }}
    />
  );
}

/** A search over choices: it filters and writes nothing. */
function Search(): React.JSX.Element {
  const [query, setQuery] = React.useState("");
  return (
    <input
      type="text"
      role="combobox"
      aria-label="Search"
      aria-expanded="true"
      value={query}
      onChange={event => setQuery(event.target.value)}
    />
  );
}

let editor: EditorState | undefined;
const current = (): EditorState => {
  if (editor === undefined) throw new Error("the editor is not drawn");
  return editor;
};

function Harness(): React.JSX.Element {
  const state = useEditorState({ initialDocument: start });
  editor = state;
  const [open, setOpen] = React.useState(false);
  const stored = String(padding(state));
  return (
    <BlockPopupSteps.Provider value={state.steps}>
      <button type="button">Elsewhere</button>
      <Popover open={open} onOpenChange={setOpen} modal={false}>
        <PopoverTrigger asChild>
          <button type="button">Open padding</button>
        </PopoverTrigger>
        <BlockPopoverContent side="bottom">
          <button type="button" onClick={() => state.apply(write("80"))}>
            Preset 80
          </button>
          <FinishedField
            stored={stored}
            onWrite={value => state.apply(write(value))}
          />
          <Search />
          <button
            type="button"
            aria-label="Close"
            onClick={() => setOpen(false)}
          >
            ✕
          </button>
        </BlockPopoverContent>
      </Popover>
    </BlockPopupSteps.Provider>
  );
}

const field = (): HTMLInputElement =>
  screen.getByRole("textbox", { name: "Padding top" });
const isOpen = (): boolean =>
  screen.queryByRole("textbox", { name: "Padding top" }) !== null;

/**
 * Open the popup, and wait the tick after which the popover hears a press
 * outside it (it starts listening on the next turn, so the press that opened
 * it is not taken as one).
 */
async function openPopup(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Open padding" }));
  expect(isOpen()).toBe(true);
  await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}

/** The author types `text` over what the field shows, focus in it. */
function typeIn(input: HTMLInputElement, text: string): void {
  act(() => input.focus());
  fireEvent.input(input, { target: { value: text } });
}

const pressEscape = (on: Element): void => {
  fireEvent.keyDown(on, { key: "Escape" });
};

const closeWays: ReadonlyArray<[string, () => void]> = [
  ["a click outside", () => pressOutside()],
  ["Escape", () => pressEscape(field())],
  [
    "the close button",
    () => {
      // Pressed as a browser presses it: focus moves to it, then the click.
      const close = screen.getByRole("button", { name: "Close" });
      close.focus();
      fireEvent.click(close);
    },
  ],
];

describe("a popup that edits a block", () => {
  it.each(closeWays)(
    "keeps a value still being typed when it closes by %s",
    async (way, close) => {
      render(<Harness />);
      await openPopup();
      typeIn(field(), "96");
      // Typing finished by leaving it, as the popup closing does: Escape
      // goes in a second press, once the typing is the field's own.
      if (way === "Escape") fireEvent.keyDown(field(), { key: "Enter" });
      await act(async () => close());
      expect(isOpen()).toBe(false);
      expect(padding(current())).toBe("96");
    }
  );

  it.each(closeWays)(
    "keeps a choice on the page as it is made, closing by %s",
    async (_way, close) => {
      render(<Harness />);
      await openPopup();
      fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
      expect(padding(current())).toBe("80");
      await act(async () => close());
      expect(isOpen()).toBe(false);
      expect(padding(current())).toBe("80");
    }
  );

  it("is one step of the history: one undo takes all of it back", async () => {
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    typeIn(field(), "120");
    await act(async () => pressOutside());
    expect(padding(current())).toBe("120");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("64");
    act(() => {
      void current().redo();
    });
    expect(padding(current())).toBe("120");
  });

  it("is one step again when reopened during its closing animation, as the same element", async () => {
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    // The popover keeps its element through the closing animation and
    // takes it back if opened again before it ends: only its state turns.
    const content = field().closest("[data-state]");
    if (content === null) throw new Error("no popup content");
    await act(async () => {
      content.setAttribute("data-state", "closed");
      await Promise.resolve();
      content.setAttribute("data-state", "open");
      await Promise.resolve();
    });
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    typeIn(field(), "120");
    await act(async () => pressOutside());
    expect(padding(current())).toBe("120");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("80");
  });

  it("keeps what Escape puts back through an Enter that only ends a composition", async () => {
    render(<Harness />);
    await openPopup();
    const search = screen.getByRole("combobox", { name: "Search" });
    typeIn(search as HTMLInputElement, "hero");
    // An input method's Enter confirms the composed letters; it doesn't
    // finish the typing, so the text from before is still what goes back.
    fireEvent.keyDown(search, { key: "Enter", isComposing: true });
    pressEscape(search);
    expect(isOpen()).toBe(true);
    expect((search as HTMLInputElement).value).toBe("");
  });

  it("puts typed text back on Escape, and stays open until the next one", async () => {
    render(<Harness />);
    await openPopup();
    const search = screen.getByRole("combobox", { name: "Search" });
    typeIn(search as HTMLInputElement, "hero");
    pressEscape(search);
    expect(isOpen()).toBe(true);
    expect((search as HTMLInputElement).value).toBe("");
    pressEscape(search);
    expect(isOpen()).toBe(false);
  });

  it("puts a finished field's typing back on Escape, writing nothing", async () => {
    render(<Harness />);
    await openPopup();
    typeIn(field(), "9");
    pressEscape(field());
    expect(isOpen()).toBe(true);
    expect(field().value).toBe("64");
    await act(async () => pressOutside());
    expect(padding(current())).toBe("64");
    expect(current().canUndo).toBe(false);
  });
});
