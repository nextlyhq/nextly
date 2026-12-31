// @vitest-environment jsdom

/**
 * Keys typed into a rich-text field while its editor is still loading.
 *
 * The field is not editable until the shared editor attaches, so the keys it
 * is given before then are kept by the field itself and handed to the editor
 * with the stored passage once it attaches: every key, in order, where the
 * attached editor puts the caret (the end, as no click offset is passed).
 *
 * - Twenty keys typed at once before the editor arrives are all stored, in
 *   order, for a one-paragraph value and a whole passage alike.
 * - Backspace takes back a typed key; Enter starts a new line; keys with a
 *   modifier and keys of an input method composing are not taken.
 * - Keys pressed anywhere but the field reach the builder's shortcuts as
 *   before, and the field's own keys do not.
 * - Leaving, or the field going, before the editor arrives writes the typed
 *   keys without it; a write the page refuses keeps them, saying why, for the
 *   editor once the author returns; an editor that will not take the passage
 *   drops them and says why.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";

import {
  isRichTextValue,
  oneParagraphLines,
  toOneParagraph,
  type RichTextValue,
} from "@nextlyhq/blocks-engine";

import type { ContentServices } from "./content-services";
import { RichTextField, withTyped } from "./rich-text-control";

afterEach(() => {
  cleanup();
});

const TWENTY = "abcdefghijklmnopqrst";

/**
 * A loader whose editor arrives only when the test says so. Its session reads
 * back the passage it was attached with, as an editor nobody has typed in
 * since does.
 */
function slowEditor(attachAs: "attached" | "held" = "attached"): {
  load: NonNullable<ContentServices["loadRichTextEditor"]>;
  arrive: () => void;
  attach: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
} {
  let arrive: () => void = () => {};
  const arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  const focus = vi.fn();
  const attach = vi.fn((_element: HTMLElement, value: unknown) =>
    attachAs === "held"
      ? { status: "refused", reason: "held" }
      : {
          status: "attached",
          session: {
            focus,
            read: () => value,
            detach: vi.fn(),
            hold: vi.fn(),
          },
        }
  );
  const load = vi.fn(async () => {
    await arrived;
    return { attach };
  }) as unknown as NonNullable<ContentServices["loadRichTextEditor"]>;
  return { load, arrive, attach, focus };
}

function mount(
  props: {
    value?: unknown;
    oneParagraph?: boolean;
    onCommit?: (value: unknown) => undefined | null;
  },
  load: NonNullable<ContentServices["loadRichTextEditor"]>
) {
  const onCommit = vi.fn(props.onCommit ?? (() => undefined));
  const view = render(
    <>
      <p id="words-label">Words</p>
      <RichTextField
        id="words"
        labelledBy="words-label"
        value={props.value}
        disabled={false}
        onCommit={onCommit}
        services={{ loadRichTextEditor: load }}
        oneParagraph={props.oneParagraph ?? true}
      />
      <button type="button">Elsewhere</button>
    </>
  );
  const field = screen.getByRole("textbox", { name: "Words" });
  return { field, onCommit, view };
}

/** Every key of `text`, pressed on `target` at once, as a fast typist does. */
function typeAtOnce(target: HTMLElement, text: string): void {
  for (const key of text) fireEvent.keyDown(target, { key });
}

/** The one-paragraph value's words, each line break a new line. */
function linesOf(value: unknown): string {
  return oneParagraphLines(value);
}

/** The value of the editor's first (and only) attachment. */
function attachedValue(attach: ReturnType<typeof vi.fn>): unknown {
  expect(attach).toHaveBeenCalledTimes(1);
  return attach.mock.calls[0]?.[1];
}

describe("keys typed into a rich-text field while its editor loads", () => {
  it("keeps twenty keys typed at once before the editor attaches, in order, and stores them", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field, onCommit } = mount({ value: undefined }, load);
    fireEvent.focus(field);
    typeAtOnce(field, TWENTY);
    // Still loading: not editable yet, and saying so.
    expect(field.getAttribute("contenteditable")).not.toBe("true");
    expect(field.getAttribute("aria-busy")).toBe("true");
    // The keys are shown as they land, so the author sees them taken.
    expect(field.textContent).toBe(TWENTY);

    await act(async () => {
      arrive();
    });

    expect(linesOf(attachedValue(attach))).toBe(TWENTY);
    // A one-paragraph value is written as it is typed: these keys too.
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(linesOf(onCommit.mock.calls[0]?.[0])).toBe(TWENTY);
  });

  it("adds the keys after the stored words, where the attached editor puts the caret", async () => {
    const { load, arrive, attach, focus } = slowEditor();
    const { field } = mount({ value: "Harbour " }, load);
    fireEvent.focus(field);
    typeAtOnce(field, "tours");
    await act(async () => {
      arrive();
    });
    expect(linesOf(attachedValue(attach))).toBe("Harbour tours");
    // No click offset is handed to the editor: its caret goes to the end,
    // which is where the kept keys were put.
    expect(focus).toHaveBeenCalledWith();
  });

  it("keeps the stored words' marks, adding the keys after them", async () => {
    const { load, arrive, attach } = slowEditor();
    const bold: RichTextValue = {
      root: {
        type: "root",
        children: [
          {
            type: "paragraph",
            children: [{ type: "text", text: "Bold", format: 1 }],
          },
        ],
      },
    };
    const { field } = mount({ value: bold }, load);
    fireEvent.focus(field);
    typeAtOnce(field, " words");
    await act(async () => {
      arrive();
    });
    const value = attachedValue(attach);
    expect(isRichTextValue(value)).toBe(true);
    const runs = (value as RichTextValue).root.children[0]?.children ?? [];
    expect(runs[0]).toMatchObject({ type: "text", text: "Bold", format: 1 });
    expect(linesOf(value)).toBe("Bold words");
  });

  it("takes a typed key back on Backspace, and starts a new line on Enter", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field } = mount({ value: undefined }, load);
    fireEvent.focus(field);
    typeAtOnce(field, "abx");
    fireEvent.keyDown(field, { key: "Backspace" });
    fireEvent.keyDown(field, { key: "Enter" });
    typeAtOnce(field, "cd");
    await act(async () => {
      arrive();
    });
    expect(linesOf(attachedValue(attach))).toBe("ab\ncd");
  });

  it("starts a new paragraph on Enter in a whole passage, and writes it when left", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field, onCommit } = mount(
      { value: toOneParagraph("First").value, oneParagraph: false },
      load
    );
    fireEvent.focus(field);
    typeAtOnce(field, " line");
    fireEvent.keyDown(field, { key: "Enter" });
    typeAtOnce(field, "Second");
    await act(async () => {
      arrive();
    });
    const value = attachedValue(attach) as RichTextValue;
    expect(
      value.root.children.map(block =>
        linesOf({ root: { ...value.root, children: [block] } })
      )
    ).toEqual(["First line", "Second"]);
    // A whole passage is written when it is left, as typing in it is.
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("takes no key pressed with a modifier, nor one an input method is composing", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field } = mount({ value: undefined }, load);
    fireEvent.focus(field);
    fireEvent.keyDown(field, { key: "v", ctrlKey: true });
    fireEvent.keyDown(field, { key: "z", metaKey: true });
    fireEvent.keyDown(field, { key: "Process" });
    fireEvent.keyDown(field, { key: "a", isComposing: true });
    fireEvent.keyDown(field, { key: "Tab" });
    typeAtOnce(field, "ok");
    await act(async () => {
      arrive();
    });
    expect(linesOf(attachedValue(attach))).toBe("ok");
  });

  it("leaves keys pressed elsewhere to the builder's shortcuts, and keeps its own from them", async () => {
    const { load, arrive } = slowEditor();
    const { field } = mount({ value: undefined }, load);
    const shortcuts = vi.fn();
    document.addEventListener("keydown", shortcuts);
    try {
      fireEvent.focus(field);
      // Elsewhere: the shortcut sees it, and the field keeps nothing.
      fireEvent.keyDown(screen.getByRole("button", { name: "Elsewhere" }), {
        key: "d",
      });
      expect(shortcuts).toHaveBeenCalledTimes(1);
      expect(field.textContent).toBe("");
      // In the field: taken, and never seen as a shortcut.
      fireEvent.keyDown(field, { key: "d" });
      expect(shortcuts).toHaveBeenCalledTimes(1);
      expect(field.textContent).toBe("d");
      await act(async () => {
        arrive();
      });
      // Attached, the editor owns the keys: the field takes none of them.
      expect(fireEvent.keyDown(field, { key: "e" })).toBe(true);
      expect(shortcuts).toHaveBeenCalledTimes(2);
    } finally {
      document.removeEventListener("keydown", shortcuts);
    }
  });

  it("writes the typed keys when the author leaves before the editor arrives", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field, onCommit } = mount({ value: "Stored " }, load);
    fireEvent.focus(field);
    typeAtOnce(field, "words");
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(linesOf(onCommit.mock.calls[0]?.[0])).toBe("Stored words");
    await act(async () => {
      arrive();
    });
    // Nobody is in the field: the editor is not attached to it.
    expect(attach).not.toHaveBeenCalled();
  });

  it("keeps the typed keys, saying why, when the page refuses the write on leaving, and hands them to the editor", async () => {
    const { load, arrive, attach } = slowEditor();
    const { field, onCommit } = mount(
      { value: "Stored", onCommit: () => null },
      load
    );
    fireEvent.focus(field);
    typeAtOnce(field, " words");
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(linesOf(onCommit.mock.calls[0]?.[0])).toBe("Stored words");
    // Refused: the keys are still shown, and the field says it was not saved.
    expect(field.textContent).toBe("Stored words");
    expect(screen.getByRole("status").textContent ?? "").toMatch(
      /could not be saved/
    );
    // Back in the field, the editor is given the passage with the keys.
    fireEvent.focus(field);
    await act(async () => {
      arrive();
    });
    expect(linesOf(attachedValue(attach))).toBe("Stored words");
  });

  it("writes the typed keys when the field goes before the editor arrives", () => {
    const { load } = slowEditor();
    const { field, onCommit, view } = mount({ value: undefined }, load);
    fireEvent.focus(field);
    typeAtOnce(field, "kept");
    view.unmount();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(linesOf(onCommit.mock.calls[0]?.[0])).toBe("kept");
  });

  it("drops the typed keys, saying why, when the editor is held on the canvas", async () => {
    const { load, arrive } = slowEditor("held");
    const { field, onCommit } = mount({ value: "Stored" }, load);
    fireEvent.focus(field);
    typeAtOnce(field, "lost");
    await act(async () => {
      arrive();
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(field.textContent).toBe("Stored");
    expect(screen.getByRole("status").textContent ?? "").toMatch(
      /being edited on the canvas/
    );
  });

  it("takes no key once the editor refused the field, and writes none on leaving", async () => {
    // Refused because the editor is held on the canvas, protecting words a
    // direct write would replace: the field is not to be typed in at all.
    const { load, arrive } = slowEditor("held");
    const { field, onCommit } = mount({ value: "Stored" }, load);
    fireEvent.focus(field);
    await act(async () => {
      arrive();
    });
    expect(fireEvent.keyDown(field, { key: "x" })).toBe(true);
    expect(field.textContent).toBe("Stored");
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("adds the keys to the passage the page holds when the editor arrives", async () => {
    // An undo or a reset while the editor loaded changed the stored words:
    // the kept keys go after those, not after the words at focus.
    const { load, arrive, attach } = slowEditor();
    const props = {
      id: "words",
      labelledBy: "words-label",
      disabled: false,
      onCommit: vi.fn(() => undefined),
      services: { loadRichTextEditor: load },
      oneParagraph: true,
    };
    const view = render(
      <>
        <p id="words-label">Words</p>
        <RichTextField {...props} value="Before " />
      </>
    );
    const field = screen.getByRole("textbox", { name: "Words" });
    fireEvent.focus(field);
    typeAtOnce(field, "typed");
    view.rerender(
      <>
        <p id="words-label">Words</p>
        <RichTextField {...props} value="After " />
      </>
    );
    await act(async () => {
      arrive();
    });
    expect(linesOf(attachedValue(attach))).toBe("After typed");
  });
});

describe("where kept keys go in a whole passage", () => {
  const text = (words: string) => ({ type: "text", text: words, format: 0 });
  const root = (
    ...children: RichTextValue["root"]["children"]
  ): RichTextValue => ({
    root: { type: "root", children },
  });
  /** The text nodes of `node`, in order, by depth-first walk. */
  const words = (node: { children?: unknown[]; text?: unknown }): string[] =>
    typeof node.text === "string"
      ? [node.text]
      : (node.children ?? []).flatMap(child =>
          words(child as { children?: unknown[]; text?: unknown })
        );

  it("goes to the end of a nested list's last item, as the editor's caret does", () => {
    const nested = root({
      type: "list",
      children: [
        {
          type: "listitem",
          children: [
            text("Outer"),
            {
              type: "list",
              children: [{ type: "listitem", children: [text("Inner")] }],
            },
          ],
        },
      ],
    });
    const next = withTyped(nested, "!", false) as RichTextValue;
    const inner = (
      next.root.children[0]?.children?.[0]?.children?.[1] as {
        children: { children: unknown[] }[];
      }
    ).children[0];
    expect(words(inner)).toEqual(["Inner", "!"]);
    expect(next.root.children).toHaveLength(1);
  });

  it("reaches the end of a passage nested deeper than a call stack goes", () => {
    // Nothing bounds how deep a stored passage nests, so the walk to its end
    // is a loop: a recursive one runs out of stack long before this.
    const depth = 50_000;
    let node: Record<string, unknown> = {
      type: "paragraph",
      children: [{ type: "text", text: "End" }],
    };
    for (let at = 0; at < depth; at += 1) {
      node = { type: "listitem", children: [node] };
    }
    const deep = { root: { type: "root", children: [node] } };
    const next = withTyped(deep, "!", false) as RichTextValue;
    let reached: unknown = next.root.children[0];
    for (let at = 0; at < depth; at += 1) {
      reached = (reached as { children: unknown[] }).children[0];
    }
    expect(
      (reached as { children: { text?: string }[] }).children.map(
        run => run.text
      )
    ).toEqual(["End", "!"]);
  });

  it("goes into a table's last cell rather than after the table", () => {
    const table = root({
      type: "table",
      children: [
        {
          type: "tablerow",
          children: [
            {
              type: "tablecell",
              children: [{ type: "paragraph", children: [text("A")] }],
            },
            {
              type: "tablecell",
              children: [{ type: "paragraph", children: [text("B")] }],
            },
          ],
        },
      ],
    });
    const next = withTyped(table, "!", false) as RichTextValue;
    expect(next.root.children).toHaveLength(1);
    expect(words(next.root.children[0] ?? {})).toEqual(["A", "B", "!"]);
  });

  it("goes after a closing link, not into its words", () => {
    const linked = root({
      type: "paragraph",
      children: [
        text("See "),
        { type: "link", url: "/a", children: [text("this")] },
      ],
    });
    const next = withTyped(linked, "!", false) as RichTextValue;
    const paragraph = next.root.children[0]?.children ?? [];
    expect(paragraph.map(node => node.type)).toEqual(["text", "link", "text"]);
    expect(words(paragraph[1] ?? {})).toEqual(["this"]);
  });
});
