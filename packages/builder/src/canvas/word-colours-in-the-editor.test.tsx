// @vitest-environment jsdom
/**
 * The site's colours on words, through the shared rich-text editor itself and
 * the builder's own rules for how words hold them.
 *
 * Each half is tested alone elsewhere: the editor in the admin, under a
 * stand-in's rules (`inline-editor-styles.test.ts`), and the builder over a
 * stand-in editor (`word-colours-on-canvas.test.tsx`). Only the two together
 * show that the form the builder draws a colour in is one the editor carries
 * whole: through its own reading of CSS, through a split and a join of runs,
 * an undo and a paste, and back to the reference the page stores.
 *
 * The editor is opened as the canvas opens it, and is the admin's built one.
 */
import {
  applyOp,
  clearBlocks,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { loadInlineRichTextEditor } from "@nextlyhq/plugin-sdk/admin";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { CANVAS_ROOT_CLASS } from "../shell-state";
import type { EditorState } from "../store/editor-state";

import { CanvasInputsHost, usePublishCanvasInputs } from "./canvas-inputs";
import { formatBar, type FormatSession } from "./format-bar-state";
import { useInlineEditing } from "./use-inline-editing";
import { useServeWordColours } from "./word-colours";

// jsdom defines neither class the editor tells a paste by (it compares names).
beforeAll(() => {
  class DragEvent extends Event {}
  class ClipboardEvent extends Event {}
  if (!("DragEvent" in globalThis)) vi.stubGlobal("DragEvent", DragEvent);
  if (!("ClipboardEvent" in globalThis))
    vi.stubGlobal("ClipboardEvent", ClipboardEvent);
});

afterEach(() => {
  const open = formatBar.get().target;
  if (open !== null) act(() => formatBar.close(open.element));
  cleanup();
  clearBlocks();
  document.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

/**
 * Two of the site's colours, under a prefix of its own. The second one's
 * custom property is written as `color.brand.dark`'s would be, so its name
 * alone does not say which colour it is.
 */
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
    {
      id: "color.brand-dark",
      name: "color.brand-dark",
      label: "Brand dark",
      kind: "color",
      values: { light: "#001122" },
    },
  ],
};

const BRAND = "site-color(color.brand)";
const BRAND_DARK = "site-color(color.brand-dark)";
const FIXED = "#ff0000";

interface Run {
  text: string;
  style: string;
  format: number;
}

const run = (text: string, style = "", format = 0) => ({
  type: "text",
  text,
  format,
  style,
  detail: 0,
  mode: "normal",
  version: 1,
});

const passage = (...runs: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children: runs }] },
});

/** The stored runs, in order, with a style's closing semicolon left off. */
function runsOf(value: unknown): Run[] {
  const { root } = value as {
    root: { children: { children?: Partial<Run>[] }[] };
  };
  return root.children
    .flatMap(block => block.children ?? [])
    .map(each => ({
      text: each.text ?? "",
      style: (each.style ?? "").replace(/;$/, ""),
      format: each.format ?? 0,
    }));
}

/** The canvas's inputs, published as the canvas publishes them. */
function Canvas(): React.JSX.Element {
  const root = React.useRef<HTMLDivElement>(null);
  usePublishCanvasInputs(
    root,
    { formatVersion: 1, kind: "page", nodes: [] } as never,
    { tokens: TOKENS } as never,
    undefined
  );
  return <div ref={root} className={CANVAS_ROOT_CLASS} />;
}

/** The builder's rules for how words hold colours, as its toolbar serves them. */
function Rules({ custom }: { custom: boolean }): null {
  useServeWordColours(custom);
  return null;
}

/** Let the editor's queued updates land. */
const settle = (): Promise<void> =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 0));
  });

const BLOCKS = [
  { name: "a Text", type: "core/text", version: 2, prop: "text" },
  { name: "a Heading", type: "core/heading", version: 1, prop: "text" },
  { name: "a Rich text", type: "core/rich-text", version: 1, prop: "content" },
] as const;

type Block = (typeof BLOCKS)[number];

/** Open the block's words on the canvas, in the shared editor. */
async function openWords(
  { type, version, prop }: Block,
  value: unknown,
  custom = false
) {
  registerBlocks(coreBlocks as never, { source: "word-colours-in-the-editor" });
  const page = document.createElement("div");
  page.className = CANVAS_ROOT_CLASS;
  page.innerHTML = `<div data-nx-node="w"><div data-nx-prop="${prop}"></div></div>`;
  document.body.append(page);
  render(
    <CanvasInputsHost>
      <Canvas />
      <Rules custom={custom} />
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
  const hook = renderHook(() =>
    useInlineEditing(editor, loadInlineRichTextEditor as never)
  );
  const element = page.querySelector<HTMLElement>("[data-nx-prop]");
  if (element === null) throw new Error("no words to open");
  await act(async () => {
    hook.result.current.onDoubleClick({ target: element });
    await loadInlineRichTextEditor();
  });
  await settle();
  const session: FormatSession | undefined = formatBar.get().target?.session;
  if (session?.setStyle === undefined)
    throw new Error("the words were not opened with their colours");
  return {
    element,
    apply,
    setColour: (colour: string | null) =>
      act(() => session.setStyle?.("color", colour)),
    bold: () => act(() => session.format("bold")),
    held: () => session.selection()?.styles?.color,
    /** The CSS one run is drawn with, by its words. */
    drawn: (text: string): string =>
      [...element.querySelectorAll("span, strong")]
        .find(each => each.textContent === text)
        ?.getAttribute("style") ?? "",
    /** Finish as leaving the words does, and answer the runs stored. */
    finish: (): Run[] => {
      act(() => {
        element.dispatchEvent(new FocusEvent("blur"));
      });
      return runsOf(findNode(doc.nodes, "w")?.props[prop]);
    },
  };
}

/** Select characters `start` to `end` of the words, as a drag does. */
async function select(
  element: HTMLElement,
  start: number,
  end: number
): Promise<void> {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let seen = 0;
  let placed = false;
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const size = node.textContent?.length ?? 0;
    // `<=`: a caret after the last letter sits at the end of its text.
    if (!placed && start <= seen + size) {
      range.setStart(node, start - seen);
      placed = true;
    }
    if (end <= seen + size) {
      range.setEnd(node, end - seen);
      break;
    }
    seen += size;
  }
  const selection = document.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  await settle();
  // What the editor is left with, not what was asked for: a range the loop
  // never placed would start at the document's edge, and a paste would then
  // pass or fail on whatever the editor had selected before.
  const live = document.getSelection();
  expect(live?.rangeCount).toBe(1);
  const held = live!.getRangeAt(0);
  expect(element.contains(held.startContainer)).toBe(true);
  expect(element.contains(held.endContainer)).toBe(true);
  expect(held.collapsed).toBe(start === end);
  expect(characterAt(element, held.startContainer, held.startOffset)).toBe(
    start
  );
}

/** How many characters of `element`'s text come before a boundary point. */
function characterAt(element: HTMLElement, node: Node, offset: number): number {
  const before = document.createRange();
  before.setStart(element, 0);
  before.setEnd(node, offset);
  return before.toString().length;
}

/** Paste `runs`, copied in this editor, where the caret is. */
async function paste(element: HTMLElement, runs: unknown[]): Promise<void> {
  const data: Record<string, string> = {
    "application/x-lexical-editor": JSON.stringify({
      namespace: "nextly-canvas-inline",
      nodes: runs,
    }),
    "text/plain": "pasted",
  };
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: Object.keys(data),
      files: [],
      items: [],
      getData: (type: string) => data[type] ?? "",
    },
  });
  act(() => {
    element.dispatchEvent(event);
  });
  await settle();
}

describe.each(BLOCKS)("the site's colors on the words of $name", block => {
  it("go on the selected words alone, drawn by the site's variable and stored as a reference", async () => {
    const words = await openWords(block, passage(run("Hello world")));
    await select(words.element, 0, 5);
    words.setColour(BRAND_DARK);
    expect(words.drawn("Hello")).toContain("var(--acme-color-brand-dark");
    // What the toolbar marks as chosen is the reference, not what is drawn.
    expect(words.held()).toBe(BRAND_DARK);
    expect(words.finish()).toEqual([
      { text: "Hello", style: `color: ${BRAND_DARK}`, format: 0 },
      { text: " world", style: "", format: 0 },
    ]);
  });

  it("stay on words split by another mark, and come off again", async () => {
    const words = await openWords(
      block,
      passage(run("Hello world", `color: ${BRAND};`))
    );
    expect(words.drawn("Hello world")).toContain("var(--acme-color-brand,");
    await select(words.element, 0, 5);
    words.bold();
    await select(words.element, 5, 11);
    words.setColour(null);
    expect(words.finish()).toEqual([
      { text: "Hello", style: `color: ${BRAND}`, format: 1 },
      { text: " world", style: "", format: 0 },
    ]);
  });

  it("are not written by opening the words and leaving them", async () => {
    const words = await openWords(
      block,
      passage(
        run("Hello", `color: ${BRAND};background-color: ${BRAND_DARK};`),
        run(" world")
      )
    );
    words.finish();
    expect(words.apply).not.toHaveBeenCalled();
  });

  it.each([
    ["without a fixed color while the site allows none", false, ""],
    ["with a fixed color while the site allows it", true, `color: ${FIXED}`],
  ])("are kept by a paste, %s", async (_name, custom, fixed) => {
    const words = await openWords(block, passage(run("Start ")), custom);
    await select(words.element, 6, 6);
    // As a page under another prefix copied them.
    await paste(words.element, [
      run("site", `color: var(--site-color-brand, ${BRAND});font-size: 40px;`),
      run("fixed", `color: ${FIXED};font-size: 40px;`),
    ]);
    expect(words.drawn("site")).toContain("var(--acme-color-brand,");
    expect(words.finish()).toEqual([
      { text: "Start ", style: "", format: 0 },
      { text: "site", style: `color: ${BRAND}`, format: 0 },
      { text: "fixed", style: fixed, format: 0 },
    ]);
  });
});
