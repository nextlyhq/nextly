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
import {
  Popover,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@nextlyhq/ui";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";

import { BlockPopoverContent, BlockPopupSteps } from "./block-popover";
import { pressOutside } from "../shared/press-outside.fixture";

beforeAll(() => {
  // Radix's select measures and scrolls, which jsdom does not do.
  const element = Element.prototype as unknown as Record<string, unknown>;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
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
      <button type="button" onClick={() => state.apply(write("120"))}>
        Set 120
      </button>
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
          {/* A choice drawn in a layer of its own, outside the popup's
              element but inside its React tree. */}
          <Select
            value={stored}
            onValueChange={value => state.apply(write(value))}
          >
            <SelectTrigger aria-label="Padding step">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="40">40</SelectItem>
              <SelectItem value="48">48</SelectItem>
            </SelectContent>
          </Select>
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

  it("leaves a control's write outside it a step of its own, after the popup's", async () => {
    // The popup closes on the click that ends a press outside it, and the
    // control pressed runs its own click first. Its write is the author's
    // next step, not part of the popup's: one undo takes it back alone.
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    const other = screen.getByRole("button", { name: "Set 120" });
    await act(async () => pressOutside(other));
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("120");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("80");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("64");
  });

  it("writes a value still being typed before a control outside it writes", async () => {
    // A control that keeps focus where it is (as a toolbar button does)
    // moves no focus to blur the field, so the press itself finishes the
    // typing, before the control's own click.
    render(<Harness />);
    await openPopup();
    typeIn(field(), "96");
    const other = screen.getByRole("button", { name: "Set 120" });
    await act(async () => pressOutside(other));
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("120");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("96");
  });

  it("leaves a control's write outside it a step of its own after a choice from its list", async () => {
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    // The list opened and a choice made in it as a finger does: pressed
    // down, let go, tapped. (A mouse's choice is let go of at a distance
    // from where the list opened, which jsdom cannot place.) The list is
    // drawn in a layer of its own, outside the popup's element, so the press
    // in it has to be read as inside.
    const touch = { button: 0, pointerType: "touch", pointerId: 1 };
    const tap = async (target: Element): Promise<void> => {
      await act(async () => {
        fireEvent.pointerDown(target, touch);
        fireEvent.pointerUp(target, touch);
        fireEvent.click(target);
      });
    };
    await tap(screen.getByRole("combobox", { name: "Padding step" }));
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    await tap(screen.getByRole("option", { name: "48" }));
    expect(isOpen()).toBe(true);
    expect(padding(current())).toBe("48");
    // The list's layer is gone on the next turn, as the popup's own outside
    // press is armed on one.
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    // An edit after the choice: a press in the list read as outside would
    // have ended the popup's change there, and this would be a step apart.
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    const other = screen.getByRole("button", { name: "Set 120" });
    await act(async () => pressOutside(other));
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("120");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("96");
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("64");
  });

  it.each([
    ["Escape", () => pressEscape(field())],
    [
      "the close button",
      () => fireEvent.click(screen.getByRole("button", { name: "Close" })),
    ],
    ["a press on nothing", () => pressOutside()],
  ])("joins its steps once when it closes by %s", async (_way, close) => {
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => close());
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("96");
    expect(current().undoDepth).toBe(1);
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("64");
  });

  it("records nothing when a press on nothing closes it unchanged", async () => {
    render(<Harness />);
    await openPopup();
    await act(async () => pressOutside());
    expect(isOpen()).toBe(false);
    expect(current().undoDepth).toBe(0);
    expect(current().canUndo).toBe(false);
  });

  it("stays open through a press outside that ends in no click, and stays one step", async () => {
    // A press that starts outside and is let go elsewhere, a touch that
    // scrolls, or a press something above the page stops, does not close
    // the popup, which closes only on the click that ends a press outside.
    // Nor does it end the popup's change: closed later, it is still one step.
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    await act(async () => {
      fireEvent.pointerDown(document.body, { button: 0 });
    });
    expect(isOpen()).toBe(true);
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => pressEscape(field()));
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("96");
    expect(current().undoDepth).toBe(1);
    act(() => {
      void current().undo();
    });
    expect(padding(current())).toBe("64");
  });

  it("does not end its change for a press outside that only closes its open list", async () => {
    // While a list the popup drew is open, a press anywhere else closes the
    // list and leaves the popup open; its change goes on, one step.
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    fireEvent.click(screen.getByRole("combobox", { name: "Padding step" }));
    expect(screen.getByRole("listbox")).not.toBeNull();
    // The list hears presses outside it from the turn after it opens.
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));
    await act(async () => pressOutside(document.documentElement));
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(isOpen()).toBe(true);
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => pressEscape(field()));
    expect(isOpen()).toBe(false);
    expect(current().undoDepth).toBe(1);
  });

  it("does not end its change for a press outside that something above the page stops", async () => {
    // As an extension's overlay does: the press reaches the page, and its
    // release does not. The popup stays open, as it does for such a press,
    // and its change is still one step when it closes.
    render(<Harness />);
    await openPopup();
    fireEvent.click(screen.getByRole("button", { name: "Preset 80" }));
    const overlay = document.createElement("div");
    document.body.append(overlay);
    overlay.addEventListener("mouseup", event => event.stopPropagation());
    await act(async () => {
      fireEvent.pointerDown(overlay, { button: 0 });
      fireEvent.mouseUp(overlay);
      fireEvent.click(overlay);
    });
    overlay.remove();
    expect(isOpen()).toBe(true);
    typeIn(field(), "96");
    fireEvent.keyDown(field(), { key: "Enter" });
    await act(async () => pressEscape(field()));
    expect(current().undoDepth).toBe(1);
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
    expect(isOpen()).toBe(false);
    expect(padding(current())).toBe("64");
    expect(current().canUndo).toBe(false);
  });
});
