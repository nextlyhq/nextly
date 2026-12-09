// @vitest-environment jsdom
/**
 * The one-time hint on a collection template's canvas: the first plain text
 * typed into a block draws "Same text on every post. Connect it to a field?"
 * beside it, with "Connect to a field", which opens the field picker for that
 * text, and "Keep it". Shown once for a person, ever: remembered in their
 * preference store the moment it shows.
 */
import {
  applyOps,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BuilderOp,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render as renderIn,
  screen,
  within,
} from "@testing-library/react";
import { ShortcutProvider, useShortcuts } from "@nextlyhq/ui";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { BindingFieldSource } from "../bindings/binding-services";
import type { EditorState } from "../store/editor-state";
import type { ContentServices } from "../inspector/content/content-controls";
import { CANVAS_ROOT_CLASS, type PreferenceStore } from "../shell-state";

import { CHROME_ATTRIBUTE } from "./canvas-chrome";
import {
  hintBox,
  REPEATED_TEXT_WORDS,
  RepeatedTextHint,
} from "./repeated-text-hint";
import type { InlineTextEditing } from "./use-inline-text";

/** Rendered inside the shortcut manager, as the editor always is. */
const render = (ui: React.ReactElement) =>
  renderIn(ui, { wrapper: ShortcutProvider });

// The host's on-screen band, watched as the canvas's other overlays watch it:
// its subscriptions are kept, so a case can say the band moved.
const bandMoves = vi.hoisted(() => ({ calls: [] as (() => void)[] }));
vi.mock("./canvas-geometry-watch", async original => {
  const real = await original<typeof import("./canvas-geometry-watch")>();
  return {
    ...real,
    watchScreenBand: (
      _root: HTMLElement,
      _frame: HTMLIFrameElement | null,
      moved: () => void
    ) => {
      bandMoves.calls.push(moved);
      return () => {
        bandMoves.calls = bandMoves.calls.filter(each => each !== moved);
      };
    },
  };
});

const toastSuccess = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("@nextlyhq/ui", async original => ({
  ...(await original<typeof import("@nextlyhq/ui")>()),
  toast: { success: toastSuccess, error: toastError, dismiss: vi.fn() },
}));

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
});

beforeEach(() => {
  // The core blocks, whose Text the hint reads the text prop's schema of.
  registerBlocks(coreBlocks as never, { source: "core" });
  // jsdom lays nothing out: every element is drawn at a 640 by 40 box.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 640, 40)
  );
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => {
    const boxes = [new DOMRect(0, 0, 640, 40)];
    return Object.assign(boxes, {
      item: (i: number) => boxes[i] ?? null,
    }) as unknown as DOMRectList;
  });
});

afterEach(() => {
  cleanup();
  clearBlocks();
  vi.restoreAllMocks();
  toastSuccess.mockReset();
  toastError.mockReset();
});

const page = (...nodes: BlockNode[]): BlockDocument => ({
  formatVersion: DOCUMENT_FORMAT_VERSION,
  kind: "template",
  nodes,
});

const text = (id: string, words = ""): BlockNode => ({
  id,
  type: "core/text",
  version: 1,
  props: { text: words },
});

const DOCUMENT = page(text("t"), text("u", "Already here"));

/** An editor at `document` with `selected` selected, applying what it is given. */
function editorAt(
  document: BlockDocument,
  selected: string | null,
  overrides: Partial<EditorState> = {}
): EditorState {
  return {
    document,
    selectedId: selected,
    selection: {
      ids: selected === null ? [] : [selected],
      primary: selected,
    },
    undoDepth: 0,
    canRedo: false,
    apply: vi.fn((op: BuilderOp) => applyOps(document, [op]).document),
    select: vi.fn(),
    lockRefusalFor: () => undefined,
    composed: () => undefined,
    ...overrides,
  } as unknown as EditorState;
}

/** A person's preference store, kept in memory, its value readable. */
function storeOf(initial: string | null = null): PreferenceStore & {
  value: string | null;
} {
  const store = {
    value: initial,
    read: () => store.value,
    write: (next: string) => {
      store.value = next;
    },
  };
  return store;
}

/** The post's fields, as the template's binding read lists them. */
const SOURCES: readonly BindingFieldSource[] = [
  {
    binding: { source: "entry" },
    label: "Post",
    fields: [
      { name: "title", type: "text", public: true, preview: "Hello world" },
      { name: "excerpt", type: "text", public: true, preview: "A first post" },
    ],
  },
];

const SERVICES: ContentServices = {
  listBindingFields: async () => SOURCES,
};

const typingIn = (prop = "text"): InlineTextEditing => ({
  nodeId: "t",
  prop,
});

/** The canvas, block `t` open for typing as the inline editor opens one. */
function Canvas({
  editor,
  editing,
  seen,
  hidden,
}: {
  readonly editor: EditorState;
  readonly editing: InlineTextEditing | null;
  readonly seen: PreferenceStore | undefined;
  readonly hidden?: boolean;
}): React.JSX.Element {
  return (
    <div className={CANVAS_ROOT_CLASS}>
      <div
        dangerouslySetInnerHTML={{
          __html:
            '<div data-nx-node="t"><p data-testid="typed" data-nx-editing="text" contenteditable="plaintext-only"></p></div><div data-nx-node="u"><p>Already here</p></div>',
        }}
      />
      <RepeatedTextHint
        editor={editor}
        editing={editing}
        entry="post"
        seen={seen}
        services={SERVICES}
        {...(hidden === undefined ? {} : { hidden })}
      />
    </div>
  );
}

/** Type `words` into the open text, as the browser reports it. */
function type(words: string): void {
  const typed = screen.getByTestId("typed");
  act(() => {
    typed.textContent = words;
    fireEvent.input(typed);
  });
}

const hint = () => screen.queryByText(REPEATED_TEXT_WORDS.hint("post"));

describe("the repeated-text hint", () => {
  it("shows beside the block once plain text is typed, and not before", () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    expect(hint()).toBeNull();
    type("Written by the Field Notes team");
    expect(hint()?.textContent).toBe(
      "Same text on every post. Connect it to a field?"
    );
    expect(screen.getByRole("button", { name: "Keep it" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Connect to a field" })
    ).toBeDefined();
  });

  it("says the collection's own word for an entry", () => {
    render(
      <div className={CANVAS_ROOT_CLASS}>
        <div
          dangerouslySetInnerHTML={{
            __html:
              '<div data-nx-node="t"><p data-testid="typed" data-nx-editing="text"></p></div>',
          }}
        />
        <RepeatedTextHint
          editor={editorAt(DOCUMENT, "t")}
          editing={typingIn()}
          entry="event"
          seen={storeOf()}
          services={SERVICES}
        />
      </div>
    );
    type("Doors open at seven");
    expect(
      screen.getByText("Same text on every event. Connect it to a field?")
    ).toBeDefined();
  });

  it("claims only its own box's presses, never the canvas's", () => {
    const { container } = render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    type("Hello");
    expect(container.querySelectorAll(`[${CHROME_ATTRIBUTE}]`)).toHaveLength(1);
    expect(
      container
        .querySelector("[data-repeated-text-hint]")
        ?.hasAttribute(CHROME_ATTRIBUTE)
    ).toBe(true);
  });

  it("hears typing inside the rich-text editor a Text block's line is edited in", () => {
    render(
      <div className={CANVAS_ROOT_CLASS}>
        <div
          dangerouslySetInnerHTML={{
            __html:
              '<div data-nx-node="t"><div data-nx-editing="text"><div data-testid="typed" contenteditable="true"></div></div></div>',
          }}
        />
        <RepeatedTextHint
          editor={editorAt(DOCUMENT, "t")}
          editing={typingIn()}
          entry="post"
          seen={storeOf()}
          services={SERVICES}
        />
      </div>
    );
    type("Written by the team");
    expect(hint()).not.toBeNull();
  });

  it("says nothing for typing that leaves the text empty", () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    type("   ");
    expect(hint()).toBeNull();
  });

  it("says nothing while no text is open for typing (the control)", () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={null}
        seen={storeOf()}
      />
    );
    type("Hello");
    expect(hint()).toBeNull();
  });

  it("says nothing for a component's own text, which is the component's to connect", () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={{
          ...typingIn(),
          exposure: {
            nodeId: "t",
            prop: "text",
            exposureId: "x1",
          } as unknown as NonNullable<InlineTextEditing["exposure"]>,
        }}
        seen={storeOf()}
      />
    );
    type("Hello");
    expect(hint()).toBeNull();
  });

  it("draws nothing while hidden, and is not used up by typing meanwhile", () => {
    const seen = storeOf();
    const view = render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
        hidden
      />
    );
    type("Hello");
    expect(hint()).toBeNull();
    // Not remembered as seen: it was never shown.
    expect(seen.value).toBeNull();
    // Shown once nothing hides it, to the same person.
    view.rerender(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    type("Hello again");
    expect(hint()).not.toBeNull();
  });
});

describe("shown once for a person", () => {
  it("is remembered only once it can be seen, not while its block is off the canvas", () => {
    const seen = storeOf();
    // The text open for typing, but its block not laid out on the canvas
    // (scrolled away): nothing can be placed beside it.
    const view = render(
      <div className={CANVAS_ROOT_CLASS}>
        <div
          dangerouslySetInnerHTML={{
            __html:
              '<p data-testid="typed" data-nx-editing="text" contenteditable="plaintext-only"></p>',
          }}
        />
        <RepeatedTextHint
          editor={editorAt(DOCUMENT, "t")}
          editing={typingIn()}
          entry="post"
          seen={seen}
          services={SERVICES}
        />
      </div>
    );
    type("Hello");
    expect(hint()).toBeNull();
    expect(seen.value).toBeNull();
    view.unmount();
    // Back on the canvas: shown, and remembered then.
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    type("Hello again");
    expect(hint()).not.toBeNull();
    expect(seen.value).not.toBeNull();
  });

  it("is remembered from the moment it shows", () => {
    const seen = storeOf();
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    expect(seen.value).toBeNull();
    type("Hello");
    expect(seen.value).not.toBeNull();
  });

  it("never shows again once seen, in this editor or the next", () => {
    const seen = storeOf();
    const first = render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    type("Hello");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(hint()).toBeNull();
    // More typing in this editor: nothing.
    type("Hello again");
    expect(hint()).toBeNull();
    first.unmount();
    // A new editor, as after a reload, with the same person's store.
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    type("Another line");
    expect(hint()).toBeNull();
  });

  it("never shows to a person who has seen it (the store says so)", () => {
    const seen = storeOf();
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={seen}
      />
    );
    type("Hello");
    const remembered = seen.value;
    cleanup();
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf(remembered)}
      />
    );
    type("Hello");
    expect(hint()).toBeNull();
  });

  it("is not shown where no person is known to remember it for", () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={undefined}
      />
    );
    type("Hello");
    expect(hint()).toBeNull();
  });
});

describe("its two answers", () => {
  it("hands focus to the canvas as the hint closes, where the canvas shares its document", () => {
    const { container } = render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    const root = container.querySelector<HTMLElement>(`.${CANVAS_ROOT_CLASS}`);
    root?.setAttribute("tabindex", "-1");
    type("Hello");
    const keep = screen.getByRole("button", { name: "Keep it" });
    keep.focus();
    fireEvent.click(keep);
    expect(document.activeElement).toBe(root);
  });

  it("Keep it closes the hint and changes nothing", () => {
    const editor = editorAt(DOCUMENT, "t");
    render(<Canvas editor={editor} editing={typingIn()} seen={storeOf()} />);
    type("Hello");
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(hint()).toBeNull();
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("Connect to a field opens the field picker for that text, and a pick connects it", async () => {
    const editor = editorAt(DOCUMENT, "t");
    const view = render(
      <Canvas editor={editor} editing={typingIn()} seen={storeOf()} />
    );
    type("Hello");
    fireEvent.click(screen.getByRole("button", { name: "Connect to a field" }));
    // The typing is committed as the text loses focus; the canvas is drawn
    // without the edit open.
    view.rerender(
      <Canvas editor={editor} editing={null} seen={storeOf("1")} />
    );
    const box = screen.getByRole("dialog", {
      name: "Connect this text to a field",
    });
    const list = await within(box).findByRole("listbox", {
      name: /^Fields for /,
    });
    fireEvent.click(await within(list).findByRole("option", { name: /Title/ }));
    expect(editor.apply).toHaveBeenCalledTimes(1);
    const op = vi.mocked(editor.apply).mock.calls[0]?.[0] as BuilderOp;
    const after = applyOps(DOCUMENT, [op]).document;
    expect(after.nodes[0]?.bindings?.text).toMatchObject({
      $bind: "title",
    });
    expect(toastSuccess).toHaveBeenCalledWith("Connected to Title");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Back returns to the question from the picker, and focus goes with each switch", async () => {
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    type("Hello");
    fireEvent.click(screen.getByRole("button", { name: "Connect to a field" }));
    // Into the picker as it opens.
    expect(document.activeElement).toBe(
      screen.getByRole("dialog", { name: "Connect this text to a field" })
    );
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    expect(hint()).not.toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    // Back on the button that opened it.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Connect to a field" })
    );
  });

  it("holds the editor's keys while the field picker is open", async () => {
    const moved = vi.fn();
    /** An editor key the canvas registers, as Alt+Down moves a block. */
    function MoveKey(): null {
      useShortcuts(
        [{ keys: "alt+ArrowDown", description: "Move down", run: moved }],
        { name: "canvas moves" }
      );
      return null;
    }
    render(
      <>
        <MoveKey />
        <Canvas
          editor={editorAt(DOCUMENT, "t")}
          editing={typingIn()}
          seen={storeOf()}
        />
      </>
    );
    type("Hello");
    // The control: with the question shown, the key reaches the editor.
    fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true });
    expect(moved).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Connect to a field" }));
    fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true });
    expect(moved).toHaveBeenCalledTimes(1);
    // Released once the picker closes.
    fireEvent.click(await screen.findByRole("button", { name: "Back" }));
    fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true });
    expect(moved).toHaveBeenCalledTimes(2);
  });

  it("goes once another block is selected", () => {
    const view = render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    type("Hello");
    expect(hint()).not.toBeNull();
    view.rerender(
      <Canvas
        editor={editorAt(DOCUMENT, "u")}
        editing={null}
        seen={storeOf("1")}
      />
    );
    expect(hint()).toBeNull();
  });
});

describe("kept where the canvas shows it", () => {
  it("is placed again when what of the canvas is on screen moves", () => {
    bandMoves.calls = [];
    render(
      <Canvas
        editor={editorAt(DOCUMENT, "t")}
        editing={typingIn()}
        seen={storeOf()}
      />
    );
    type("Hello");
    const box = document.querySelector<HTMLElement>(
      "[data-repeated-text-hint]"
    );
    const before = box?.style.top;
    expect(bandMoves.calls.length).toBeGreaterThan(0);
    // The host's scroller moves the page under the canvas: the block is now
    // drawn lower than before, while the canvas itself stays put.
    const lower = function (this: Element) {
      return this.closest('[data-nx-node="t"]') === null
        ? new DOMRect(0, 0, 640, 40)
        : new DOMRect(0, 200, 640, 40);
    };
    vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(
      lower
    );
    vi.mocked(Element.prototype.getClientRects).mockImplementation(function (
      this: Element
    ) {
      const boxes = [lower.call(this)];
      return Object.assign(boxes, {
        item: (i: number) => boxes[i] ?? null,
      }) as unknown as DOMRectList;
    });
    act(() => {
      for (const moved of bandMoves.calls) moved();
    });
    expect(
      document.querySelector<HTMLElement>("[data-repeated-text-hint]")?.style
        .top
    ).not.toBe(before);
  });
});

describe("where the hint is drawn", () => {
  /** A canvas on screen 640 wide and 800 tall, at the overlay's origin. */
  const SCREEN = { x: 0, y: 0, width: 640, height: 800 };

  it("under a wide block, its right edge at the block's", () => {
    const box = hintBox({ x: 40, y: 100, width: 500, height: 40 }, SCREEN);
    expect(box.left + box.width).toBe(540);
    expect(box.top).toBeGreaterThan(140);
  });

  it("inside the canvas for a narrow block near its right edge", () => {
    const box = hintBox({ x: 560, y: 100, width: 60, height: 40 }, SCREEN);
    expect(box.left).toBeGreaterThanOrEqual(SCREEN.x);
    expect(box.left + box.width).toBeLessThanOrEqual(SCREEN.x + SCREEN.width);
  });

  it("no wider than a canvas narrower than the hint", () => {
    const narrow = { x: 20, y: 0, width: 240, height: 800 };
    const box = hintBox({ x: 30, y: 100, width: 200, height: 40 }, narrow);
    expect(box.width).toBe(240);
    expect(box.left).toBe(20);
  });

  it("above a block at the foot of the canvas", () => {
    const box = hintBox({ x: 40, y: 740, width: 500, height: 40 }, SCREEN);
    expect(box.transform).toBe("translateY(-100%)");
  });

  /** The part of the canvas the box takes, from its place and its cap. */
  const span = (box: ReturnType<typeof hintBox>) =>
    box.transform === undefined
      ? { from: box.top, to: box.top + box.maxHeight }
      : { from: box.top - box.maxHeight, to: box.top };

  it("sizes the open field picker's place by its own height, not the question's", () => {
    // Room under the block for the question, but not for the picker.
    const block = { x: 40, y: 500, width: 500, height: 20 };
    const question = hintBox(block, SCREEN, "question");
    expect(question.transform).toBeUndefined();
    const picker = hintBox(block, SCREEN, "picker");
    expect(picker.transform).toBe("translateY(-100%)");
    expect(span(picker).from).toBeGreaterThanOrEqual(SCREEN.y);
  });

  it("over the block, inside the canvas, where the block fills the canvas", () => {
    const tall = { x: 40, y: 0, width: 500, height: 800 };
    for (const shown of ["question", "picker"] as const) {
      const box = hintBox(tall, SCREEN, shown);
      const { from, to } = span(box);
      expect(from).toBeGreaterThanOrEqual(SCREEN.y);
      expect(to).toBeLessThanOrEqual(SCREEN.y + SCREEN.height);
      // Room enough for its words and buttons, scrolling the rest.
      expect(box.maxHeight).toBeGreaterThanOrEqual(120);
    }
  });

  it("never reaches past the canvas: where neither side has room, it scrolls", () => {
    const short = { x: 0, y: 0, width: 640, height: 400 };
    for (const y of [40, 150, 300]) {
      for (const shown of ["question", "picker"] as const) {
        const box = hintBox({ x: 40, y, width: 500, height: 20 }, short, shown);
        const { from, to } = span(box);
        expect(from).toBeGreaterThanOrEqual(short.y);
        expect(to).toBeLessThanOrEqual(short.y + short.height);
      }
    }
  });
});
