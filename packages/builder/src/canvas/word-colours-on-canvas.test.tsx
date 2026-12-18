// @vitest-environment jsdom
/**
 * Giving selected words a colour while they are edited on the canvas, in a
 * Text, a Heading and a Rich text: the bar's button sets a reference to one of
 * the site's on those words alone, and that reference is what the page stores;
 * words that already have one are drawn in the colour while edited, stored
 * unchanged, and keep it through a copy and paste. A colour that is not the
 * site's is offered and pasted only while the site allows it, and kept where
 * the words already have it, whether or not it does.
 *
 * The editor is a stand-in that holds a passage with its first words selected,
 * and draws and stores their styles by the forms it is attached with, as the
 * shared editor does. So what is asserted is the builder's half: the forms it
 * hands over, the verb each button presses, and what is written.
 * The same forms over the shared editor itself are asserted in
 * `word-colours-in-the-editor.test.tsx`.
 */
import {
  applyOp,
  clearBlocks,
  findNode,
  registerBlocks,
  siteColourId,
  type BlockDocument,
  type BlockNode,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS } from "../shell-state";
import type { EditorState } from "../store/editor-state";

import { CanvasInputsHost, usePublishCanvasInputs } from "./canvas-inputs";
import {
  FORMAT_BAR_WORDS,
  TextControls,
  useFormatBarState,
  useTextActions,
} from "./format-bar";
import {
  formatBar,
  type FormatSelection,
  type FormatStyleProperty,
  type FormatInlineStyles,
} from "./format-bar-state";
import { useInlineEditing } from "./use-inline-editing";
import { useServeWordColours } from "./word-colours";

// jsdom lays nothing out, so it has no scrolling into view.
Element.prototype.scrollIntoView ??= () => undefined;

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) act(() => formatBar.close(open.element));
  formatBar.setHoldsFocus(false);
  cleanup();
  clearBlocks();
  document.body.innerHTML = "";
});

/** One colour of the site's own, under a prefix of the site's own. */
const TOKENS: SiteTokenSet = {
  prefix: "--acme-",
  tokens: [
    {
      id: "color.brand",
      name: "color.brand",
      label: "Brand",
      kind: "color",
      values: { light: "#112233" },
    },
  ],
};

const BRAND = "site-color(color.brand)";

interface Run {
  type: "text";
  text: string;
  format: number;
  style?: string;
}

interface Passage {
  root: { type: "root"; children: { type: "paragraph"; children: Run[] }[] };
}

/** "Hello " and "world", the first in `style` where one is given. */
const passage = (style?: string): Passage => ({
  root: {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "text",
            text: "Hello ",
            format: 0,
            ...(style === undefined ? {} : { style }),
          },
          { type: "text", text: "world", format: 0 },
        ],
      },
    ],
  },
});

/** The blocks words are edited in on the canvas, with the prop holding them. */
const BLOCKS = [
  { name: "Text", type: "core/text", version: 2, prop: "text" },
  { name: "Heading", type: "core/heading", version: 1, prop: "text" },
  { name: "Rich text", type: "core/rich-text", version: 1, prop: "content" },
] as const;

/** What the canvas attaches a passage with, as the stand-in uses it. */
interface AttachedWith {
  readonly onSelection?: (state: FormatSelection) => void;
  readonly paragraph?: {
    readonly onSelection?: (state: FormatSelection) => void;
  };
  readonly styles?: FormatInlineStyles;
}

const runsOf = (value: unknown): Run[] =>
  (value as Passage).root.children[0]?.children ?? [];

/** The passage with every run's style rewritten, the one given untouched. */
function restyled(value: unknown, rewrite: (style: string) => string): unknown {
  const copy = structuredClone(value);
  for (const run of runsOf(copy)) run.style = rewrite(run.style ?? "");
  return copy;
}

/** The words the stand-in editor holds selected. */
const SELECTED = "Hello ";

/**
 * The selected words' own run, split from the words after them where one run
 * holds both, as the shared editor splits a run at the selection's edges.
 */
function selectedRun(value: unknown): Run | undefined {
  const runs = runsOf(value);
  const first = runs[0];
  if (first === undefined || first.text === SELECTED) return first;
  const rest = { ...first, text: first.text.slice(SELECTED.length) };
  first.text = SELECTED;
  runs.splice(1, 0, rest);
  return first;
}

/** The stand-in editor's hold on a passage, {@link SELECTED} selected. */
function standInSession(value: unknown, options: AttachedWith | undefined) {
  const styles = options?.styles;
  const held = restyled(value, style => styles?.draw(style) ?? style);
  const tell = options?.onSelection ?? options?.paragraph?.onSelection;
  const selection = (): FormatSelection => ({
    collapsed: false,
    bold: false,
    italic: false,
    link: null,
    styles: { color: null, "background-color": null },
  });
  return {
    /** The styles the runs are drawn with now. */
    drawn: () => runsOf(held).map(run => run.style ?? ""),
    focus: vi.fn(),
    read: () => restyled(held, style => styles?.store(style) ?? style),
    detach: vi.fn(),
    hold: vi.fn(),
    selection,
    format: vi.fn(() => {
      const first = selectedRun(held);
      if (first !== undefined) first.format = 1;
    }),
    link: vi.fn(),
    block: vi.fn(),
    setStyle: vi.fn((property: FormatStyleProperty, next: string | null) => {
      const first = selectedRun(held);
      const stored = next === null ? "" : `${property}: ${next}`;
      if (first !== undefined) first.style = styles?.draw(stored) ?? stored;
      tell?.(selection());
    }),
  };
}

const PAGE = { formatVersion: 1, kind: "page", nodes: [] } as never;
const SITE_STYLES = { tokens: TOKENS } as never;

/** The canvas's inputs, published as the canvas publishes them. */
function Publisher() {
  const root = React.useRef<HTMLDivElement>(null);
  usePublishCanvasInputs(root, PAGE, SITE_STYLES, undefined);
  return <div ref={root} className={CANVAS_ROOT_CLASS} />;
}

/** The bar's text half, saying how words are held as the bar itself does. */
function TextBar({ custom }: { custom: boolean }): React.JSX.Element | null {
  useServeWordColours(custom);
  const state = useFormatBarState();
  const text = useTextActions(state.target);
  if (state.target === null) return null;
  return (
    <div role="toolbar" aria-label={FORMAT_BAR_WORDS.bar}>
      <TextControls
        state={state}
        target={state.target}
        text={text}
        stopAt={index => ({
          tabbable: index === 0,
          onFocusHere: () => undefined,
        })}
      />
    </div>
  );
}

/**
 * Open the block's words on the canvas, under the bar. `custom` is the site's
 * setting: whether it allows colours that are not its own.
 */
async function openWords(
  { type, version, prop }: (typeof BLOCKS)[number],
  value: Passage,
  custom = false
) {
  registerBlocks(coreBlocks as never, { source: "word-colours-on-canvas" });
  const page = document.createElement("div");
  page.className = CANVAS_ROOT_CLASS;
  page.innerHTML = `<div data-nx-node="w"><div data-nx-prop="${prop}"><p>Hello world</p></div></div>`;
  document.body.append(page);
  render(
    <CanvasInputsHost>
      <Publisher />
      <TextBar custom={custom} />
    </CanvasInputsHost>
  );

  let doc = {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "w", type, version, props: { [prop]: value } } as BlockNode],
  } as BlockDocument;
  const apply = vi.fn((op: unknown) => {
    doc = applyOp(doc, op as never).document;
    return doc;
  });
  const editor = {
    get document() {
      return doc;
    },
    selectedId: "w",
    limits: undefined,
    apply,
  } as unknown as EditorState;

  let session: ReturnType<typeof standInSession> | undefined;
  let options: AttachedWith | undefined;
  const attach = (_element: HTMLElement, start: unknown, how: AttachedWith) => {
    options = how;
    session = standInSession(start, how);
    return { status: "attached" as const, session };
  };
  const hook = renderHook(() =>
    useInlineEditing(editor, (() => Promise.resolve({ attach })) as never)
  );
  const element = page.querySelector<HTMLElement>("[data-nx-prop]");
  await act(async () => {
    hook.result.current.onDoubleClick({ target: element });
  });
  if (session === undefined) throw new Error("the words were not opened");
  const opened = session;
  act(() => formatBar.selected(opened.selection()));
  return {
    session: opened,
    styles: options?.styles,
    apply,
    /** Finish as leaving the words does, and answer the runs stored. */
    finish: (): Run[] => {
      act(() => {
        element?.dispatchEvent(new FocusEvent("blur"));
      });
      return runsOf(findNode(doc.nodes, "w")?.props[prop]);
    },
  };
}

/** The colour a run's stored style names, by the site's id for it. */
const colourOf = (run: Run | undefined): string | undefined => {
  const [property, value] = (run?.style ?? "").split(/:\s*/);
  return property === "color"
    ? siteColourId(value?.replace(/;$/, ""))
    : undefined;
};

describe.each(BLOCKS)("words edited on the canvas in a $name", block => {
  it("take a site color on the selected words alone, stored as a reference", async () => {
    const { session, finish } = await openWords(block, passage());
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    });
    act(() => {
      fireEvent.click(screen.getByRole("option", { name: "Brand" }));
    });
    expect(session.setStyle.mock.calls).toEqual([["color", BRAND]]);
    const [hello, world] = finish();
    expect(hello?.text).toBe("Hello ");
    expect(colourOf(hello)).toBe("color.brand");
    expect(world?.text).toBe("world");
    expect(world?.style ?? "").toBe("");
  });

  it("show the color they have while edited, and store it as it was", async () => {
    const { session, finish } = await openWords(
      block,
      passage(`color: ${BRAND}`)
    );
    // The site's own property, which the canvas page defines.
    expect(session.drawn()[0]).toContain("var(--acme-color-brand,");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    });
    const [hello] = finish();
    expect(hello?.format).toBe(1);
    expect(colourOf(hello)).toBe("color.brand");
  });

  it("are not written when nothing but how they are drawn changed", async () => {
    const { apply, finish } = await openWords(
      block,
      passage(`color: ${BRAND}`)
    );
    finish();
    expect(apply).not.toHaveBeenCalled();
  });

  it.each([
    ["no other color", false, ""],
    ["any other while the site allows it", true, "color: #ff0000;"],
  ])(
    "keep a site color through a copy and paste, and %s",
    async (_name, custom, kept) => {
      const { styles } = await openWords(block, passage(), custom);
      expect(styles?.keepPasted(`color: ${BRAND}`)).toBe(`color: ${BRAND};`);
      expect(styles?.keepPasted("color: #ff0000")).toBe(kept);
    }
  );

  it("keep a fixed color they already have through an edit while the site allows none", async () => {
    const { session, finish } = await openWords(
      block,
      passage("color: #ff0000;background-color: #ffee00;")
    );
    expect(session.drawn()[0]).toContain("color: #ff0000");
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Bold" }));
    });
    const [hello] = finish();
    expect(hello?.format).toBe(1);
    expect(hello?.style).toBe("color: #ff0000;background-color: #ffee00;");
  });

  it("take a custom color where the site allows it, stored as it is", async () => {
    const { finish } = await openWords(block, passage(), true);
    for (const name of ["Text color", "Custom color…"]) {
      act(() => {
        fireEvent.click(screen.getByRole("button", { name }));
      });
    }
    const field = screen.getByLabelText<HTMLInputElement>("Hex colour");
    act(() => {
      fireEvent.change(field, { target: { value: "#ff0000" } });
      fireEvent.blur(field);
    });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    });
    const [hello, world] = finish();
    expect(hello?.style?.toLowerCase()).toContain("color: #ff0000");
    expect(world?.style ?? "").toBe("");
  });

  it("are offered no custom color where the site allows none", async () => {
    await openWords(block, passage());
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Text color" }));
    });
    expect(screen.getByRole("option", { name: "Brand" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Custom color…" })).toBeNull();
  });
});
