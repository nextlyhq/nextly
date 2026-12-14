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
 * - the title as a Heading 1, then an empty Rich text block, in a Section
 *   (the site's content width and gutter, rather than text against the
 *   page's edges), and a single Undo empties the page again; on a site with
 *   no Section block, the two at the page's top;
 * - the cursor goes to the text block, not the heading: the title is already
 *   typed, and the author's next words are the page's text;
 * - a page with no title yet gets the text block alone, never an empty
 *   heading;
 * - the text block is opened only once the canvas draws it (opened from the
 *   press, before the block exists, the host would find nothing to type
 *   in);
 * - where the host can't open it for typing, focus goes to the canvas
 *   rather than being lost with the start area's button (WCAG 2.4.3);
 * - an insert the editor refuses (a lock) changes nothing and opens
 *   nothing;
 * - a field that names the blocks it accepts gets only those: no Section
 *   where it accepts none, no heading where it accepts no Heading, and no
 *   Start typing where it accepts no Rich text, since the save would refuse
 *   the page.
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
import { CanvasFrameProvider } from "./canvas-frame-context";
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

/** The Section block, a band of the page holding any blocks. */
const SECTION = {
  name: "core/section",
  version: 1,
  description: "A full-width band of the page.",
  editor: { label: "Section" },
  props: {},
  defaultProps: { as: "section", contained: true },
  example: { props: { as: "section", contained: true } },
  slots: { children: {} },
  render: ({
    className,
    renderSlot,
  }: {
    className: string;
    renderSlot: (name: string) => React.ReactNode;
  }) => createElement("section", { className }, renderSlot("children")),
};

/** Registers the heading and the text, and the Section unless not. */
function registerTypingBlocks(withSection: boolean): void {
  clearBlocks();
  registerBlocks(
    [
      ...(withSection ? [SECTION] : []),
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
}

beforeAll(() => registerTypingBlocks(true));
afterAll(clearBlocks);

/** What Start typing added: the Section and the blocks in it. */
function started(editor: EditorState): {
  readonly section: BlockNode | undefined;
  readonly inside: readonly BlockNode[];
} {
  const [section] = editor.document.nodes as BlockNode[];
  return { section, inside: section?.slots?.children ?? [] };
}

const PAGE: BlockDocument = { formatVersion: 1, kind: "page", nodes: [] };

interface Mounted {
  readonly editor: () => EditorState;
  readonly onEditText: ReturnType<typeof vi.fn>;
  /** For each call of `onEditText`, whether the canvas drew its block yet. */
  readonly drawnWhenOpened: boolean[];
}

function Harness({
  initial,
  title,
  refuse,
  admits,
  onEditor,
  onEditText,
}: {
  readonly initial: BlockDocument;
  readonly title: string | undefined;
  readonly refuse: boolean;
  readonly admits: ((type: string) => boolean) | undefined;
  readonly onEditor: (editor: EditorState) => void;
  readonly onEditText: (nodeId: string) => boolean;
}): React.JSX.Element {
  const editor = useEditorState({ initialDocument: initial });
  onEditor(editor);
  // A refused insert, as `applyAll` answers one a lock forbids.
  const typingEditor = refuse ? { ...editor, applyAll: () => null } : editor;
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
              typing: {
                editor: typingEditor,
                onEditText,
                ...(admits === undefined ? {} : { admits }),
              },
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
    /** The blocks the field accepts; absent, every block. */
    admits?: (type: string) => boolean;
    /** What the host's way into typing answers. */
    opens?: boolean;
    /** The canvas's frame, where focus goes when typing can't begin. */
    frame?: HTMLIFrameElement;
  } = {}
): Mounted {
  let latest: EditorState | undefined;
  const drawnWhenOpened: boolean[] = [];
  const onEditText = vi.fn((nodeId: string) => {
    drawnWhenOpened.push(
      document.querySelector(`[data-nx-node="${nodeId}"]`) !== null
    );
    return options.opens ?? true;
  });
  const harness = (
    <Harness
      initial={options.initial ?? PAGE}
      title={"title" in options ? options.title : "Privacy policy"}
      refuse={options.refuse ?? false}
      admits={options.admits}
      onEditor={editor => (latest = editor)}
      onEditText={onEditText}
    />
  );
  render(
    options.frame === undefined ? (
      harness
    ) : (
      <CanvasFrameProvider frame={options.frame}>{harness}</CanvasFrameProvider>
    )
  );
  return {
    editor: () => {
      if (latest === undefined) throw new Error("not rendered");
      return latest;
    },
    onEditText,
    drawnWhenOpened,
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

  it("adds the title as a Heading 1 and a Rich text block in a Section, as one step to undo", async () => {
    const { editor } = mount();
    await act(async () => undefined);
    const button = typingButton();
    expect(button).not.toBeNull();
    act(() => {
      fireEvent.click(button as HTMLElement);
    });
    expect(editor().document.nodes).toHaveLength(1);
    const { section, inside } = started(editor());
    expect(section?.type).toBe("core/section");
    expect(section?.props).toEqual({ as: "section", contained: true });
    expect(inside).toHaveLength(2);
    const [heading, text] = inside;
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
    const { editor, onEditText, drawnWhenOpened } = mount();
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    const text = started(editor()).inside[1];
    expect(text?.type).toBe("core/rich-text");
    expect(editor().selectedId).toBe(text?.id);
    expect(onEditText).toHaveBeenCalledTimes(1);
    expect(onEditText).toHaveBeenCalledWith(text?.id);
    // Opened once the canvas drew it, not from the press.
    expect(drawnWhenOpened).toEqual([true]);
  });

  it.each([
    ["can't be opened for typing", false],
    // The host's answer is true as soon as it starts loading the text
    // editor, which arrives later, or never when its load fails: focus is
    // already on the canvas by then, not on the button that went.
    ["is opened by an editor still loading, or failing to", true],
  ])(
    "moves focus to the canvas where the text block %s",
    async (_case, opens) => {
      const frame = document.createElement("iframe");
      document.body.append(frame);
      try {
        const { editor, onEditText } = mount({ opens, frame });
        await act(async () => undefined);
        const button = typingButton() as HTMLElement;
        button.focus();
        act(() => {
          fireEvent.click(button);
        });
        await act(async () => undefined);
        expect(started(editor()).inside).toHaveLength(2);
        expect(onEditText).toHaveBeenCalledTimes(1);
        // The button went with the page's emptiness; focus didn't go with it.
        expect(button.isConnected).toBe(false);
        expect(document.activeElement).toBe(frame);
      } finally {
        frame.remove();
      }
    }
  );

  it("adds the text block alone on a page with no title yet", async () => {
    const { editor, onEditText } = mount({ title: "  " });
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    const { inside } = started(editor());
    expect(inside.map(node => node.type)).toEqual(["core/rich-text"]);
    expect(onEditText).toHaveBeenCalledWith(inside[0]?.id);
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

  it("changes nothing and opens nothing where the editor refuses the insert", async () => {
    const { editor, onEditText } = mount({ refuse: true });
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    expect(editor().document.nodes).toHaveLength(0);
    expect(editor().selectedId).toBeNull();
    expect(onEditText).not.toHaveBeenCalled();
    expect(typingButton()).not.toBeNull();
  });
});

describe("Start typing on a site with no Section block", () => {
  beforeAll(() => registerTypingBlocks(false));
  afterAll(() => registerTypingBlocks(true));

  it("adds the heading and the text block at the page's top", async () => {
    const { editor, onEditText } = mount();
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    const nodes = editor().document.nodes;
    expect(nodes.map(node => node.type)).toEqual([
      "core/heading",
      "core/rich-text",
    ]);
    expect(onEditText).toHaveBeenCalledWith(nodes[1]?.id);
  });
});

describe("Start typing in a field that names the blocks it accepts", () => {
  const only =
    (...types: string[]) =>
    (type: string): boolean =>
      types.includes(type);

  async function press(
    admits: (type: string) => boolean
  ): Promise<EditorState> {
    const { editor } = mount({ admits });
    await act(async () => undefined);
    act(() => {
      fireEvent.click(typingButton() as HTMLElement);
    });
    await act(async () => undefined);
    return editor();
  }

  it("leaves out the Section where the field accepts none", async () => {
    const editor = await press(only("core/heading", "core/rich-text"));
    expect(editor.document.nodes.map(node => node.type)).toEqual([
      "core/heading",
      "core/rich-text",
    ]);
  });

  it("leaves out the heading where the field accepts no Heading", async () => {
    const editor = await press(only("core/section", "core/rich-text"));
    expect(started(editor).section?.type).toBe("core/section");
    expect(started(editor).inside.map(node => node.type)).toEqual([
      "core/rich-text",
    ]);
  });

  it("is not offered where the field accepts no Rich text", async () => {
    mount({ admits: only("core/section", "core/heading") });
    await act(async () => undefined);
    expect(screen.getByRole("button", { name: "Add a block" })).toBeTruthy();
    expect(typingButton()).toBeNull();
  });
});
