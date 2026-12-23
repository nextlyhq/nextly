// @vitest-environment jsdom

/**
 * The settings panel's typed fields write as the author types, so the canvas
 * follows each keystroke, and a field edit is still one undo step.
 *
 * Driven through the real editor (`useEditorState`) and the panel as the page
 * builder mounts it. "Before blur" is the point of every case: each keystroke
 * is read from the DOCUMENT, which is what the canvas draws, while the field
 * still has focus.
 *
 * @module inspector-panel.live-typing.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import * as React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { useEditorState, type EditorState } from "../store/editor-state";
import { escapeFieldEdit, finishFieldEdit } from "../store/field-edit";
import { InspectorPanel } from "./inspector-panel";

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
  Element.prototype.scrollIntoView ??= () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver ??=
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(cleanup);
afterAll(clearBlocks);

beforeEach(() => {
  clearBlocks();
  registerBlocks(
    [
      {
        name: "acme/card",
        version: 1,
        description: "A card.",
        example: { props: {} },
        editor: { label: "Card" },
        props: {
          title: { type: "text", role: "content" },
          summary: { type: "textarea", role: "content" },
          count: { type: "number", role: "content" },
        },
        supports: {
          spacing: true,
          color: true,
          dimensions: true,
          typography: true,
          effects: true,
          // A shadow, for its sliders' drags.
          shadow: true,
        },
        render: () => null,
      },
    ] as never,
    { source: "inspector-live-typing-test" }
  );
});

const PAGE: BlockDocument = {
  formatVersion: 1,
  kind: "page",
  nodes: [
    {
      id: "card",
      type: "acme/card",
      version: 1,
      props: { title: "Old title", summary: "Old summary", count: 3 },
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            minHeight: "8px",
            color: "#0000ff",
            // A length the Style tab draws a row for in Size: a width is
            // drawn under Inside its parent instead.
            maxWidth: "12px",
          },
        },
      },
    } as BlockNode,
  ],
} as BlockDocument;

let editorRef: EditorState | null = null;

function editor(): EditorState {
  if (editorRef === null) throw new Error("no editor rendered");
  return editorRef;
}

function Host(): React.JSX.Element {
  const state = useEditorState({ initialDocument: PAGE });
  editorRef = state;
  return <InspectorPanel editor={state} />;
}

function card(): BlockNode {
  const node = findNode(editor().document.nodes, "card");
  if (node === undefined) throw new Error("no card");
  return node;
}

/** The card's base style for `property`, as the canvas draws it. */
function styleOf(property: string): unknown {
  const values = card().styles?.base?.[BASE_BREAKPOINT] as
    | Record<string, unknown>
    | undefined;
  return values?.[property];
}

/** Type `text` one character at a time into `field`, focused as by a click. */
function typeInto(field: HTMLElement, text: string, from = ""): void {
  // Moved for real, so the edit registers against the field and not `body`.
  act(() => field.focus());
  let value = from;
  for (const character of text) {
    value += character;
    fireEvent.change(field, { target: { value } });
  }
}

/** The Text colour row's typed field, its section opened. */
function colourField(): HTMLInputElement {
  row("color");
  const field = document.querySelector<HTMLInputElement>(
    '[data-property="color"] input'
  );
  if (field === null) throw new Error("no colour field");
  return field;
}

function mount(): void {
  render(<Host />);
  act(() => editor().select("card"));
}

function openStyle(): void {
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
}

/** A property's row in the Style tab, its section opened where it is closed. */
function row(property: string): ReturnType<typeof within> {
  const find = () =>
    document.querySelector<HTMLElement>(`[data-property="${property}"]`);
  for (const header of document.querySelectorAll<HTMLElement>(
    '[data-section] [data-slot="accordion-trigger"][aria-expanded="false"]'
  )) {
    if (find() !== null) break;
    fireEvent.click(header);
  }
  const found = find();
  if (found === null) throw new Error(`no row for ${property}`);
  return within(found);
}

describe("the Content tab's typed fields", () => {
  it("writes a text field's every keystroke before blur, as one undo step", () => {
    mount();
    const field = screen.getByLabelText("Title");
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "New");
    expect(card().props.title).toBe("New");
    expect(editor().undoDepth).toBe(1);

    fireEvent.blur(field);
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(card().props.title).toBe("Old title");
    expect((field as HTMLInputElement).value).toBe("Old title");
  });

  it("puts the old text back on Escape, on the canvas too, and records nothing", () => {
    mount();
    const field = screen.getByLabelText("Title") as HTMLInputElement;
    typeInto(field, " half typed", "Old title");
    expect(card().props.title).toBe("Old title half typed");

    // Escape in another field is that field's, and leaves this run alone.
    const other = screen.getByLabelText("Summary");
    expect(escapeFieldEdit(other)).not.toBe("put-back");
    expect(card().props.title).toBe("Old title half typed");

    // What the keyboard layer asks of the field Escape is pressed in.
    let outcome: string | undefined;
    act(() => {
      outcome = escapeFieldEdit(field);
    });
    expect(outcome).toBe("put-back");
    expect(card().props.title).toBe("Old title");
    expect(field.value).toBe("Old title");
    expect(editor().canUndo).toBe(false);
    // The next Escape leaves the field, as for any field.
    expect(escapeFieldEdit(field)).toBe("leave-field");
  });

  it("shows what the canvas holds when Escape can no longer take the run back", () => {
    mount();
    const field = screen.getByLabelText("Title") as HTMLInputElement;
    typeInto(field, " half typed", "Old title");
    // Another edit lands first, so the run's step is no longer the newest and
    // Escape cannot withdraw it: the text typed stays on the canvas.
    act(() => {
      editor().apply({
        kind: "update",
        id: "card",
        patch: { props: { ...card().props, summary: "Other words" } },
      });
    });
    act(() => {
      escapeFieldEdit(field);
    });
    expect(card().props.title).toBe("Old title half typed");
    expect(field.value).toBe("Old title half typed");
  });

  it("puts a Style value back on Escape, as it was before the edit", () => {
    mount();
    openStyle();
    const field = row("minHeight").getByLabelText(
      "Min height"
    ) as HTMLInputElement;
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "24");
    expect(styleOf("minHeight")).toBe("24px");
    act(() => {
      escapeFieldEdit(field);
    });
    expect(styleOf("minHeight")).toBe("8px");
    expect(editor().canUndo).toBe(false);
  });

  it("is the control: a second edit after blur is a step of its own", () => {
    mount();
    const field = screen.getByLabelText("Title");
    typeInto(field, "!", "Old title");
    fireEvent.blur(field);
    typeInto(field, "?", "Old title!");
    fireEvent.blur(field);
    expect(card().props.title).toBe("Old title!?");
    expect(editor().undoDepth).toBe(2);
  });

  it("ends the step on Enter", () => {
    mount();
    const field = screen.getByLabelText("Title");
    typeInto(field, "!", "Old title");
    fireEvent.keyDown(field, { key: "Enter" });
    typeInto(field, "?", "Old title!");
    expect(editor().undoDepth).toBe(2);
  });

  it("leaves the Enter that confirms an input method's characters to it", () => {
    mount();
    const field = screen.getByLabelText("Title");
    typeInto(field, "!", "Old title");
    // The keydown that picks a candidate while composing is the IME's: it
    // must not end the step, nor be kept from the IME.
    const composing = fireEvent.keyDown(field, {
      key: "Enter",
      isComposing: true,
    });
    expect(composing).toBe(true);
    typeInto(field, "?", "Old title!");
    expect(editor().undoDepth).toBe(1);
  });

  it("leaves a Style field's composing Enter to the input method too", () => {
    mount();
    openStyle();
    const field = row("maxWidth").getByLabelText(
      "Max width"
    ) as HTMLInputElement;
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "2");
    expect(fireEvent.keyDown(field, { key: "Enter", isComposing: true })).toBe(
      true
    );
    typeInto(field, "0", "2");
    expect(styleOf("maxWidth")).toBe("20px");
    expect(editor().undoDepth).toBe(1);
  });

  it("writes a textarea as it is typed", () => {
    mount();
    const field = screen.getByLabelText("Summary");
    typeInto(field, " more", "Old summary");
    expect(card().props.summary).toBe("Old summary more");
    expect(editor().undoDepth).toBe(1);
  });

  it("writes a number as it is typed and keeps the last one while it is not a number", () => {
    mount();
    const field = screen.getByLabelText("Count") as HTMLInputElement;
    typeInto(field, "2", "1");
    expect(card().props.count).toBe(12);
    // Emptied on the way to the next number: the canvas keeps 12.
    fireEvent.change(field, { target: { value: "" } });
    expect(card().props.count).toBe(12);
    expect(field.value).toBe("");
    // Left while it is not a number: the field shows the last one again.
    fireEvent.blur(field);
    expect(field.value).toBe("12");
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(card().props.count).toBe(3);
  });
});

describe("the Style tab's typed fields", () => {
  it("writes a length before blur, and keeps the last valid one while a unit is typed", () => {
    mount();
    openStyle();
    const field = row("minHeight").getByLabelText(
      "Min height"
    ) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "24");
    expect(styleOf("minHeight")).toBe("24px");
    // The field shows what was typed, not the stored spelling.
    expect(field.value).toBe("24");

    typeInto(field, "p", "24");
    // Not a length yet: the canvas keeps 24px, and the field says why.
    expect(styleOf("minHeight")).toBe("24px");
    expect(field.value).toBe("24p");
    expect(field.getAttribute("aria-invalid")).toBe("true");

    typeInto(field, "x", "24p");
    expect(styleOf("minHeight")).toBe("24px");
    expect(field.getAttribute("aria-invalid")).toBeNull();

    fireEvent.blur(field);
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("minHeight")).toBe("8px");
  });

  it("keeps the previous colour while half a hex colour is typed", () => {
    mount();
    openStyle();
    row("color");
    const field = document.querySelector<HTMLInputElement>(
      '[data-property="color"] input'
    );
    if (field === null) throw new Error("no colour field");
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "#ff");
    expect(styleOf("color")).toBe("#0000ff");
    typeInto(field, "0000", "#ff");
    expect(styleOf("color")).toBe("#ff0000");
    fireEvent.blur(field);
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("color")).toBe("#0000ff");
  });

  it("never applies a colour name on its way to a longer name", () => {
    // "yellow" is a colour, and "yellow 500" (a saved colour's name, or a
    // slip) is not: written as typed, the canvas turned yellow, and leaving
    // the field kept "yellow " while the field said "not a color".
    mount();
    openStyle();
    const field = colourField();
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "yellow");
    expect(styleOf("color")).toBe("#0000ff");
    typeInto(field, " 500", "yellow");
    expect(styleOf("color")).toBe("#0000ff");
    fireEvent.blur(field);
    expect(styleOf("color")).toBe("#0000ff");
    expect(editor().undoDepth).toBe(0);
    // The typed text stays, for the author to correct.
    expect(field.value).toBe("yellow 500");
  });

  it("writes a colour typed by name when the edit ends, on Enter or blur", () => {
    mount();
    openStyle();
    const field = colourField();
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "red");
    expect(styleOf("color")).toBe("#0000ff");
    fireEvent.keyDown(field, { key: "Enter" });
    expect(styleOf("color")).toBe("red");
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "green");
    fireEvent.blur(field);
    expect(styleOf("color")).toBe("green");
  });

  it("puts the colour from before back when the edit ends on text that is no colour", () => {
    // A whole hex colour is drawn as it is typed. One more key makes text
    // that is not a colour, and leaving there kept the hex on the canvas,
    // and in the save, under a field saying it is not a colour.
    mount();
    openStyle();
    const field = colourField();
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "#ff0000");
    expect(styleOf("color")).toBe("#ff0000");
    typeInto(field, "x", "#ff0000");
    fireEvent.blur(field);
    expect(styleOf("color")).toBe("#0000ff");
    expect(editor().undoDepth).toBe(0);
    expect(field.value).toBe("#ff0000x");
    // And its refusal, which the colour going back must not clear.
    expect(field.getAttribute("aria-invalid")).toBe("true");
  });

  it("writes a colour name still being typed when the page is saved from the field", () => {
    // Not in the page while it is typed, so the page counts it as unsaved
    // work, and a save made with focus still in the field writes it first.
    mount();
    openStyle();
    const field = colourField();
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "red");
    expect(styleOf("color")).toBe("#0000ff");
    act(() => finishFieldEdit());
    expect(styleOf("color")).toBe("red");
  });

  it("keeps a unit picked straight after typing in the same undo step", () => {
    mount();
    openStyle();
    const field = row("maxWidth").getByLabelText(
      "Max width"
    ) as HTMLInputElement;
    const unit = row("maxWidth").getByLabelText("Unit for Max width");
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "20");
    expect(styleOf("maxWidth")).toBe("20px");
    // Focus moves from the field to its unit menu, and rem is picked.
    fireEvent.blur(field, { relatedTarget: unit });
    fireEvent.click(unit);
    fireEvent.click(screen.getByRole("option", { name: "rem" }));
    expect(styleOf("maxWidth")).toBe("20rem");
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("maxWidth")).toBe("12px");
  });

  it("shows the stored unit beside the number again once Escape puts it back", () => {
    mount();
    openStyle();
    const field = row("maxWidth").getByLabelText(
      "Max width"
    ) as HTMLInputElement;
    act(() => field.focus());
    fireEvent.change(field, { target: { value: "" } });
    typeInto(field, "20");
    expect(styleOf("maxWidth")).toBe("20px");
    act(() => {
      escapeFieldEdit(field);
    });
    expect(styleOf("maxWidth")).toBe("12px");
    // "12" beside a "px" suffix, as before the edit, not "12px" alone.
    expect(field.value).toBe("12");
    expect(
      row("maxWidth").getByLabelText("Unit for Max width").textContent
    ).toBe("px");
    expect(document.activeElement).toBe(field);
  });

  it("writes a line height as it is typed, a number or a length", () => {
    mount();
    openStyle();
    const field = row("lineHeight").getByLabelText(
      "Line height"
    ) as HTMLInputElement;
    typeInto(field, "1.8");
    expect(styleOf("lineHeight")).toBe(1.8);
    typeInto(field, "p", "1.8");
    // "1.8p" is neither: the canvas keeps 1.8.
    expect(styleOf("lineHeight")).toBe(1.8);
    typeInto(field, "x", "1.8p");
    expect(styleOf("lineHeight")).toBe("1.8px");
    fireEvent.blur(field);
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("lineHeight")).toBeUndefined();
  });
});

describe("the Style tab's drags", () => {
  /**
   * The frames asked for and not yet drawn, by id, run by `frame()`. Ids are
   * never reused, so a frame cancelled after an earlier `frame()` drew its
   * batch cancels nothing rather than a frame asked for since.
   */
  let frames = new Map<number, FrameRequestCallback>();
  let lastFrame = 0;
  function frame(): void {
    const due = [...frames.values()];
    frames = new Map();
    act(() => {
      for (const draw of due) draw(0);
    });
  }
  beforeEach(() => {
    frames = new Map();
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
      lastFrame += 1;
      frames.set(lastFrame, draw);
      return lastFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      frames.delete(id);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A pointer event carrying the fields the gesture and React read. */
  function pointer(type: string, clientX: number): Event {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      pointerId: 1,
      button: 0,
      clientX,
      clientY: 0,
      pointerType: "mouse",
      shiftKey: false,
      altKey: false,
    });
    return event;
  }

  /** Press on Min height's label, and move to `x` from the press. */
  function pressAndMove(...xs: number[]): HTMLInputElement {
    mount();
    openStyle();
    const field = row("minHeight").getByLabelText(
      "Min height"
    ) as HTMLInputElement;
    const label = document.querySelector(`label[for="${field.id}"]`);
    if (!(label instanceof HTMLElement)) throw new Error("no label");
    act(() => {
      label.dispatchEvent(pointer("pointerdown", 100));
    });
    for (const x of xs) {
      act(() => {
        document.dispatchEvent(pointer("pointermove", 100 + x));
      });
    }
    return field;
  }

  it("moves the canvas as a label is dragged, and the drag is one undo step", () => {
    pressAndMove(10);
    frame();
    expect(styleOf("minHeight")).toBe("18px");
    act(() => {
      document.dispatchEvent(pointer("pointermove", 120));
    });
    frame();
    expect(styleOf("minHeight")).toBe("28px");

    act(() => {
      document.dispatchEvent(pointer("pointerup", 125));
    });
    expect(styleOf("minHeight")).toBe("33px");
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("minHeight")).toBe("8px");
  });

  it("moves the canvas as the line height's label is dragged", () => {
    mount();
    openStyle();
    const field = row("lineHeight").getByLabelText(
      "Line height"
    ) as HTMLInputElement;
    typeInto(field, "1.5");
    fireEvent.blur(field);
    const label = document.querySelector(`label[for="${field.id}"]`);
    if (!(label instanceof HTMLElement)) throw new Error("no label");
    act(() => {
      label.dispatchEvent(pointer("pointerdown", 100));
    });
    act(() => {
      document.dispatchEvent(pointer("pointermove", 110));
    });
    frame();
    const dragged = styleOf("lineHeight");
    expect(dragged).not.toBe(1.5);
    expect(dragged).toBe(Number(field.value));

    act(() => {
      document.dispatchEvent(pointer("pointerup", 110));
    });
    // The typed value is one step, and the drag one more.
    expect(editor().undoDepth).toBe(2);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("lineHeight")).toBe(1.5);
  });

  it("moves the canvas as the opacity slider moves, as one undo step", () => {
    mount();
    openStyle();
    row("opacity");
    const thumb = screen.getByRole("slider", { name: "Opacity slider" });
    // The slider's root: the nearest element with an orientation above the
    // thumb, which carries one itself (the panel's tabs carry one too).
    const track =
      thumb.parentElement?.closest<HTMLElement>("[data-orientation]");
    if (track === null || track === undefined) throw new Error("no slider");
    // The track is 100px wide from the left edge, so x is the percent; the
    // pointer is captured, as a real press captures it.
    track.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 100,
        width: 100,
        top: 0,
        bottom: 10,
        height: 10,
      }) as DOMRect;
    const captured = Element.prototype as unknown as Record<string, unknown>;
    captured.setPointerCapture = () => {};
    captured.releasePointerCapture = () => {};
    captured.hasPointerCapture = () => true;

    act(() => {
      track.dispatchEvent(pointer("pointerdown", 40));
    });
    frame();
    expect(styleOf("opacity")).toBe(0.4);
    act(() => {
      track.dispatchEvent(pointer("pointermove", 30));
    });
    frame();
    expect(styleOf("opacity")).toBe(0.3);
    act(() => {
      track.dispatchEvent(pointer("pointerup", 30));
    });
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("opacity")).toBeUndefined();
  });

  /**
   * A shadow layer's slider in the Effects section, its track 100px wide
   * from the left edge and its pointer captured, as a real press captures it.
   */
  function shadowSlider(name: string): HTMLElement {
    const thumb: HTMLElement = row("boxShadow").getByRole("slider", { name });
    const track =
      thumb.parentElement?.closest<HTMLElement>("[data-orientation]");
    if (track === null || track === undefined) throw new Error("no slider");
    track.getBoundingClientRect = () =>
      ({
        left: 0,
        right: 100,
        width: 100,
        top: 0,
        bottom: 10,
        height: 10,
      }) as DOMRect;
    const captured = Element.prototype as unknown as Record<string, unknown>;
    captured.setPointerCapture = () => {};
    captured.releasePointerCapture = () => {};
    captured.hasPointerCapture = () => true;
    return track;
  }

  /** The card's shadow with one new layer added, as "+ Add layer" adds it. */
  function withShadowLayer(): string {
    mount();
    openStyle();
    fireEvent.click(
      row("boxShadow").getByRole("button", { name: "+ Add layer" })
    );
    const added = styleOf("boxShadow");
    if (typeof added !== "string") throw new Error("no layer added");
    expect(editor().undoDepth).toBe(1);
    return added;
  }

  it("moves the canvas as a shadow's Blur slider moves, as one undo step", () => {
    const added = withShadowLayer();
    // Blur reaches 0 to 128px, so x on the 100px track is x * 1.28px.
    const track = shadowSlider("Blur slider");
    act(() => {
      track.dispatchEvent(pointer("pointerdown", 50));
    });
    frame();
    expect(styleOf("boxShadow")).toContain(" 64px ");
    act(() => {
      track.dispatchEvent(pointer("pointermove", 25));
    });
    frame();
    // Drawn before it is let go of.
    expect(styleOf("boxShadow")).toContain(" 32px ");
    act(() => {
      track.dispatchEvent(pointer("pointerup", 25));
    });
    expect(styleOf("boxShadow")).toContain(" 32px ");
    // The layer added is one step, and the whole drag one more.
    expect(editor().undoDepth).toBe(2);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("boxShadow")).toBe(added);
  });

  it("moves the canvas as a shadow colour's opacity slider moves, as one undo step", () => {
    const added = withShadowLayer();
    const track = shadowSlider("Opacity of layer 1's color");
    act(() => {
      track.dispatchEvent(pointer("pointerdown", 40));
    });
    frame();
    const first = styleOf("boxShadow");
    expect(first).not.toBe(added);
    act(() => {
      track.dispatchEvent(pointer("pointermove", 30));
    });
    frame();
    const second = styleOf("boxShadow");
    expect(second).not.toBe(first);
    act(() => {
      track.dispatchEvent(pointer("pointerup", 30));
    });
    expect(styleOf("boxShadow")).toBe(second);
    expect(editor().undoDepth).toBe(2);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("boxShadow")).toBe(added);
  });

  it("writes the last place of a shadow drag let go of before its frame, in the same step", () => {
    const added = withShadowLayer();
    const track = shadowSlider("Blur slider");
    act(() => {
      track.dispatchEvent(pointer("pointerdown", 50));
    });
    frame();
    act(() => {
      track.dispatchEvent(pointer("pointermove", 75));
    });
    // Let go before the frame the move waits for.
    act(() => {
      track.dispatchEvent(pointer("pointerup", 75));
    });
    expect(styleOf("boxShadow")).toContain(" 96px ");
    expect(editor().undoDepth).toBe(2);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("boxShadow")).toBe(added);
  });

  it("puts the shadow back when a slider's pointer is cancelled mid-drag, and records nothing", () => {
    const added = withShadowLayer();
    const track = shadowSlider("Blur slider");
    act(() => {
      track.dispatchEvent(pointer("pointerdown", 50));
    });
    frame();
    expect(styleOf("boxShadow")).toContain(" 64px ");
    act(() => {
      track.dispatchEvent(pointer("pointercancel", 50));
    });
    expect(styleOf("boxShadow")).toBe(added);
    expect(editor().undoDepth).toBe(1);
  });

  it("writes a key's step on a shadow slider at once, as an undo step of its own", () => {
    withShadowLayer();
    const thumb: HTMLElement = row("boxShadow").getByRole("slider", {
      name: "Blur slider",
    });
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    // No frame waited for: a key is no drag.
    expect(styleOf("boxShadow")).toContain(" 13px ");
    expect(editor().undoDepth).toBe(2);
    fireEvent.keyDown(thumb, { key: "ArrowRight" });
    expect(styleOf("boxShadow")).toContain(" 14px ");
    expect(editor().undoDepth).toBe(3);
  });

  it("moves the canvas as the colour picker is moved, and the gesture is one undo step", () => {
    mount();
    openStyle();
    row("color");
    fireEvent.click(screen.getByRole("button", { name: /^Color for / }));
    const custom = screen.queryByRole("button", { name: "Custom color…" });
    if (custom?.getAttribute("aria-expanded") === "false") {
      fireEvent.click(custom);
    }
    // The surface's arrow keys move it as a drag does, one report a move.
    const surface = screen.getByRole("application", {
      name: /Saturation and brightness/,
    });
    fireEvent.keyDown(surface, { key: "ArrowLeft" });
    frame();
    const first = styleOf("color");
    expect(first).not.toBe("#0000ff");
    fireEvent.keyDown(surface, { key: "ArrowLeft" });
    frame();
    expect(styleOf("color")).not.toBe(first);

    // Closing the picker ends the gesture: one step, undone whole.
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("color")).toBe("#0000ff");
  });

  it("finishes a picker gesture in its one undo step when the field goes away mid-gesture", () => {
    mount();
    openStyle();
    row("color");
    fireEvent.click(screen.getByRole("button", { name: /^Color for / }));
    const custom = screen.queryByRole("button", { name: "Custom color…" });
    if (custom?.getAttribute("aria-expanded") === "false") {
      fireEvent.click(custom);
    }
    const surface = screen.getByRole("application", {
      name: /Saturation and brightness/,
    });
    fireEvent.keyDown(surface, { key: "ArrowLeft" });
    frame();
    const first = styleOf("color");
    expect(first).not.toBe("#0000ff");
    // A second move, still waiting for its frame when the field goes, as it
    // does when another block is selected in the canvas.
    fireEvent.keyDown(surface, { key: "ArrowLeft" });
    act(() => editor().select(null));
    expect(styleOf("color")).not.toBe(first);

    // The move written on the way out joins the gesture: one Undo takes the
    // whole of it back, to the colour from before.
    expect(editor().undoDepth).toBe(1);
    act(() => {
      void editor().undo();
    });
    expect(styleOf("color")).toBe("#0000ff");
  });

  it("puts the canvas back on Escape mid-drag, and records nothing", () => {
    const field = pressAndMove(10);
    frame();
    expect(styleOf("minHeight")).toBe("18px");
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", cancelable: true })
      );
    });
    expect(styleOf("minHeight")).toBe("8px");
    expect(editor().undoDepth).toBe(0);
    expect(field.value).toBe("8");
  });
});
