// @vitest-environment jsdom
/**
 * A Text's field in the panel: the shared editor held to one paragraph, its
 * words written as they are typed (so the canvas shows them as they go in,
 * not when the field is left), and a paste that lost formatting said under
 * the field in the words the canvas uses.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TEXT_FORMAT, toOneParagraph } from "@nextlyhq/blocks-engine";

import { heading } from "@nextlyhq/blocks-react/blocks";

import { formatBar } from "../../canvas/format-bar-state";

import { contentControlFor } from "./content-controls";
import type { ContentServices } from "./content-services";
import { RichTextField } from "./rich-text-control";
import type { EditableProp } from "../inspector";
import { typingRunNow } from "../../store/typing-run";

afterEach(() => cleanup());

const one = (...children: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

interface ParagraphOptions {
  paragraph?: {
    restrict: (value: unknown) => { value: unknown; dropped: boolean };
    onChange?: (value: unknown) => void;
    onDropped?: () => void;
  };
}

function editorWith(read: () => unknown) {
  const calls: { value: unknown; options: ParagraphOptions | undefined }[] = [];
  const attach = vi.fn(
    (_element: HTMLElement, value: unknown, options?: ParagraphOptions) => {
      calls.push({ value, options });
      return {
        status: "attached",
        session: { focus: vi.fn(), read, detach: vi.fn(), hold: vi.fn() },
      };
    }
  );
  const services = {
    loadRichTextEditor: vi.fn(async () => ({ attach })),
  } as unknown as ContentServices;
  return { services, calls };
}

async function openField(
  value: unknown,
  onCommit: (value: unknown) => unknown,
  read: () => unknown = () => one()
) {
  const { services, calls } = editorWith(read);
  render(
    <>
      <span id="text-label">Text</span>
      <RichTextField
        id="text"
        labelledBy="text-label"
        value={value}
        disabled={false}
        onCommit={next => onCommit(next) as never}
        services={services}
        oneParagraph
      />
    </>
  );
  const box = screen.getByRole("textbox", { name: "Text" });
  await act(async () => {
    fireEvent.focus(box);
  });
  return { box, calls };
}

describe("a Text's field in the panel", () => {
  it("opens an older string as its words and line breaks, held to one paragraph", async () => {
    const { calls } = await openField("One\nTwo", () => undefined);
    expect(calls[0]?.value).toEqual(
      one(
        { type: "text", text: "One", format: 0 },
        { type: "linebreak" },
        { type: "text", text: "Two", format: 0 }
      )
    );
    expect(calls[0]?.options?.paragraph).toBeDefined();
  });

  it("writes the words as they are typed, each write in one run of typing", async () => {
    const runs: (object | null)[] = [];
    const written: unknown[] = [];
    const { calls } = await openField("", next => {
      runs.push(typingRunNow());
      written.push(next);
    });
    const onChange = calls[0]?.options?.paragraph?.onChange;
    act(() => {
      onChange?.(one({ type: "text", text: "H", format: 0 }));
      onChange?.(one({ type: "text", text: "Hi", format: TEXT_FORMAT.BOLD }));
    });
    expect(written).toHaveLength(2);
    expect(runs[0]).not.toBeNull();
    expect(runs[1]).toBe(runs[0]);
  });

  it("writes what is left restricted, in the same run, when the field is left", async () => {
    const runs: (object | null)[] = [];
    const written: unknown[] = [];
    const { box, calls } = await openField(
      "",
      next => {
        runs.push(typingRunNow());
        written.push(next);
      },
      () => ({
        root: {
          type: "root",
          children: [
            { type: "heading", children: [{ type: "text", text: "Big" }] },
          ],
        },
      })
    );
    act(() => calls[0]?.options?.paragraph?.onChange?.(one()));
    await act(async () => {
      fireEvent.blur(box);
    });
    expect(written.at(-1)).toEqual(
      one({ type: "text", text: "Big", format: 0 })
    );
    expect(runs.at(-1)).toBe(runs[0]);
  });

  it("opens words in a fixed colour with it, and writes them with it once edited", async () => {
    const red = (text: string) =>
      one({ type: "text", text, format: 0, style: "color: #ff0000;" });
    const written: unknown[] = [];
    const { box, calls } = await openField(
      red("Hi"),
      next => written.push(next),
      () => red("Hi there")
    );
    expect(calls[0]?.value).toEqual(red("Hi"));
    await act(async () => {
      fireEvent.blur(box);
    });
    expect(written).toEqual([red("Hi there")]);
  });

  it("says under the field what a paste lost", async () => {
    const { calls } = await openField("", () => undefined);
    act(() => calls[0]?.options?.paragraph?.onDropped?.());
    expect(screen.getByRole("status").textContent).toBe(
      "Text keeps words, bold, italic, links and site colors; use Rich text for headings and lists"
    );
    // While the site allows custom ones, a paste keeps those picked here too.
    act(() => formatBar.setCustomColours(true));
    expect(screen.getByRole("status").textContent).toBe(
      "Text keeps words, bold, italic, links and colors picked in the editor; use Rich text for headings and lists"
    );
    act(() => formatBar.setCustomColours(false));
  });
});

/** The heading's text field, as `core/heading` declares it. */
const HEADING_TEXT = heading.props?.text;

describe("a heading's words in the panel", () => {
  it("are the rich-text field held to one paragraph, so formatted words show and keep their formatting", async () => {
    const { services, calls } = editorWith(() => one());
    const Control = contentControlFor("text");
    if (Control === undefined || HEADING_TEXT === undefined) {
      throw new Error("no text control or heading text field");
    }
    const accented = one(
      { type: "text", text: "Business", format: TEXT_FORMAT.BOLD },
      { type: "text", text: " Growth", format: 0 }
    );
    const prop = {
      name: "text",
      schema: HEADING_TEXT,
      value: accented,
      supported: true,
      options: [],
      offered: true,
    } as unknown as EditableProp;
    render(
      <Control
        id="text"
        prop={prop}
        disabled={false}
        onCommit={() => undefined}
        services={services}
      />
    );
    const box = screen.getByRole("textbox");
    // The shared editor's field, not a plain box that reads a formatted
    // heading as no words and writes plain words over it.
    expect(box.tagName).toBe("DIV");
    await act(async () => {
      fireEvent.focus(box);
    });
    expect(calls[0]?.value).toEqual(accented);
    expect(calls[0]?.options?.paragraph).toBeDefined();
  });

  /** The words "Hi" as the editor reads them back, with its own fields. */
  const READ_HI = () =>
    one({
      type: "text",
      text: "Hi",
      format: 0,
      detail: 0,
      mode: "normal",
      style: "",
      version: 1,
    });

  async function openHeadingField(
    read: () => unknown = READ_HI,
    value: unknown = "Hi"
  ) {
    const editorKeys = vi.fn();
    const attach = vi.fn((element: HTMLElement) => {
      // The editor's own key handling on the field, as Lexical's is: it
      // types Enter as a line break in one paragraph.
      element.addEventListener("keydown", editorKeys);
      return {
        status: "attached",
        session: {
          focus: vi.fn(),
          read,
          detach: vi.fn(),
          hold: vi.fn(),
        },
      };
    });
    const services = {
      loadRichTextEditor: vi.fn(async () => ({ attach })),
    } as unknown as ContentServices;
    const committed = vi.fn();
    render(
      <>
        <span id="text-label">Text</span>
        <RichTextField
          id="text"
          labelledBy="text-label"
          value={value}
          disabled={false}
          onCommit={committed}
          services={services}
          oneParagraph
          enterEnds
        />
      </>
    );
    const box = screen.getByRole("textbox", { name: "Text" });
    await act(async () => {
      box.focus();
      fireEvent.focus(box);
    });
    return { box, editorKeys, committed };
  }

  it("ends the edit on Enter, before the editor can type it as a line break", async () => {
    const { box, editorKeys } = await openHeadingField();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(editorKeys).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(box);
  });

  it("writes nothing for a heading saved as plain words and left as it was", async () => {
    // Stored as the string "Hi", as every heading was before it took
    // formatting; the editor reads the same words back as one paragraph.
    const { box, committed } = await openHeadingField();
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(document.activeElement).not.toBe(box);
    expect(committed).not.toHaveBeenCalled();
  });

  it("writes nothing for a very long heading opened and left as it was", async () => {
    // More lines than the one-paragraph restriction reads at once: the words
    // left are compared with those opened before it, so its budget cutting
    // the last lines is not taken for an edit and written over the heading.
    const long = `${"x\n".repeat(25_000)}END`;
    const { box, committed } = await openHeadingField(
      () => toOneParagraph(long).value,
      long
    );
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(document.activeElement).not.toBe(box);
    expect(committed).not.toHaveBeenCalled();
  });

  it("writes the words of a heading saved as plain words once they change", async () => {
    const { box, committed } = await openHeadingField(() =>
      one({ type: "text", text: "Hi there", format: 0 })
    );
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(committed).toHaveBeenCalledTimes(1);
    expect(committed.mock.calls[0]?.[0]).toEqual(
      one({ type: "text", text: "Hi there", format: 0 })
    );
  });

  it("writes a heading's words in the fixed colour they have once they change", async () => {
    const red = (text: string) =>
      one({ type: "text", text, format: 0, style: "color: #ff0000;" });
    const { box, committed } = await openHeadingField(
      () => red("Hi there"),
      red("Hi")
    );
    await act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
    expect(committed.mock.calls[0]?.[0]).toEqual(red("Hi there"));
  });

  it("leaves the Enter that confirms an input method's word to the editor", async () => {
    // Safari sends that Enter as key 229 without marking it composing.
    const { box, editorKeys } = await openHeadingField();
    fireEvent.keyDown(box, { key: "Enter", keyCode: 229 });
    expect(editorKeys).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });

  it("leaves Shift+Enter to the editor, which types the line break", async () => {
    const { box, editorKeys } = await openHeadingField();
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(editorKeys).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(box);
  });
});
