// @vitest-environment jsdom

/**
 * The array control: a list of plain values, or of records described by an
 * item schema, each item edited with the registry's own controls.
 *
 * - A list of text: edit an item, add one, remove one, move one; each is one
 *   write of the whole list.
 * - A list of records: each item's fields draw with the controls their types
 *   have, and an edit writes that field of that item only.
 * - A list of records with no item schema says it can't be edited here.
 * - Read-only on a locked block.
 * - An item with no text shows "Empty item" in its field, never stored.
 * - A moved item, by Move up, Move down or a drag, is highlighted at its new
 *   place and "Moved to position N" is said in a live region.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as React from "react";

import {
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, PageRenderer } from "@nextlyhq/blocks-react";
import { list as listBlock } from "@nextlyhq/blocks-react/blocks";
import { renderToReadableStream } from "react-dom/server";

import type { EditorState } from "../../store/editor-state";
import { InspectorPanel } from "../inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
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
  vi.useRealTimers();
});

function register(): void {
  registerBlocks(
    [
      {
        name: "acme/lists",
        version: 1,
        description: "Lists of things.",
        example: { props: {} },
        editor: { label: "Lists" },
        props: {
          items: { role: "content", type: "array", of: "text" },
          fields: {
            type: "array",
            of: "object",
            item: {
              label: { type: "text" },
              type: { type: "select", options: ["text", "email"] },
              required: { type: "checkbox" },
              when: { type: "datetime" },
            },
          },
          loose: { type: "array", of: "object" },
        },
        render: () => null,
      },
    ] as never,
    { source: "content-controls-array-test" }
  );
}

function editorFor(
  props: Record<string, unknown>,
  extra: Partial<BlockNode> = {}
) {
  const document = {
    formatVersion: 1,
    kind: "page",
    nodes: [
      { id: "a", type: "acme/lists", version: 1, props, ...extra } as BlockNode,
    ],
  } as BlockDocument;
  return {
    document,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    // Nothing composed around the page: its own tree is all there is.
    composed: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
}

/** The props the last write stored. */
const written = (editor: { apply: ReturnType<typeof vi.fn> }) =>
  (
    editor.apply.mock.calls.at(-1)?.[0] as {
      patch: { props: Record<string, unknown> };
    }
  ).patch.props;

const group = (name: string) => within(screen.getByRole("group", { name }));

describe("a list of text", () => {
  it("edits one item in place", () => {
    register();
    const editor = editorFor({ items: ["One", "Two"] });
    render(<InspectorPanel editor={editor} />);
    const second = group("Items").getByRole("textbox", {
      name: "Item 2",
    });
    fireEvent.change(second, { target: { value: "Deux" } });
    fireEvent.blur(second);
    expect(written(editor).items).toEqual(["One", "Deux"]);
  });

  it("keeps the words just typed when an action follows the blur that commits them", () => {
    // Clicking Move blurs the item first; the blur writes its text, and the
    // move must start from that write, not from the list the panel drew.
    register();
    const editor = editorFor({ items: ["One", "Two"] });
    render(<InspectorPanel editor={editor} />);
    const first = group("Items").getByRole("textbox", {
      name: "Item 1",
    });
    fireEvent.change(first, { target: { value: "Uno" } });
    fireEvent.blur(first);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(written(editor).items).toEqual(["Two", "Uno"]);
  });

  it("starts the next action from the stored list when a write was refused", () => {
    register();
    const editor = editorFor({ items: ["One", "Two"] });
    render(<InspectorPanel editor={editor} />);
    // An Add the document refuses (at its size cap, say) changes nothing.
    editor.apply.mockReturnValueOnce(null);
    fireEvent.click(
      group("Items").getByRole("button", { name: "Add to Items" })
    );
    fireEvent.click(
      group("Items").getByRole("button", { name: "Remove Item 1" })
    );
    // Not ["Two", ""]: the refused blank item is not written with the removal.
    expect(written(editor).items).toEqual(["Two"]);
  });

  it("follows the stored list after a keystroke the document refused", () => {
    // A refused keystroke is not the field's own write, so the next value the
    // document holds replaces the refused text rather than passing as its echo.
    register();
    const editor = editorFor({ items: ["One", "Two"] });
    const { rerender } = render(<InspectorPanel editor={editor} />);
    const second = () =>
      group("Items").getByRole("textbox", {
        name: "Item 2",
      }) as HTMLInputElement;
    editor.apply.mockReturnValueOnce(null);
    fireEvent.change(second(), { target: { value: "Deux" } });
    expect(second().value).toBe("Deux");
    rerender(<InspectorPanel editor={editorFor({ items: ["One", "Zwei"] })} />);
    expect(second().value).toBe("Zwei");
  });

  it("adds, removes and moves items, one write each", () => {
    register();
    const editor = editorFor({ items: ["One", "Two"] });
    render(<InspectorPanel editor={editor} />);
    fireEvent.click(
      group("Items").getByRole("button", { name: "Add to Items" })
    );
    expect(written(editor).items).toEqual(["One", "Two", ""]);
    // Each action starts from the list as last written, as it does when the
    // editor redraws between them: this stand-in's document never changes.
    fireEvent.click(
      group("Items").getByRole("button", { name: "Remove Item 1" })
    );
    expect(written(editor).items).toEqual(["Two", ""]);
    fireEvent.click(
      group("Items").getByRole("button", { name: "Move Item 2 up" })
    );
    expect(written(editor).items).toEqual(["", "Two"]);
    expect(editor.apply).toHaveBeenCalledTimes(3);
  });
});

/**
 * The panel over a document that takes each write, as the editor's does, so
 * what a move wrote is what the panel draws next.
 */
function Live({ items }: { items: unknown[] }): React.JSX.Element {
  const [props, setProps] = React.useState<Record<string, unknown>>({
    items,
  });
  const editor = React.useMemo(() => {
    const made = editorFor(props);
    made.apply.mockImplementation(
      (op: { patch: { props: Record<string, unknown> } }) => {
        setProps(op.patch.props);
        return made.document;
      }
    );
    return made;
  }, [props]);
  return <InspectorPanel editor={editor} />;
}

/** The text each item's field holds, in order. */
const drawn = (): string[] =>
  group("Items")
    .getAllByRole("textbox")
    .map(field => (field as HTMLInputElement).value);

/** The item rows the panel marks as just moved, by their names. */
const highlighted = (): string[] =>
  Array.from(document.querySelectorAll("[data-moved]")).map(
    row => row.getAttribute("aria-label") ?? ""
  );

/** What the list's live region says. */
const said = (): string => group("Items").getByRole("status").textContent ?? "";

/** A drag's data, held as a browser holds it between its events. */
function dragData() {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    types: [] as string[],
    effectAllowed: "",
    dropEffect: "",
  };
}

describe("an item with no text", () => {
  it('shows a muted "Empty item" in its field, and only while it has none', () => {
    register();
    render(<InspectorPanel editor={editorFor({ items: ["", "Two"] })} />);
    // Found by its name, "Item 1": the hint is not what the item is called.
    const empty = group("Items").getByRole("textbox", {
      name: "Item 1",
    }) as HTMLInputElement;
    const filled = group("Items").getByRole("textbox", {
      name: "Item 2",
    }) as HTMLInputElement;
    // A placeholder: the field's own muted hint, which is never its value.
    expect(empty.placeholder).toBe("Empty item");
    expect(empty.value).toBe("");
    expect(filled.value).toBe("Two");
    // Typed into, it is no longer empty: the hint is the browser's to hide.
    expect(filled.placeholder).toBe("Empty item");
  });

  it("stores an empty item as empty text, never the word shown in it", () => {
    register();
    const editor = editorFor({ items: ["One"] });
    render(<InspectorPanel editor={editor} />);
    fireEvent.click(
      group("Items").getByRole("button", { name: "Add to Items" })
    );
    expect(written(editor).items).toEqual(["One", ""]);
    expect(JSON.stringify(written(editor))).not.toContain("Empty item");
  });

  it('publishes a List whose item the panel left empty with no "Empty item" on the page', async () => {
    // The real List block, edited in the panel, then drawn as a published
    // page draws it: the panel's word must not reach the page.
    registerBlocks([listBlock] as never, {
      source: "content-controls-array-test",
    });
    const node = {
      id: "l",
      type: "core/list",
      version: 1,
      props: { kind: "unordered", items: ["First"] },
    } as BlockNode;
    const editor = editorFor({});
    (editor as { document: BlockDocument }).document = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [node],
    } as BlockDocument;
    (editor as { selectedId: string }).selectedId = "l";
    (editor as { selection: unknown }).selection = {
      ids: ["l"],
      primary: "l",
    };
    render(<InspectorPanel editor={editor} />);
    const items = screen.getByRole("group", { name: "Items" });
    fireEvent.click(
      within(items).getByRole("button", { name: "Add to Items" })
    );
    expect(written(editor).items).toEqual(["First", ""]);
    const saved = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [{ ...node, props: { ...node.props, ...written(editor) } }],
    } as BlockDocument;
    // The page drawn from what the panel saved.
    const stream = await renderToReadableStream(
      <PageRenderer
        document={saved}
        blocks={createBlockResolver([listBlock] as never)}
      />
    );
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain("First");
    expect(html).not.toContain("Empty item");
  });
});

describe("moving an item", () => {
  it("highlights it at its new place and says where it went, by Move down", () => {
    register();
    render(<Live items={["", "Two", "Three"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(drawn()).toEqual(["Two", "", "Three"]);
    // The empty item moved: it is the one marked, at its new place.
    expect(highlighted()).toEqual(["Item 2"]);
    expect(said()).toBe("Moved to position 2");
  });

  it("highlights it at its new place and says where it went, by Move up", () => {
    register();
    render(<Live items={["", "", "First"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 3 up" }));
    fireEvent.click(screen.getByRole("button", { name: "Move Item 2 up" }));
    expect(drawn()).toEqual(["First", "", ""]);
    expect(highlighted()).toEqual(["Item 1"]);
    expect(said()).toBe("Moved to position 1");
  });

  it("keeps focus on the moved item, so the next press moves it again", () => {
    register();
    render(<Live items={["A", "B", "C"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Move Item 2 down" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Move Item 2 down" }));
    expect(drawn()).toEqual(["B", "C", "A"]);
    // At the end Move down is off, so focus stays on the item's Move up.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Move Item 3 up" })
    );
  });

  it("offers Move up on every item but the first, Move down on every item but the last", () => {
    register();
    render(<InspectorPanel editor={editorFor({ items: ["A", "B", "C"] })} />);
    const button = (name: string) =>
      screen.getByRole("button", { name }) as HTMLButtonElement;
    expect(button("Move Item 1 up").disabled).toBe(true);
    expect(button("Move Item 2 up").disabled).toBe(false);
    expect(button("Move Item 2 down").disabled).toBe(false);
    expect(button("Move Item 3 down").disabled).toBe(true);
  });

  it("moves an item dragged by its handle onto another, as Move up and Move down do", () => {
    register();
    render(<Live items={["First", "Second", "Third"]} />);
    const handles = Array.from(
      document.querySelectorAll(".nx-inspector__array-grip")
    );
    expect(handles).toHaveLength(3);
    const dataTransfer = dragData();
    fireEvent.dragStart(handles[0]!, { dataTransfer });
    const target = group("Items").getByRole("group", { name: "Item 3" });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(drawn()).toEqual(["Second", "Third", "First"]);
    expect(highlighted()).toEqual(["Item 3"]);
    expect(said()).toBe("Moved to position 3");
  });

  it("takes no drop that did not start at one of its own handles", () => {
    register();
    const editor = editorFor({ items: ["First", "Second"] });
    render(<InspectorPanel editor={editor} />);
    const target = group("Items").getByRole("group", { name: "Item 2" });
    const dataTransfer = dragData();
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(editor.apply).not.toHaveBeenCalled();
    expect(said()).toBe("");
  });

  it("lets the highlight go after a moment", () => {
    vi.useFakeTimers();
    register();
    render(<Live items={["A", "B"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(highlighted()).toEqual(["Item 2"]);
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(highlighted()).toEqual([]);
  });

  it("says nothing and marks nothing when the document refuses the move", () => {
    register();
    const editor = editorFor({ items: ["A", "B"] });
    editor.apply.mockReturnValueOnce(null);
    render(<InspectorPanel editor={editor} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(highlighted()).toEqual([]);
    expect(said()).toBe("");
  });

  it("drops the highlight once the list changes another way", () => {
    register();
    render(<Live items={["A", "B", "C"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    expect(highlighted()).toEqual(["Item 2"]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Item 1" }));
    expect(highlighted()).toEqual([]);
  });

  it("lets the highlight go when the move is undone, rather than mark another item", () => {
    register();
    const { rerender } = render(
      <InspectorPanel editor={editorFor({ items: ["A", "B", "C"] })} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    rerender(<InspectorPanel editor={editorFor({ items: ["B", "A", "C"] })} />);
    expect(highlighted()).toEqual(["Item 2"]);
    // Undo puts the list back: "B" now sits where the moved "A" was.
    rerender(<InspectorPanel editor={editorFor({ items: ["A", "B", "C"] })} />);
    expect(highlighted()).toEqual([]);
  });

  it("takes no drop dragged from another list's handle", () => {
    registerBlocks(
      [
        {
          name: "acme/two-lists",
          version: 1,
          description: "Two lists.",
          example: { props: {} },
          editor: { label: "Two lists" },
          props: {
            first: { role: "content", type: "array", of: "text" },
            second: { role: "content", type: "array", of: "text" },
          },
          render: () => null,
        },
      ] as never,
      { source: "content-controls-array-test" }
    );
    const editor = editorFor({});
    (editor as { document: BlockDocument }).document = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/two-lists",
          version: 1,
          props: { first: ["One", "Two"], second: ["Three", "Four"] },
        } as BlockNode,
      ],
    } as BlockDocument;
    render(<InspectorPanel editor={editor} />);
    const first = screen.getByRole("group", { name: "First" });
    const second = screen.getByRole("group", { name: "Second" });
    const dataTransfer = dragData();
    fireEvent.dragStart(
      first.querySelector(".nx-inspector__array-grip") as Element,
      { dataTransfer }
    );
    const target = within(second).getByRole("group", { name: "Item 2" });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    expect(editor.apply).not.toHaveBeenCalled();
    expect(within(second).getByRole("status").textContent).toBe("");
  });

  it("says a second move to the same place again, as a new announcement", () => {
    register();
    render(<Live items={["A", "B", "C"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Move Item 1 down" }));
    const first = group("Items").getByRole("status").firstElementChild;
    fireEvent.click(screen.getByRole("button", { name: "Move Item 3 up" }));
    const second = group("Items").getByRole("status").firstElementChild;
    expect(said()).toBe("Moved to position 2");
    // A new node, not the same text left in place: a screen reader reads an
    // addition to a live region, and text that did not change is no news.
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });
});

describe("a list of records", () => {
  it("draws each item's fields with their own controls and writes one field", () => {
    register();
    const editor = editorFor({
      fields: [
        { label: "Name", type: "text", required: true },
        { label: "Email", type: "email" },
      ],
    });
    render(<InspectorPanel editor={editor} />);
    const second = group("Item 2");
    const label = second.getByRole("textbox", { name: "Label" });
    expect((label as HTMLInputElement).value).toBe("Email");
    fireEvent.change(label, { target: { value: "Your email" } });
    fireEvent.blur(label);
    expect(written(editor).fields).toEqual([
      { label: "Name", type: "text", required: true },
      { label: "Your email", type: "email" },
    ]);
    // The other controls drew too.
    expect(second.getByRole("switch", { name: "Required" })).toBeDefined();
    // Two short options: a row of radio buttons rather than a menu.
    expect(second.getByRole("radiogroup", { name: "Type" })).toBeDefined();
  });

  it("lists an item field it has no control for, as the top level does", () => {
    register();
    render(
      <InspectorPanel
        editor={editorFor({ fields: [{ label: "Name", type: "text" }] })}
      />
    );
    const item = group("Item 1");
    expect(item.getByText("When")).toBeDefined();
    expect(item.getByText(/Not editable here \(datetime\)/)).toBeDefined();
  });

  it("draws lists nested only as deep as the engine's bound", () => {
    // Past the bound a relation search would refuse what was drawn, so the
    // list there is listed as not editable instead of drawn.
    const list = (name: string, item: Record<string, unknown>) => ({
      [name]: { type: "array", of: "object", item },
    });
    registerBlocks(
      [
        {
          name: "acme/deep",
          version: 1,
          description: "Nested lists.",
          example: { props: {} },
          editor: { label: "Deep" },
          props: list(
            "l0",
            list(
              "l1",
              list("l2", list("l3", list("l4", { t: { type: "text" } })))
            )
          ),
          render: () => null,
        },
      ] as never,
      { source: "content-controls-array-test" }
    );
    const document = {
      formatVersion: 1,
      kind: "page",
      nodes: [
        {
          id: "a",
          type: "acme/deep",
          version: 1,
          props: { l0: [{ l1: [{ l2: [{ l3: [{ l4: [{ t: "x" }] }] }] }] }] },
        },
      ],
    } as unknown as BlockDocument;
    const editor = editorFor({});
    (editor as { document: BlockDocument }).document = document;
    render(<InspectorPanel editor={editor} />);
    expect(screen.getByText("Not editable here (array).")).toBeDefined();
    // The control: the levels inside the bound are drawn as lists.
    expect(screen.getByRole("group", { name: "L3" })).toBeDefined();
  });

  it("says a list without an item schema can't be edited here", () => {
    register();
    render(<InspectorPanel editor={editorFor({ loose: [{ a: 1 }] })} />);
    expect(group("Loose").getByText(/can't be edited here/)).toBeDefined();
  });
});

describe("on a locked block", () => {
  it("offers no change", () => {
    register();
    render(
      <InspectorPanel
        editor={editorFor({ items: ["One"] }, { locked: true })}
      />
    );
    expect(
      (
        group("Items").getByRole("button", {
          name: "Add to Items",
        }) as HTMLButtonElement
      ).disabled
    ).toBe(true);
    expect(
      (
        group("Items").getByRole("textbox", {
          name: "Item 1",
        }) as HTMLInputElement
      ).disabled
    ).toBe(true);
  });
});
