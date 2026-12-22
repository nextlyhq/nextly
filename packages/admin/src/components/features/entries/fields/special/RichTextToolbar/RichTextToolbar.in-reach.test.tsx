/**
 * The rich-text toolbar within reach while writing: the toolbar stays at the top of the editor's
 * scrolling area as a long text scrolls under it, selected text gets its own small toolbar beside
 * it, and a field that takes images offers Insert image as a button of its own.
 *
 * The selection toolbar never takes the focus from the text: it appears as text is selected, its
 * buttons act without moving the focus, Escape closes it, and Alt+F10 moves the focus into it on
 * request, with Escape there giving the focus back to the text.
 *
 * @module components/entries/fields/special/RichTextToolbar/RichTextToolbar.in-reach.test
 */
import {
  Dialog,
  DialogContent,
  DialogTitle,
  TooltipProvider,
} from "@nextlyhq/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  FORMAT_TEXT_COMMAND,
  type LexicalEditor,
} from "lexical";
import type { RichTextFieldConfig } from "nextly/config";
import { useForm } from "react-hook-form";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { OPEN_IMAGE_DIALOG_COMMAND } from "../RichTextMediaPlugin";
import { RichTextInput } from "../RichTextInput";

// Lexical's selection code touches DOM APIs jsdom does not implement.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia =
    window.matchMedia ??
    (vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia);
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

/** One paragraph of plain text, as stored. */
const HELLO = {
  root: {
    type: "root",
    version: 1,
    direction: "ltr",
    format: "",
    indent: 0,
    children: [
      {
        type: "paragraph",
        version: 1,
        direction: "ltr",
        format: "",
        indent: 0,
        children: [
          {
            type: "text",
            version: 1,
            text: "Hello world",
            detail: 0,
            format: 0,
            mode: "normal",
            style: "",
          },
        ],
      },
    ],
  },
};

function Harness({
  features,
  inDialog,
}: {
  features?: string[];
  /** Drawn in a dialog, as a relationship's quick edit draws a related entry's fields. */
  inDialog?: boolean;
}) {
  const field = {
    type: "richText",
    name: "body",
    ...(features ? { features } : {}),
  } as unknown as RichTextFieldConfig;
  const form = useForm<{ body: unknown }>({ defaultValues: { body: HELLO } });
  const input = (
    <RichTextInput name="body" field={field} control={form.control} />
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        {inDialog ? (
          <Dialog defaultOpen>
            <DialogContent>
              <DialogTitle>Edit the related entry</DialogTitle>
              {input}
            </DialogContent>
          </Dialog>
        ) : (
          input
        )}
      </TooltipProvider>
    </QueryClientProvider>
  );
}

/** The editable surface and the editor Lexical keeps on it. */
async function mount(features?: string[], inDialog?: boolean) {
  render(<Harness features={features} inDialog={inDialog} />);
  const surface = await waitFor(() => {
    const found = document.querySelector<HTMLElement>(
      '[contenteditable="true"]'
    );
    if (!found) throw new Error("the editor has not mounted");
    return found;
  });
  const editor = (surface as unknown as { __lexicalEditor: LexicalEditor })
    .__lexicalEditor;
  await waitFor(() => expect(surface.textContent).toContain("Hello world"));
  // jsdom gives a contenteditable element no focus of its own; a browser does.
  surface.tabIndex = 0;
  return { surface, editor };
}

/** Select characters `from` to `to` of the text, or put the caret at `from`. */
async function select(editor: LexicalEditor, from: number, to = from) {
  await act(async () => {
    editor.update(
      () => {
        const text = $getRoot().getFirstDescendant();
        if ($isTextNode(text)) text.select(from, to);
      },
      { discrete: true }
    );
  });
}

/** The selection's two ends, as the editor keeps them; none for no selection. */
function selectionEnds(editor: LexicalEditor): string | null {
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return null;
    const { anchor, focus } = selection;
    return `${anchor.key}:${anchor.offset}-${focus.key}:${focus.offset}`;
  });
}

const selectionToolbar = () =>
  screen.queryByRole("toolbar", { name: "Format the selected text" });

describe("the rich-text toolbar stays in view", () => {
  it("stays at the top of the scrolling area, below the document's own bar", async () => {
    await mount();
    const toolbar = screen.getByRole("toolbar", { name: "Text formatting" });

    expect(toolbar.className).toContain("sticky");
    // Below the document editor's sticky bar where there is one, at the top elsewhere.
    expect(toolbar.className).toContain("top-[var(--document-bar-height,0px)]");
  });
});

describe("Insert image, as a button of its own", () => {
  it("is offered where the field takes images, and opens the image picker", async () => {
    const { editor } = await mount();
    const opened = vi.fn(() => true);
    const stop = editor.registerCommand(
      OPEN_IMAGE_DIALOG_COMMAND,
      opened,
      COMMAND_PRIORITY_CRITICAL
    );

    const toolbar = within(
      screen.getByRole("toolbar", { name: "Text formatting" })
    );
    fireEvent.click(toolbar.getByRole("button", { name: "Insert image" }));

    expect(opened).toHaveBeenCalledTimes(1);
    stop();
  });

  it("is not offered where the field takes no images", async () => {
    await mount(["bold", "italic"]);
    const toolbar = within(
      screen.getByRole("toolbar", { name: "Text formatting" })
    );

    expect(toolbar.queryByRole("button", { name: "Insert image" })).toBeNull();
  });
});

describe("the toolbar beside selected text", () => {
  it("appears for selected text and not for a caret", async () => {
    const { editor } = await mount();

    await select(editor, 2);
    expect(selectionToolbar()).toBeNull();

    await select(editor, 0, 5);
    const toolbar = await waitFor(() => {
      const found = selectionToolbar();
      if (!found) throw new Error("no toolbar beside the selection");
      return found;
    });
    for (const name of ["Bold", "Italic", "Underline", "Link"]) {
      expect(
        within(toolbar).getByRole("button", { name: new RegExp(`^${name}`) })
      ).toBeTruthy();
    }
  });

  it("offers only what the field offers", async () => {
    const { editor } = await mount(["bold"]);

    await select(editor, 0, 5);
    const toolbar = await waitFor(() => {
      const found = selectionToolbar();
      if (!found) throw new Error("no toolbar beside the selection");
      return found;
    });

    expect(
      within(toolbar)
        .getAllByRole("button")
        .map(button => button.getAttribute("aria-label"))
    ).toEqual(["Bold"]);
  });

  it("formats the selected text without taking the focus from it", async () => {
    const { surface, editor } = await mount();
    act(() => surface.focus());
    await select(editor, 0, 5);
    const bold = await waitFor(() =>
      within(selectionToolbar()!).getByRole("button", { name: /^Bold/ })
    );

    // A press that would move the focus is refused, so the text keeps it and its selection.
    expect(fireEvent.mouseDown(bold)).toBe(false);
    const formatted = vi.fn(() => false);
    const stop = editor.registerCommand(
      FORMAT_TEXT_COMMAND,
      formatted,
      COMMAND_PRIORITY_CRITICAL
    );
    fireEvent.click(bold);
    stop();

    expect(formatted).toHaveBeenCalledWith("bold", editor);
    expect(document.activeElement).toBe(surface);
  });

  it("closes on Escape and leaves the selection as it was", async () => {
    const { surface, editor } = await mount();
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
    const before = selectionEnds(editor);
    expect(before).toMatch(/:0-.*:5$/);

    fireEvent.keyDown(surface, { key: "Escape", code: "Escape" });

    await waitFor(() => expect(selectionToolbar()).toBeNull());
    // The same words are still selected, the selection's ends where they were.
    expect(selectionEnds(editor)).toBe(before);
    expect(document.activeElement).toBe(surface);
  });

  it("closes alone on Escape inside a dialog, which stays open", async () => {
    const { surface, editor } = await mount(undefined, true);
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());

    fireEvent.keyDown(surface, { key: "Escape", code: "Escape" });

    await waitFor(() => expect(selectionToolbar()).toBeNull());
    expect(screen.getByRole("dialog")).toBeTruthy();
    // CONTROL: with the toolbar closed, Escape reaches the dialog, which closes.
    fireEvent.keyDown(surface, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes alone on Escape pressed in it inside a dialog, and gives the focus back", async () => {
    const { surface, editor } = await mount(undefined, true);
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
    fireEvent.keyDown(surface, { key: "F10", code: "F10", altKey: true });
    const toolbar = selectionToolbar()!;
    await waitFor(() =>
      expect(toolbar.contains(document.activeElement)).toBe(true)
    );

    fireEvent.keyDown(document.activeElement!, {
      key: "Escape",
      code: "Escape",
    });

    await waitFor(() => expect(selectionToolbar()).toBeNull());
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.activeElement).toBe(surface);
  });

  it("closes when the focus leaves it for another field, and leaves the focus there", async () => {
    const { surface, editor } = await mount();
    const other = document.createElement("input");
    document.body.append(other);
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
    fireEvent.keyDown(surface, { key: "F10", code: "F10", altKey: true });
    const first = within(selectionToolbar()!).getAllByRole("button")[0]!;
    await waitFor(() => expect(document.activeElement).toBe(first));

    // Tab or a click takes the focus from its button to a field outside the editor.
    act(() => other.focus());

    await waitFor(() => expect(selectionToolbar()).toBeNull());
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it("opens again when the same words are selected again after Escape", async () => {
    const { surface, editor } = await mount();
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
    fireEvent.keyDown(surface, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(selectionToolbar()).toBeNull());

    await select(editor, 3);
    await select(editor, 0, 5);

    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
  });

  it("takes the focus only when asked with Alt+F10, and Escape gives it back to the text", async () => {
    const { surface, editor } = await mount();
    act(() => surface.focus());
    await select(editor, 0, 5);
    await waitFor(() => expect(selectionToolbar()).not.toBeNull());
    expect(document.activeElement).toBe(surface);

    fireEvent.keyDown(surface, { key: "F10", code: "F10", altKey: true });
    const first = within(selectionToolbar()!).getAllByRole("button")[0]!;
    await waitFor(() => expect(document.activeElement).toBe(first));

    // One stop in the tab order, the arrows moving along it.
    fireEvent.keyDown(first, { key: "ArrowRight", code: "ArrowRight" });
    const second = within(selectionToolbar()!).getAllByRole("button")[1]!;
    expect(document.activeElement).toBe(second);

    fireEvent.keyDown(second, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(document.activeElement).toBe(surface));
    await waitFor(() => expect(selectionToolbar()).toBeNull());
  });
});

describe("where the toolbar beside the selection sits", () => {
  // jsdom measures nothing: the field, the selection and the toolbar are given sizes here. The
  // field is 400 px wide from the left of its frame at 100 px down; the toolbar 200 by 40.
  const restore: (() => void)[] = [];
  function measured(
    selection: { top: number; bottom: number; left: number },
    /** Where the toolbar stuck above the text ends, on screen; above the field by default. */
    stuckToolbarBottom = 60,
    /** Where the end being moved sits, measured by a caret put there; the selection's by default. */
    focus?: { top: number; bottom: number; left: number },
    /** The scrolling area the field is shown in, on screen; the page by default. */
    port?: { top: number; bottom: number }
  ) {
    const box = (r: {
      top: number;
      bottom: number;
      left: number;
      width: number;
    }) =>
      ({
        ...r,
        right: r.left + r.width,
        height: r.bottom - r.top,
        x: r.left,
        y: r.top,
      }) as DOMRect;
    const frame = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        if (this.getAttribute("aria-label") === "Text formatting") {
          return box({
            top: 0,
            bottom: stuckToolbarBottom,
            left: 0,
            width: 400,
          });
        }
        return port && this.dataset.testid === "scrollport"
          ? box({ ...port, left: 0, width: 400 })
          : box({ top: 100, bottom: 500, left: 0, width: 400 });
      });
    const original = Range.prototype.getBoundingClientRect;
    Range.prototype.getBoundingClientRect = function (this: Range) {
      return box({
        ...(this.collapsed && focus ? focus : selection),
        width: 20,
      });
    };
    const width = vi
      .spyOn(HTMLElement.prototype, "offsetWidth", "get")
      .mockReturnValue(200);
    const height = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(40);
    restore.push(() => {
      frame.mockRestore();
      width.mockRestore();
      height.mockRestore();
      Range.prototype.getBoundingClientRect = original;
    });
  }
  afterEach(() => restore.splice(0).forEach(undo => undo()));

  async function placed(
    selection: { top: number; bottom: number; left: number },
    stuckToolbarBottom?: number,
    focus?: { top: number; bottom: number; left: number },
    port?: { top: number; bottom: number }
  ) {
    measured(selection, stuckToolbarBottom, focus, port);
    const { surface, editor } = port ? await mountInPort() : await mount();
    act(() => surface.focus());
    await select(editor, 0, 5);
    // Found hidden too: where it sits is read even where it is hidden.
    const toolbar = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[role="toolbar"][aria-label="Format the selected text"]'
      );
      if (!found) throw new Error("no toolbar beside the selection");
      return found;
    });
    // Measured again once it is drawn and has its size.
    act(() => window.dispatchEvent(new Event("resize")));
    return toolbar.style;
  }

  /** The field in a scrolling area of its own, as a dialog's body scrolls. */
  async function mountInPort() {
    render(
      <div data-testid="scrollport" style={{ overflowY: "auto" }}>
        <Harness />
      </div>
    );
    const surface = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[contenteditable="true"]'
      );
      if (!found) throw new Error("the editor has not mounted");
      return found;
    });
    const editor = (surface as unknown as { __lexicalEditor: LexicalEditor })
      .__lexicalEditor;
    await waitFor(() => expect(surface.textContent).toContain("Hello world"));
    surface.tabIndex = 0;
    return { surface, editor };
  }

  it("stays within the field near its right edge", async () => {
    const style = await placed({ top: 150, bottom: 170, left: 380 });

    // 380 px in would end at 580 px, past the field's 400: it moves left to end at its edge.
    expect(style.left).toBe("200px");
    expect(style.top).toBe("2px");
  });

  it("goes below the selection where there is no room above it", async () => {
    const style = await placed({ top: 110, bottom: 130, left: 40 });

    expect(style.left).toBe("40px");
    expect(style.top).toBe("38px");
  });

  it("goes below the selection rather than under the toolbar stuck above the text", async () => {
    // Scrolled: the toolbar stuck above the text ends 200px down, and the selection is just below
    // it. Above the selection the toolbar would sit under that toolbar, so it goes below.
    const style = await placed({ top: 230, bottom: 250, left: 40 }, 200);

    expect(style.top).toBe("158px");
  });

  it("stays within the scrolling area the field is shown in, not the whole window", async () => {
    // The area shows 100 to 300 px of the field. Below the selection would end at 338 px, inside
    // the window but past the area: it sits at the area's edge nearest the end being moved.
    const style = await placed(
      { top: 110, bottom: 290, left: 40 },
      60,
      { top: 280, bottom: 290, left: 40 },
      { top: 100, bottom: 300 }
    );

    // 300 - 40 - 8 = 252 px on screen, 152 px into the field.
    expect(style.top).toBe("152px");
  });

  it("is never placed over the toolbar stuck above the text: a selection under it hides it", async () => {
    // The selection is under the stuck toolbar, which ends 200 px down: below it would start at
    // 148 px, still under that toolbar, and nothing of the selection is seen, so it hides.
    const style = await placed({ top: 120, bottom: 140, left: 40 }, 200);

    expect(style.visibility).toBe("hidden");
  });

  it("hides while the field is scrolled away past the toolbar stuck above it", async () => {
    // The stuck toolbar ends 600 px down, below the field's 500: nothing of the field is seen.
    const style = await placed({ top: 150, bottom: 170, left: 40 }, 600);

    expect(style.visibility).toBe("hidden");
  });

  it("hides while the selection is below what its scrolling area shows", async () => {
    const style = await placed(
      { top: 350, bottom: 370, left: 40 },
      60,
      undefined,
      { top: 100, bottom: 300 }
    );

    expect(style.visibility).toBe("hidden");
  });

  it("is shown again where the selection is seen", async () => {
    const style = await placed({ top: 150, bottom: 170, left: 40 });

    expect(style.visibility).toBe("");
  });

  // A selection running past both edges of what is seen (all of a long text, scrolled to its
  // middle): neither above nor below it is on screen, so the toolbar sits at the edge nearest the
  // end being moved. The field is seen from 100 to 500 px on screen.
  it("sits at the bottom of what is seen when the selection runs past both and is moved down", async () => {
    const style = await placed({ top: 40, bottom: 1200, left: 40 }, 60, {
      top: 1180,
      bottom: 1200,
      left: 40,
    });

    // 500 - 40 - 8 = 452 px on screen, 352 px into the field.
    expect(style.top).toBe("352px");
  });

  it("sits at the top of what is seen when the selection runs past both and is moved up", async () => {
    const style = await placed({ top: 40, bottom: 1200, left: 40 }, 60, {
      top: 40,
      bottom: 60,
      left: 40,
    });

    // 100 + 8 = 108 px on screen, 8 px into the field.
    expect(style.top).toBe("8px");
  });
});

describe("the caret kept clear of the toolbar", () => {
  // jsdom lays nothing out: the toolbar is given its height, 75px, where it sticks at the top.
  const restore: (() => void)[] = [];
  afterEach(() => restore.splice(0).forEach(undo => undo()));

  async function inScroller() {
    const height = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockReturnValue(75);
    restore.push(() => height.mockRestore());
    render(
      <div
        data-testid="scroller"
        style={{ overflowY: "auto", height: "300px" }}
      >
        <Harness />
      </div>
    );
    const surface = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[contenteditable="true"]'
      );
      if (!found) throw new Error("the editor has not mounted");
      return found;
    });
    await waitFor(() => expect(surface.textContent).toContain("Hello world"));
    surface.tabIndex = 0;
    return { scroller: screen.getByTestId("scroller"), surface, height };
  }

  it("pads its scrolling area's top past the toolbar while the text has the focus", async () => {
    const { scroller, surface } = await inScroller();
    expect(scroller.style.scrollPaddingTop).toBe("");

    act(() => surface.focus());

    // The editor keeps a caret it scrolls into view out of this padding, below the toolbar.
    await waitFor(() => expect(scroller.style.scrollPaddingTop).toBe("83px"));
  });

  it("pads again as the toolbar grows while the text has the focus", async () => {
    // jsdom has no ResizeObserver: one is put in that hands back what it watches.
    const watchers: Array<() => void> = [];
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private readonly callback: () => void) {}
      observe() {
        watchers.push(this.callback);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    restore.push(() => {
      globalThis.ResizeObserver = original;
    });
    const { scroller, surface, height } = await inScroller();
    act(() => surface.focus());
    await waitFor(() => expect(scroller.style.scrollPaddingTop).toBe("83px"));

    // The toolbar wraps onto a second row: 110px tall.
    height.mockReturnValue(110);
    act(() => watchers.forEach(watcher => watcher()));

    expect(scroller.style.scrollPaddingTop).toBe("118px");
  });

  it("gives the area its own padding back when the text loses the focus", async () => {
    const { scroller, surface } = await inScroller();
    const other = document.createElement("input");
    document.body.append(other);
    act(() => surface.focus());
    await waitFor(() => expect(scroller.style.scrollPaddingTop).toBe("83px"));

    act(() => other.focus());

    await waitFor(() => expect(scroller.style.scrollPaddingTop).toBe(""));
    other.remove();
  });
});
