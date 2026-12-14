// @vitest-environment jsdom

/**
 * "Start typing" on an empty page: the page's title as its Heading 1 and a
 * Rich text block under it, added as one step, the text block selected and
 * opened for typing once the canvas draws it.
 *
 * What each rules out:
 *
 * - offered beside "Add a block" and the saved-section button, first, on a
 *   page only: a component, a section or a template has no title to head it
 *   with, and keeps its own start;
 * - the title as a Heading 1, then an empty Rich text block, at the top
 *   level, and a single Undo empties the page again (two steps would leave a
 *   lone heading after one Undo);
 * - the cursor goes to the text block, not the heading: the title is already
 *   typed, and the author's next words are the page's text;
 * - a page with no title yet gets the text block alone, never an empty
 *   heading;
 * - not offered where a lock refuses the insert, so the button never
 *   promises what the page won't take.
 *
 * jsdom has no rich-text editor, so "the cursor in it" is the host's way into
 * typing (`onEditText`) called with the text block once the canvas draws it;
 * the caret itself is the end-to-end suite's.
 *
 * @module page-inserters.typing.test
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { createElement } from "react";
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

import { VERB_WORDS } from "../glossary";
import { useEditorState, type EditorState } from "../store/editor-state";

import { Canvas } from "./canvas";
import { HoveredBlockProvider } from "./hovered-block";
import { PageInserters } from "./page-inserters";

afterEach(cleanup);

// jsdom lays nothing out: every element generates one box.
beforeEach(() => {
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => {
    const list = [new DOMRect()];
    return Object.assign(list, {
      item: (index: number) => list[index] ?? null,
    }) as unknown as DOMRectList;
  });
});
afterEach(() => vi.restoreAllMocks());

const EMPTY_PASSAGE = {
  root: { type: "root", children: [{ type: "paragraph", children: [] }] },
};

beforeAll(() => {
  clearBlocks();
  registerBlocks(
    [
      {
        name: "core/heading",
        version: 1,
        description: "A title.",
        editor: { label: "Heading" },
        props: {
          text: { label: "Text", type: "text", inline: true },
          level: { label: "Level", type: "select", options: ["h1", "h2"] },
        },
        defaultProps: { text: "", level: "h2" },
        example: { props: { text: "A section title", level: "h2" } },
        render: ({
          className,
          props,
        }: {
          className: string;
          props: { text?: string; level?: string };
        }) => createElement(props.level ?? "h2", { className }, props.text),
      },
      {
        name: "core/rich-text",
        version: 1,
        description: "Text with bold, links, lists and headings.",
        editor: { label: "Rich text" },
        props: {
          content: { label: "Text", type: "richText", inline: true },
        },
        defaultProps: { content: EMPTY_PASSAGE },
        example: { props: { content: EMPTY_PASSAGE } },
        render: ({ className }: { className: string }) =>
          createElement("div", { className }),
      },
    ] as never,
    { source: "page-inserters-typing-test" }
  );
});
afterAll(clearBlocks);

const PAGE: BlockDocument = { formatVersion: 1, kind: "page", nodes: [] };

interface Mounted {
  readonly editor: () => EditorState;
  readonly onEditText: ReturnType<typeof vi.fn>;
}

function Harness({
  initial,
  title,
  refuse,
  onEditor,
  onEditText,
}: {
  readonly initial: BlockDocument;
  readonly title: string | undefined;
  readonly refuse: boolean;
  readonly onEditor: (editor: EditorState) => void;
  readonly onEditText: (nodeId: string) => boolean;
}): React.JSX.Element {
  const editor = useEditorState({ initialDocument: initial });
  onEditor(editor);
  const typingEditor = refuse
    ? { ...editor, lockRefusalFor: () => ({}) as never }
    : editor;
  return (
    <HoveredBlockProvider>
      <Canvas
        document={editor.document}
        siteStyles={{ breakpoints: { viewport: [], container: [] } }}
        overlay={
          <PageInserters
            document={editor.document}
            start={{
              ...(title === undefined ? {} : { title }),
              onStart: () => undefined,
              onSavedSection: () => undefined,
              typing: { editor: typingEditor, onEditText },
            }}
            onAddAfter={() => undefined}
          />
        }
      />
    </HoveredBlockProvider>
  );
}

function mount(
  options: {
    initial?: BlockDocument;
    title?: string;
    refuse?: boolean;
  } = {}
): Mounted {
  let latest: EditorState | undefined;
  const onEditText = vi.fn((_nodeId: string) => true);
  render(
    <Harness
      initial={options.initial ?? PAGE}
      title={"title" in options ? options.title : "Privacy policy"}
      refuse={options.refuse ?? false}
      onEditor={editor => (latest = editor)}
      onEditText={onEditText}
    />
  );
  return {
    editor: () => {
      if (latest === undefined) throw new Error("not rendered");
      return latest;
    },
    onEditText,
  };
}

const typingButton = () =>
  screen.queryByRole("button", { name: "Start typing" });

describe("Start typing on an empty page", () => {
  it("is offered first, beside Add a block and the saved-section button", async () => {
    mount();
    await act(async () => undefined);
    const actions = document.querySelector(".nx-page-start__actions");
    const names = [...(actions?.querySelectorAll("button") ?? [])].map(
      button => button.textContent
    );
    expect(names).toEqual([
      "Start typing",
      "Add a block",
      // The saved-section button's words, whatever the glossary calls it.
      VERB_WORDS.addSavedSection,
    ]);
  });

  it("adds the title as a Heading 1 and a Rich text block, as one step to undo", async () => {
    const { editor } = mount();
    await act(async () => undefined);
    const button = typingButton();
    expect(button).not.toBeNull();
    act(() => {
      fireEvent.click(button as HTMLElement);
    });
    const [heading, text] = editor().document.nodes as BlockNode[];
    expect(editor().document.nodes).toHaveLength(2);
    expect(heading?.type).toBe("core/heading");
    expect(heading?.props).toMatchObject({
      text: "Privacy policy",
      level: "h1",
    });
    expect(text?.type).toBe("core/rich-text");
    expect(text?.props).toEqual({ content: EMPTY_PASSAGE });
    // One Undo, and the page is empty again with its start area back.
    await act(async () => {
      await editor().undo();
    });
    expect(editor().document.nodes).toHaveLength(0);
    expect(typingButton()).not.toBeNull();
  });

  it("selects the text block and opens it for typing once the canvas draws it", async () => {
    const { editor, onEditText } = mount();
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    const text = editor().document.nodes[1];
    expect(text?.type).toBe("core/rich-text");
    expect(editor().selectedId).toBe(text?.id);
    expect(onEditText).toHaveBeenCalledTimes(1);
    expect(onEditText).toHaveBeenCalledWith(text?.id);
  });

  it("adds the text block alone on a page with no title yet", async () => {
    const { editor, onEditText } = mount({ title: "  " });
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    const nodes = editor().document.nodes;
    expect(nodes.map(node => node.type)).toEqual(["core/rich-text"]);
    expect(onEditText).toHaveBeenCalledWith(nodes[0]?.id);
  });

  it.each(["component", "pattern", "template"])(
    "is not offered on an empty %s, which has no title to head",
    async kind => {
      mount({ initial: { formatVersion: 1, kind, nodes: [] } as never });
      await act(async () => undefined);
      expect(screen.getByRole("button", { name: "Add a block" })).toBeTruthy();
      expect(typingButton()).toBeNull();
    }
  );

  it("is not offered where a lock refuses the insert", async () => {
    mount({ refuse: true });
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Add a block" })).toBeTruthy();
    expect(typingButton()).toBeNull();
  });
});
