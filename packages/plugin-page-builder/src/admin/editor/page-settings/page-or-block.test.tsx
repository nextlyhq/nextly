// @vitest-environment jsdom
/**
 * The right panel's "Page settings | Block" choice, over a real editor state:
 * what it shows with nothing and with a block selected, that Page settings
 * beside a block keeps the block selected and its panel as it was, and what
 * brings Block back. And which documents and selections are offered it.
 */
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { useEditorState, type EditorState } from "@nextlyhq/builder/shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { offersPageOrBlock } from "../inspector/editor-inspector";

import { PageOrBlock } from "./page-or-block";
import { PanelSection } from "./panel-section";

afterEach(cleanup);

const PAGE = {
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "page",
  nodes: [
    { id: "a", type: "acme/card", version: 1, props: {} },
    { id: "b", type: "acme/card", version: 1, props: {} },
  ],
} as BlockDocument;

const pageSettings = (
  <section aria-label="Page settings">
    <PanelSection heading="Publishing">
      <p>Not scheduled</p>
    </PanelSection>
  </section>
);

/** The inspector, standing in: the page's settings, or the selected block. */
function Inspector({ editor }: { editor: EditorState }): React.JSX.Element {
  if (editor.selectedId === null) return pageSettings;
  return (
    <section aria-label={`Block ${editor.selectedId}`}>
      <input aria-label="Half typed" />
    </section>
  );
}

function mount({ offered = true }: { offered?: boolean } = {}): {
  editor: () => EditorState;
  onShowPage: ReturnType<typeof vi.fn>;
} {
  const seen: { editor?: EditorState } = {};
  const onShowPage = vi.fn();
  function Host(): React.JSX.Element {
    const editor = useEditorState({ initialDocument: PAGE });
    seen.editor = editor;
    return (
      <PageOrBlock
        editor={editor}
        onShowPage={onShowPage}
        {...(offered ? { pageSettings } : {})}
      >
        <Inspector editor={editor} />
      </PageOrBlock>
    );
  }
  render(<Host />);
  return { editor: () => seen.editor!, onShowPage };
}

const page = () => screen.getByRole("button", { name: "Page settings" });
const block = () => screen.getByRole("button", { name: "Block" });
const pressed = (button: HTMLElement) => button.getAttribute("aria-pressed");
/** The regions on screen: one kept hidden is in no accessibility tree. */
const shown = (name: string) => screen.queryByRole("region", { name });

describe("the right panel's Page settings | Block choice", () => {
  it("chooses Page settings with nothing selected, and says why Block waits", () => {
    const { editor } = mount();
    expect(pressed(page())).toBe("true");
    expect(pressed(block())).toBe("false");
    expect(block().getAttribute("aria-disabled")).toBe("true");
    expect(block().title).toBe("Select a block on the page first");
    expect(shown("Page settings")).not.toBeNull();

    fireEvent.click(block());
    expect(pressed(page())).toBe("true");
    expect(editor().selection.ids).toEqual([]);
  });

  it("shows a selected block, and the page's settings beside it with the block still selected", () => {
    const { editor, onShowPage } = mount();
    act(() => editor().select("a"));
    expect(pressed(block())).toBe("true");
    expect(shown("Block a")).not.toBeNull();
    expect(shown("Page settings")).toBeNull();

    fireEvent.click(page());
    expect(pressed(page())).toBe("true");
    expect(shown("Page settings")).not.toBeNull();
    expect(shown("Block a")).toBeNull();
    // The canvas keeps the block selected.
    expect(editor().selectedId).toBe("a");
    expect(onShowPage).toHaveBeenCalledTimes(1);

    fireEvent.click(block());
    expect(shown("Block a")).not.toBeNull();
    expect(shown("Page settings")).toBeNull();
  });

  it("keeps the block's panel as it was while the page's settings show", () => {
    const { editor } = mount();
    act(() => editor().select("a"));
    fireEvent.change(screen.getByLabelText("Half typed"), {
      target: { value: "Our pl" },
    });
    fireEvent.click(page());
    fireEvent.click(block());
    expect(screen.getByLabelText("Half typed")).toHaveProperty(
      "value",
      "Our pl"
    );
  });

  it("shows Block again for another block, and for the same one selected later", () => {
    const { editor } = mount();
    act(() => editor().select("a"));
    fireEvent.click(page());
    act(() => editor().select("b"));
    expect(pressed(block())).toBe("true");
    expect(shown("Block b")).not.toBeNull();

    // Chosen beside b, left, and b selected again.
    fireEvent.click(page());
    act(() => editor().select(null));
    act(() => editor().select("b"));
    expect(pressed(block())).toBe("true");
  });

  it("shows Block again for a setting asked for on the same block", () => {
    const { editor } = mount();
    act(() => editor().select("a"));
    fireEvent.click(page());
    act(() => editor().askSortField("a"));
    expect(pressed(block())).toBe("true");
    expect(shown("Block a")).not.toBeNull();
  });

  it("keeps Page settings chosen as an edit of the document lands", () => {
    const { editor } = mount();
    act(() => editor().select("a"));
    fireEvent.click(page());
    let applied: BlockDocument | null = null;
    act(() => {
      applied = editor().apply({
        kind: "update",
        id: "a",
        patch: { props: { title: "Plans" } },
      });
    });
    expect(applied).not.toBeNull();
    expect(pressed(page())).toBe("true");
  });

  it("keeps a section folded as the page's settings leave and come back", () => {
    const { editor } = mount();
    fireEvent.click(screen.getByRole("button", { name: "Publishing" }));
    act(() => editor().select("a"));
    act(() => editor().select(null));
    expect(
      screen
        .getByRole("button", { name: "Publishing" })
        .getAttribute("aria-expanded")
    ).toBe("false");
  });

  it("draws the panel alone where no choice is offered", () => {
    const { editor } = mount({ offered: false });
    expect(screen.queryByRole("button", { name: "Block" })).toBeNull();
    act(() => editor().select("a"));
    expect(screen.queryByRole("button", { name: "Block" })).toBeNull();
    expect(shown("Block a")).not.toBeNull();
  });
});

describe("where the choice is offered", () => {
  type View = Parameters<typeof offersPageOrBlock>[0];
  const view = (over: Record<string, unknown> = {}): View =>
    ({
      set: undefined,
      initialDocument: { kind: "page" },
      editor: { selectedId: null },
      regionEditing: { area: undefined },
      selectedRegion: { card: undefined },
      lookEditing: { look: null },
      ...over,
    }) as unknown as View;
  const withBlock = { editor: { selectedId: "a" } };

  it("is offered on a page, with or without a block selected", () => {
    expect(offersPageOrBlock(view())).toBe(true);
    expect(offersPageOrBlock(view(withBlock))).toBe(true);
  });

  it.each(["component", "pattern", "template"])(
    "is not offered on a %s",
    kind => {
      const initialDocument = { kind };
      expect(offersPageOrBlock(view({ initialDocument }))).toBe(false);
      expect(offersPageOrBlock(view({ initialDocument, ...withBlock }))).toBe(
        false
      );
    }
  );

  it("is not offered on a set's screen", () => {
    expect(offersPageOrBlock(view({ set: { id: "main" } }))).toBe(false);
  });

  it("is not offered beside a header or footer, selected or edited in place", () => {
    expect(
      offersPageOrBlock(view({ selectedRegion: { card: { area: "header" } } }))
    ).toBe(false);
    expect(
      offersPageOrBlock(
        view({ regionEditing: { area: "header" }, ...withBlock })
      )
    ).toBe(false);
  });

  it("is not offered beside a style edited on its own, and is once a block is selected", () => {
    const lookEditing = { look: { id: "card" } };
    expect(offersPageOrBlock(view({ lookEditing }))).toBe(false);
    expect(offersPageOrBlock(view({ lookEditing, ...withBlock }))).toBe(true);
  });
});
