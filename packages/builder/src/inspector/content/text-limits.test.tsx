// @vitest-environment jsdom

/**
 * A block's short texts held to the limits the block declares, as an author
 * meets them in the Content tab: a Form's Button text (200), a field's Label
 * and Options (500), the After sending message (1,000), a Button's Label
 * (200) and an Icon's Screen reader label (200).
 *
 * Each field counts from 80% of its limit, in characters as people see
 * them; past it the text stays whole, the field says why it is refused and
 * nothing is cut. A button's words too long for one line on the narrowest
 * screen bring advice, never a refusal.
 *
 * @module text-limits.test
 */
import {
  clearBlocks,
  hasBlock,
  registerBlocks,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { button, form, icon } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

import { actionLabelWraps } from "./text-limit";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

/** A page holding one `block` with `props`, and an editor recording its writes. */
function mount(block: AnyBlockDefinition, props: Record<string, unknown>) {
  if (!hasBlock(block.name)) {
    registerBlocks([block] as never, { source: "text-limits-test" });
  }
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "b",
        type: block.name,
        version: block.version,
        props,
      } as BlockNode,
    ],
  } as BlockDocument;
  const editor = {
    document,
    selectedId: "b",
    selection: { ids: ["b"], primary: "b" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
  render(<InspectorPanel editor={editor} />);
  return editor;
}

/** The props the editor was last asked to write. */
function written(editor: {
  apply: ReturnType<typeof vi.fn>;
}): Record<string, unknown> {
  const op = editor.apply.mock.calls.at(-1)?.[0] as {
    patch: { props: Record<string, unknown> };
  };
  return op.patch.props;
}

/** Unfold the panel's section named `name`, as an author does. */
function unfold(name: string): void {
  const trigger = screen
    .getAllByRole("button", { name: new RegExp(`^${name}`) })
    .find(each => each.getAttribute("aria-expanded") === "false");
  if (trigger !== undefined) fireEvent.click(trigger);
}

/** `count` letters. */
const letters = (count: number): string => "a".repeat(count);

/** What describes `field` to a screen reader, as one text. */
function description(field: HTMLElement): string {
  return (field.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(id => id !== "")
    .map(id => document.getElementById(id)?.textContent ?? "")
    .join(" | ");
}

/** A form's props with `patch` over its defaults. */
const formProps = (
  patch: Record<string, unknown>
): Record<string, unknown> => ({
  ...(form.defaultProps as Record<string, unknown>),
  ...patch,
});

describe("a Form's Button text, up to 200 characters", () => {
  it("counts nothing below 160, and what is left from 160", () => {
    mount(form, formProps({ submitText: letters(159) }));
    const field = screen.getByLabelText("Button text");
    expect(screen.queryByText(/characters? left/)).toBeNull();
    fireEvent.change(field, { target: { value: letters(160) } });
    expect(screen.getByText("40 characters left")).toBeDefined();
    expect(description(field)).toContain("40 characters left");
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("keeps a text past 200 whole, saying why it is refused", () => {
    const editor = mount(form, formProps({ submitText: "Send" }));
    const field = screen.getByLabelText("Button text");
    fireEvent.change(field, { target: { value: letters(210) } });
    // Nothing is cut: the field and the page hold all 210.
    expect((field as HTMLInputElement).value).toHaveLength(210);
    expect(written(editor).submitText).toBe(letters(210));
    expect(screen.getByText("10 characters over the limit")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe(
      "Button text must be 200 characters or less."
    );
    expect(field.getAttribute("aria-invalid")).toBe("true");
    // Ten deleted, the refusal goes.
    fireEvent.change(field, { target: { value: letters(200) } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("0 characters left")).toBeDefined();
  });

  it("counts an Urdu letter with its marks and an emoji as one each", () => {
    // 160 characters as people see them, over 400 UTF-16 units.
    const urdu = "بِّ"; // a letter, a kasra and a shadda: one character
    const family = "👨‍👩‍👧"; // eleven units: one character
    const text = `${urdu.repeat(80)}${family.repeat(80)}`;
    expect(text.length).toBeGreaterThan(400);
    mount(form, formProps({ submitText: text }));
    expect(screen.getByText("40 characters left")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("waits while an input method composes a character", () => {
    mount(form, formProps({ submitText: letters(150) }));
    const field = screen.getByLabelText("Button text");
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: letters(205) } });
    expect(screen.queryByText(/characters? (left|over)/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.compositionEnd(field);
    expect(screen.getByText("5 characters over the limit")).toBeDefined();
  });

  it("keeps a shown count still while a composition is under way", () => {
    mount(form, formProps({ submitText: letters(170) }));
    const field = screen.getByLabelText("Button text");
    expect(screen.getByText("30 characters left")).toBeDefined();
    fireEvent.compositionStart(field);
    fireEvent.change(field, { target: { value: letters(171) } });
    expect(screen.getByText("30 characters left")).toBeDefined();
    fireEvent.compositionEnd(field);
    expect(screen.getByText("29 characters left")).toBeDefined();
  });

  it("advises a shorter label once it would wrap on the narrowest screen, refusing nothing", () => {
    const editor = mount(form, formProps({ submitText: "Send" }));
    const field = screen.getByLabelText("Button text");
    const advice =
      "Consider a shorter action label. Put extra details beside the button.";
    expect(screen.queryByText(advice)).toBeNull();
    const long =
      "Send your message to our service team today, we reply within a day";
    fireEvent.change(field, { target: { value: long } });
    expect(screen.getByText(advice)).toBeDefined();
    expect(description(field)).toContain(advice);
    // Advice, not a refusal: written, with nothing said to be wrong.
    expect(written(editor).submitText).toBe(long);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });
});

describe("a Form field's Label and Options, up to 500 characters", () => {
  it("counts a Label from 400 and refuses it past 500, keeping it whole", () => {
    const editor = mount(form, formProps({}));
    unfold("Fields");
    fireEvent.click(screen.getByRole("button", { name: /^Message/ }));
    const label = screen.getByLabelText("Label");
    fireEvent.change(label, { target: { value: letters(399) } });
    expect(screen.queryByText(/characters? left/)).toBeNull();
    fireEvent.change(label, { target: { value: letters(400) } });
    expect(screen.getByText("100 characters left")).toBeDefined();
    fireEvent.change(label, { target: { value: letters(510) } });
    expect(screen.getByText("10 characters over the limit")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe(
      "Label must be 500 characters or less."
    );
    expect(label.getAttribute("aria-invalid")).toBe("true");
    fireEvent.blur(label);
    expect(
      (written(editor).fields as { label?: string }[])[2]?.label
    ).toHaveLength(510);
  });

  it("counts each Option from 400 and refuses it past 500", () => {
    mount(
      form,
      formProps({
        fields: [
          { label: "Size", type: "select", options: ["Small", letters(450)] },
        ],
      })
    );
    unfold("Fields");
    fireEvent.click(screen.getByRole("button", { name: /^Size/ }));
    const second = screen.getByLabelText("Option 2");
    expect(description(second)).toBe("50 characters left");
    expect(
      screen.getByLabelText("Option 1").getAttribute("aria-describedby")
    ).toBeNull();
    fireEvent.change(second, { target: { value: letters(501) } });
    expect(screen.getByRole("alert").textContent).toBe(
      "Option 2 must be 500 characters or less."
    );
    expect((second as HTMLInputElement).value).toHaveLength(501);
  });
});

describe("a Form's After sending message, up to 1,000 characters", () => {
  it("counts from 800 and refuses it past 1,000", () => {
    mount(form, formProps({ message: letters(799) }));
    unfold("After sending");
    const message = screen.getByLabelText("Message");
    expect(screen.queryByText(/characters? left/)).toBeNull();
    fireEvent.change(message, { target: { value: letters(800) } });
    expect(screen.getByText("200 characters left")).toBeDefined();
    fireEvent.change(message, { target: { value: letters(1001) } });
    expect(screen.getByRole("alert").textContent).toBe(
      "Message must be 1,000 characters or less."
    );
  });
});

describe("a Button's Label, up to 200 characters", () => {
  it("counts from 160, refuses past 200 and advises a shorter one", () => {
    mount(button, { label: letters(160) });
    const field = screen.getByLabelText("Label");
    expect(screen.getByText("40 characters left")).toBeDefined();
    expect(
      screen.getByText(
        "Consider a shorter action label. Put extra details beside the button."
      )
    ).toBeDefined();
    fireEvent.change(field, { target: { value: letters(201) } });
    expect(screen.getByRole("alert").textContent).toBe(
      "Label must be 200 characters or less."
    );
  });
});

describe("an Icon's Screen reader label, up to 200 characters", () => {
  it("counts from 160 and refuses past 200, with no button advice", () => {
    // A named icon, the one that has a label to read out.
    mount(icon, {
      icon: "lucide:star",
      label: letters(159),
      decorative: false,
    });
    const field = screen.getByLabelText("Screen reader label");
    expect(screen.queryByText(/characters? left/)).toBeNull();
    fireEvent.change(field, { target: { value: letters(201) } });
    expect(screen.getByText("1 character over the limit")).toBeDefined();
    expect(screen.getByRole("alert").textContent).toBe(
      "Screen reader label must be 200 characters or less."
    );
    expect(screen.queryByText(/Consider a shorter action label/)).toBeNull();
  });
});

describe("whether a button's words wrap on the narrowest screen", () => {
  it("fits a short label on one line, in any script", () => {
    expect(actionLabelWraps("Send")).toBe(false);
    expect(actionLabelWraps("Send your message")).toBe(false);
    expect(actionLabelWraps("پیغام بھیجیں")).toBe(false);
    expect(actionLabelWraps("送信する")).toBe(false);
  });

  it("wraps a sentence, and wide characters sooner than narrow ones", () => {
    expect(actionLabelWraps("Subscribe to our monthly newsletter")).toBe(true);
    // Twenty Chinese characters are wider than twenty Latin letters.
    expect(actionLabelWraps(letters(20))).toBe(false);
    expect(actionLabelWraps("送".repeat(20))).toBe(true);
  });
});
