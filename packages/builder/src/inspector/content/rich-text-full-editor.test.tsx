// @vitest-environment jsdom
/**
 * A Rich text in the panel: the line saying it is edited on the canvas, the
 * "Open the full editor" button, the full editor it opens (the same shared
 * editor, the canvas's own actions, Done and Cancel), and closing it putting
 * the author back on the block, with Done's words written and Cancel's not.
 *
 * The editor is a stand-in, so what is asserted is the builder's half; what
 * each action does to a real passage is asserted against Lexical in the
 * admin (`inline-editor-blocks.test.ts`).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ShortcutProvider } from "@nextlyhq/ui";
import * as React from "react";

import type { ContentControlProps, ContentServices } from "./content-services";
import {
  CanvasInputsHost,
  usePublishCanvasInputs,
} from "../../canvas/canvas-inputs";
import { formatBar } from "../../canvas/format-bar-state";
import { createOpenPassages } from "../../canvas/open-passages";
import { refusalWords } from "./prop-refusal";
import { RichTextControl } from "./rich-text-control";
import { FULL_EDITOR_WORDS } from "./rich-text-full-editor";

// jsdom lays nothing out, so it has no scrolling into view.
Element.prototype.scrollIntoView ??= () => undefined;

afterEach(() => {
  cleanup();
  document.body.classList.remove("dark");
});

/** A site with one colour of its own, as the canvas beside the panel draws it. */
const SITE = {
  tokens: {
    prefix: "--acme-",
    tokens: [
      {
        id: "color.brand",
        name: "color.brand",
        label: "Brand",
        kind: "color",
        values: { light: "#112233", dark: "#ddeeff" },
      },
    ],
    order: ["color.brand"],
  },
} as never;

/** The canvas beside the panel, as far as the panel reads it. */
function CanvasBeside(): React.JSX.Element {
  const root = React.useRef<HTMLDivElement>(null);
  usePublishCanvasInputs(
    root,
    { formatVersion: 1, kind: "page", nodes: [] } as never,
    SITE,
    undefined
  );
  return <div ref={root} />;
}

const passage = (text: string) => ({
  root: {
    type: "root",
    children: [
      { type: "paragraph", children: [{ type: "text", text, format: 0 }] },
    ],
  },
});

const heading = (text: string) => ({
  root: {
    type: "root",
    children: [
      {
        type: "heading",
        tag: "h2",
        children: [{ type: "text", text, format: 0 }],
      },
    ],
  },
});

/** What the full editor attaches a passage with. */
interface AttachedWith {
  readonly onSelection?: (state: unknown) => void;
  readonly styles?: {
    readonly draw: (stored: string) => string;
    readonly store: (drawn: string) => string;
  };
}

/**
 * A stand-in for the shared editor: each attachment keeps a passage, made a
 * heading by the H2 verb, and tells the host what is under the caret.
 */
function sharedEditor(setsColours = false, stylesWords = true) {
  const attached: {
    element: HTMLElement;
    value: unknown;
    options: AttachedWith | undefined;
  }[] = [];
  const sessions: ReturnType<typeof session>[] = [];
  function session(
    start: unknown,
    told?: (state: unknown) => void,
    letGo: () => void = () => undefined
  ) {
    let words = start;
    return {
      focus: vi.fn(),
      read: vi.fn(() => words),
      detach: vi.fn(letGo),
      hold: vi.fn(),
      format: vi.fn(),
      link: vi.fn(),
      selection: vi.fn(() => undefined),
      clearFormatting: vi.fn(),
      ...(stylesWords ? { wordStyle: vi.fn() } : {}),
      /** The author selecting words: the selection told to the host. */
      select: (state: Record<string, unknown>) => told?.(state),
      ...(setsColours ? { setStyle: vi.fn() } : {}),
      block: vi.fn((kind: string) => {
        if (kind === "h2") words = heading("Hello");
        told?.({
          collapsed: true,
          bold: false,
          italic: false,
          link: null,
          block: kind,
        });
      }),
    };
  }
  const attach = vi.fn(
    (element: HTMLElement, value: unknown, options?: AttachedWith) => {
      attached.push({ element, value, options });
      // As the shared editor does: the element's own style attribute is kept
      // on attaching and put back on letting go.
      const style = element.getAttribute("style");
      const live = session(value, options?.onSelection, () => {
        if (style === null) element.removeAttribute("style");
        else element.setAttribute("style", style);
      });
      sessions.push(live);
      return { status: "attached" as const, session: live };
    }
  );
  return { attach, attached, sessions };
}

function drawPanel(
  options: {
    oneParagraph?: boolean;
    load?: boolean;
    onCommit?: (name: string, value: unknown) => unknown;
    /** An editor that sets colours, beside a canvas whose site has one. */
    colours?: boolean;
    /** An editor without the word-style verb. */
    noWordStyle?: boolean;
  } = {}
) {
  const editor = sharedEditor(options.colours, options.noWordStyle !== true);
  const openPassages = createOpenPassages();
  const services = {
    ...(options.load === false
      ? {}
      : { loadRichTextEditor: vi.fn(async () => ({ attach: editor.attach })) }),
    openPassages,
  } as unknown as ContentServices;
  const onCommit = vi.fn(options.onCommit ?? (() => undefined));
  // Under the editor's shortcut manager, as the panel is: the full editor
  // holds the editor's shortcuts while it is open.
  const Around = options.colours === true ? CanvasInputsHost : React.Fragment;
  render(
    <ShortcutProvider>
      <Around>
        {options.colours === true ? <CanvasBeside /> : null}
        <RichTextControl
          {...({
            id: "content",
            prop: {
              name: "content",
              value: passage("Hello"),
              schema: {
                type: "richText",
                label: "Text",
                ...(options.oneParagraph === true
                  ? { oneParagraph: true }
                  : {}),
              },
            },
            disabled: false,
            onCommit,
            services,
          } as unknown as ContentControlProps)}
        />
      </Around>
    </ShortcutProvider>
  );
  return { editor, onCommit, openPassages };
}

/**
 * The value of a custom property where `element` is drawn: its own, or the
 * nearest one set above it, which it inherits.
 */
function propertyAt(element: HTMLElement, name: string): string {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const value = at.style.getPropertyValue(name);
    if (value !== "") return value;
  }
  return "";
}

/** Open the full editor and let the shared editor attach to its page. */
async function openFullEditor(options: Parameters<typeof drawPanel>[0] = {}) {
  const panel = drawPanel(options);
  const button = screen.getByRole("button", { name: FULL_EDITOR_WORDS.open });
  await act(async () => {
    fireEvent.click(button);
  });
  const dialog = screen.getByRole("dialog");
  return { ...panel, button, dialog };
}

describe("a Rich text's panel", () => {
  it("says it is edited on the canvas, and offers the full editor", () => {
    drawPanel();
    expect(screen.getByText(FULL_EDITOR_WORDS.line)).not.toBeNull();
    expect(FULL_EDITOR_WORDS.line).toBe(
      "Edit on the canvas. Select text for bold, links, headings and lists."
    );
    const button = screen.getByRole("button", {
      name: "Open the full editor",
    });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
  });

  it.each([
    ["a Rich text", false],
    ["a Text", true],
  ])(
    "draws words of %s in the site's colors in the panel's own field too",
    async (_name, oneParagraph) => {
      const { editor } = drawPanel({ colours: true, oneParagraph });
      const field = screen.getByRole("textbox", { name: "Text" });
      await act(async () => {
        fireEvent.focus(field);
      });
      const { element, options } = editor.attached[0] ?? {};
      expect(element).toBe(field);
      const stored = "color: site-color(color.brand)";
      const drawn = options?.styles?.draw(stored) ?? "";
      expect(drawn).toContain("var(--acme-color-brand,");
      expect(options?.styles?.store(drawn)).toBe(stored);
      expect(propertyAt(field, "--acme-color-brand")).toBe("#112233");
    }
  );

  it("draws them in the panel's field for the admin's dark theme", () => {
    document.body.classList.add("dark");
    drawPanel({ colours: true });
    const field = screen.getByRole("textbox", { name: "Text" });
    expect(propertyAt(field, "--acme-color-brand")).toBe("#ddeeff");
  });

  it("keeps the panel field's colors for the theme the admin changed to while it was being edited", async () => {
    const { editor } = drawPanel({ colours: true });
    const field = screen.getByRole("textbox", { name: "Text" });
    await act(async () => {
      fireEvent.focus(field);
    });
    expect(editor.attached[0]?.element).toBe(field);
    expect(propertyAt(field, "--acme-color-brand")).toBe("#112233");
    await act(async () => {
      document.body.classList.add("dark");
    });
    expect(propertyAt(field, "--acme-color-brand")).toBe("#ddeeff");
    await act(async () => {
      fireEvent.blur(field);
    });
    expect(editor.sessions[0]?.detach).toHaveBeenCalled();
    expect(propertyAt(field, "--acme-color-brand")).toBe("#ddeeff");
  });

  it("offers neither for a Text, whose words are one paragraph", () => {
    drawPanel({ oneParagraph: true });
    expect(screen.queryByText(FULL_EDITOR_WORDS.line)).toBeNull();
    expect(
      screen.queryByRole("button", { name: FULL_EDITOR_WORDS.open })
    ).toBeNull();
  });

  it("offers no full editor where the host has no editor to open", () => {
    drawPanel({ load: false });
    expect(
      screen.queryByRole("button", { name: FULL_EDITOR_WORDS.open })
    ).toBeNull();
  });
});

describe("the full editor", () => {
  it("opens a large editor on the shared editor, with the stored passage", async () => {
    const { dialog, editor } = await openFullEditor();
    expect(dialog.className).toContain("nx-rich-text-editor");
    expect(screen.getByRole("heading", { name: "Text" })).not.toBeNull();
    const page = screen.getByRole("textbox", { name: "Text" });
    expect(dialog.contains(page)).toBe(true);
    expect(editor.attached).toHaveLength(1);
    expect(editor.attached[0]?.element).toBe(page);
    expect(editor.attached[0]?.value).toEqual(passage("Hello"));
    expect(editor.sessions[0]?.focus).toHaveBeenCalled();
  });

  it("offers what the canvas offers a Rich text, and no more", async () => {
    const { dialog } = await openFullEditor();
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
    expect(dialog.contains(toolbar)).toBe(true);
    const names = [...toolbar.querySelectorAll("button")].map(
      button => button.getAttribute("aria-label") ?? button.textContent
    );
    expect(names).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Clear formatting",
      "Heading 2",
      "Heading 3",
      "Bullets",
      "Numbers",
      "Quote",
    ]);
  });

  it("offers the site's word styles for selected words, drawn as the page draws them", async () => {
    const { editor } = await openFullEditor();
    const options = editor.attach.mock.calls[0]?.[2] as {
      wordStyles?: { classOf: (id: string) => string | undefined };
    };
    expect(options.wordStyles?.classOf("accent")).toBe("nx-w-accent");
    expect(options.wordStyles?.classOf("x}y")).toBeUndefined();
    act(() => {
      editor.sessions[0]?.select({
        collapsed: false,
        bold: false,
        italic: false,
        link: null,
        block: "paragraph",
        wordStyles: ["accent"],
      });
    });
    const toolbar = screen.getByRole("toolbar");
    expect(toolbar.hasAttribute("data-word-styles-open")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    // Marked while the list is open, ahead of the page, which the stylesheet
    // holds lower then so the dialog's buttons stay on screen.
    expect(toolbar.hasAttribute("data-word-styles-open")).toBe(true);
    const page = document.querySelector(".nx-rich-text-editor__page");
    expect(page?.parentElement).toBe(toolbar.parentElement);
    expect(
      page !== null &&
        toolbar.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /^None/ }));
    expect(editor.sessions[0]?.wordStyle).toHaveBeenCalledWith(null);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(toolbar.hasAttribute("data-word-styles-open")).toBe(false);
  });

  it("offers no word styles where the editor has no verb for them", async () => {
    await openFullEditor({ noWordStyle: true });
    expect(screen.getByRole("toolbar")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Word style" })).toBeNull();
  });

  it("presses the editor's own verbs, and says which block is on", async () => {
    const { editor } = await openFullEditor();
    const h2 = screen.getByRole("button", { name: "Heading 2" });
    expect(h2.getAttribute("aria-pressed")).toBe("false");
    act(() => {
      fireEvent.click(h2);
    });
    expect(editor.sessions[0]?.block).toHaveBeenCalledWith("h2");
    expect(
      screen
        .getByRole("button", { name: "Heading 2" })
        .getAttribute("aria-pressed")
    ).toBe("true");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    });
    expect(editor.sessions[0]?.format).toHaveBeenCalledWith("bold");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Clear formatting" }));
    });
    expect(editor.sessions[0]?.clearFormatting).toHaveBeenCalledTimes(1);
  });

  it("moves along its toolbar with the arrow keys, one tab stop", async () => {
    await openFullEditor();
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
    const buttons = [...toolbar.querySelectorAll("button")];
    expect(buttons.filter(button => button.tabIndex === 0)).toHaveLength(1);
    act(() => buttons[0]?.focus());
    act(() => {
      fireEvent.keyDown(toolbar, { key: "ArrowRight" });
    });
    expect(document.activeElement).toBe(buttons[1]);
    act(() => {
      fireEvent.keyDown(toolbar, { key: "End" });
    });
    expect(document.activeElement).toBe(buttons.at(-1));
  });

  it("offers the site's colors where the editor can set one, reached by the same keys", async () => {
    const { editor } = await openFullEditor({ colours: true });
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });
    const buttons = [...toolbar.querySelectorAll("button")];
    expect(
      buttons.map(
        button => button.getAttribute("aria-label") ?? button.textContent
      )
    ).toEqual([
      "Bold",
      "Italic",
      "Link",
      "Word style",
      "Text color",
      "Highlight",
      "Clear formatting",
      "Heading 2",
      "Heading 3",
      "Bullets",
      "Numbers",
      "Quote",
    ]);
    act(() => buttons[0]?.focus());
    act(() => {
      fireEvent.keyDown(toolbar, { key: "End" });
    });
    expect(document.activeElement).toBe(buttons.at(-1));

    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Highlight" }));
    });
    act(() => {
      fireEvent.click(screen.getByRole("option", { name: "Brand" }));
    });
    const session = editor.sessions[0];
    expect(session?.setStyle?.mock.calls).toEqual([
      ["background-color", "site-color(color.brand)"],
    ]);
    // Back in the words: once on opening, once on choosing.
    expect(session?.focus).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("offers a color that is not the site's only while the site allows it", async () => {
    await openFullEditor({ colours: true });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    });
    const custom = () =>
      screen.queryByRole("button", { name: "Custom color…" });
    expect(custom()).toBeNull();
    act(() => formatBar.setCustomColours(true));
    expect(custom()).not.toBeNull();
    act(() => formatBar.setCustomColours(false));
    expect(custom()).toBeNull();
  });

  it("draws words in the site's colors, which only the canvas page defines", async () => {
    const { editor } = await openFullEditor({ colours: true });
    const { element, options } = editor.attached[0] ?? {};
    const drawn = options?.styles?.draw("color: site-color(color.brand)") ?? "";
    expect(drawn).toContain("var(--acme-color-brand,");
    expect(element?.style.getPropertyValue("--acme-color-brand")).toBe(
      "#112233"
    );
    expect(options?.styles?.store(drawn)).toBe(
      "color: site-color(color.brand)"
    );
  });

  it("draws them as the admin's theme reads, words and list alike, when it changes too", async () => {
    const { editor } = await openFullEditor({ colours: true });
    const drawn = () =>
      editor.attached[0]?.element.style.getPropertyValue("--acme-color-brand");
    const swatch = () =>
      screen
        .getByRole("option", { name: "Brand" })
        .querySelector<HTMLElement>(".nx-vars__swatch--main")
        ?.getAttribute("style");
    fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    const light = swatch();
    expect(drawn()).toBe("#112233");
    await act(async () => {
      document.body.classList.add("dark");
      await Promise.resolve();
    });
    expect(drawn()).toBe("#ddeeff");
    expect(swatch()).not.toBe(light);
    await act(async () => {
      document.body.classList.remove("dark");
      await Promise.resolve();
    });
    expect(drawn()).toBe("#112233");
    expect(swatch()).toBe(light);
  });

  it("closes a color's choices on Escape, and the address, not the dialog around them", async () => {
    const { editor } = await openFullEditor({ colours: true });
    for (const opener of ["Text color", "Link"]) {
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: opener }));
      });
      const at = document.activeElement as HTMLElement;
      expect(screen.getByRole("toolbar").contains(at)).toBe(true);
      await act(async () => {
        fireEvent.keyDown(at, { key: "Escape" });
      });
      expect(screen.queryByRole("dialog")).not.toBeNull();
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(
        screen.queryByRole("textbox", { name: "Link address" })
      ).toBeNull();
    }
    expect(editor.sessions[0]?.setStyle).not.toHaveBeenCalled();
    expect(editor.sessions[0]?.detach).not.toHaveBeenCalled();
  });

  it("closes the word-style choices on Escape, not the dialog around them", async () => {
    const { editor, onCommit } = await openFullEditor();
    act(() => {
      editor.sessions[0]?.select({
        collapsed: false,
        bold: false,
        italic: false,
        link: null,
        block: "paragraph",
        wordStyles: [null],
      });
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Word style" }));
    });
    const at = document.activeElement as HTMLElement;
    expect(screen.getByRole("menu").contains(at)).toBe(true);
    await act(async () => {
      fireEvent.keyDown(at, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).not.toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByText(FULL_EDITOR_WORDS.unsaved)).toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
    expect(editor.sessions[0]?.detach).not.toHaveBeenCalled();
  });

  it("writes the words on Done, closes, and goes back to the block", async () => {
    const { button, editor, onCommit, openPassages } = await openFullEditor();
    expect(openPassages.isOpen()).toBe(true);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith("content", heading("Hello"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor.sessions[0]?.detach).toHaveBeenCalled();
    expect(openPassages.isOpen()).toBe(false);
    // The dialog gives the focus back as it unmounts, a task later.
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("writes nothing on Done when nothing changed", async () => {
    const { onCommit } = await openFullEditor();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("writes nothing on Cancel, closes, and goes back to the block", async () => {
    const { button, editor, onCommit } = await openFullEditor();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(editor.sessions[0]?.detach).toHaveBeenCalled();
    // The dialog gives the focus back as it unmounts, a task later.
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("keeps changed words open on Escape, and says how to keep or discard them", async () => {
    const { onCommit } = await openFullEditor();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
    });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    });
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(screen.getByText(FULL_EDITOR_WORDS.unsaved)).not.toBeNull();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("closes on Escape when nothing changed", async () => {
    const { button } = await openFullEditor();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    // The dialog gives the focus back as it unmounts, a task later.
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it("stays open with the words when the page refuses the write", async () => {
    const panel = drawPanel({ onCommit: () => null });
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: FULL_EDITOR_WORDS.open })
      );
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Done" }));
    });
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(screen.getByText(refusalWords(undefined, "Cancel"))).not.toBeNull();
    expect(panel.editor.sessions[0]?.hold).toHaveBeenCalled();
    expect(panel.editor.sessions[0]?.detach).not.toHaveBeenCalled();
  });

  describe("finished by a save while open", () => {
    // What the canvas's own commit asks of every open passage before the page
    // is stored: the passage's words written, and the document that write
    // produced handed back, so the save stores the page with them in it.
    it("writes the words and answers the document the write produced", async () => {
      const stored = { formatVersion: 1, kind: "page", nodes: [] };
      const { editor, onCommit, openPassages } = drawPanel({
        onCommit: () => stored,
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: FULL_EDITOR_WORDS.open })
        );
      });
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
      });
      let answered: unknown;
      act(() => {
        answered = openPassages.finishAll();
      });
      expect(onCommit).toHaveBeenCalledWith("content", heading("Hello"));
      expect(answered).toBe(stored);
      // Finished as Done finishes it: let go, and closed.
      expect(editor.sessions[0]?.detach).toHaveBeenCalled();
      expect(openPassages.isOpen()).toBe(false);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("answers nothing written when nothing changed", async () => {
      const { onCommit, openPassages } = await openFullEditor();
      let answered: unknown = "unset";
      act(() => {
        answered = openPassages.finishAll();
      });
      expect(answered).toBeNull();
      expect(onCommit).not.toHaveBeenCalled();
    });

    it("stays open with the words, answering nothing, when the write is refused", async () => {
      const { editor, openPassages } = drawPanel({ onCommit: () => null });
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: FULL_EDITOR_WORDS.open })
        );
      });
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Heading 2" }));
      });
      let answered: unknown = "unset";
      act(() => {
        answered = openPassages.finishAll();
      });
      expect(answered).toBeNull();
      expect(screen.getByRole("dialog")).not.toBeNull();
      expect(
        screen.getByText(refusalWords(undefined, "Cancel"))
      ).not.toBeNull();
      expect(editor.sessions[0]?.detach).not.toHaveBeenCalled();
      expect(openPassages.isOpen()).toBe(true);
    });
  });
});
