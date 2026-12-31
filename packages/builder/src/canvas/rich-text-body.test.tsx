// @vitest-environment jsdom

/**
 * An Entry content block's "Replace with Rich text connected to <field>",
 * against the real editor state: the block becomes a Rich text block
 * connected to the field the note named, in its place, as one undo step,
 * and is selected. A block that is not Entry content is left alone, beside
 * the same call on one that is.
 *
 * @module rich-text-body.test
 */
import { act, renderHook } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  clearBlocks,
  ENTRY_CONTENT_TYPE,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";

import { useEditorState } from "../store/editor-state";

import { replaceWithRichTextBody } from "./rich-text-body";

const template: BlockDocument = {
  formatVersion: 1,
  kind: "template",
  nodes: [
    {
      id: "title",
      type: "core/heading",
      version: 1,
      props: { text: "Title", level: "h1" },
    },
    { id: "ec", type: ENTRY_CONTENT_TYPE, version: 1, props: {} },
    { id: "after", type: "core/text", version: 1, props: { text: "End" } },
  ],
};

beforeAll(() => {
  clearBlocks();
  registerBlocks(coreBlocks as never, { source: "rich-text-body-test" });
});

afterAll(clearBlocks);

/** The editor, started on the template. */
function setUp() {
  return renderHook(() => useEditorState({ initialDocument: template })).result;
}

describe("Replace with Rich text connected to a field", () => {
  it("puts a Rich text block connected to the field in the block's place, and selects it", () => {
    const editor = setUp();
    act(() => replaceWithRichTextBody(editor.current, "ec", "content"));
    const { document } = editor.current;
    expect(document.nodes.map(node => node.id)).toEqual([
      "title",
      "ec",
      "after",
    ]);
    expect(document.nodes[1]).toEqual({
      id: "ec",
      type: "core/rich-text",
      version: 1,
      props: {},
      bindings: { content: { $bind: "content" } },
    });
    expect(editor.current.selectedId).toBe("ec");
  });

  it("connects the field it is given, not a fixed one", () => {
    const editor = setUp();
    act(() => replaceWithRichTextBody(editor.current, "ec", "summary"));
    expect(editor.current.document.nodes[1]?.bindings).toEqual({
      content: { $bind: "summary" },
    });
  });

  it("is one undo step, which brings the Entry content block back", () => {
    const editor = setUp();
    act(() => replaceWithRichTextBody(editor.current, "ec", "content"));
    expect(findNode(editor.current.document.nodes, "ec")?.type).toBe(
      "core/rich-text"
    );
    act(() => editor.current.undo());
    expect(editor.current.document.nodes[1]).toEqual(template.nodes[1]);
    expect(editor.current.canUndo).toBe(false);
  });

  it("changes nothing for a block that is not an Entry content block", () => {
    const editor = setUp();
    act(() => replaceWithRichTextBody(editor.current, "title", "content"));
    expect(editor.current.document).toBe(template);
    expect(editor.current.selectedId).toBeNull();
    // The control: the same call on the Entry content block edits.
    act(() => replaceWithRichTextBody(editor.current, "ec", "content"));
    expect(editor.current.document).not.toBe(template);
  });
});

describe("what the Entry content block keeps when it is replaced", () => {
  /** An Entry content block an author named, conditioned and styled. */
  const dressed: BlockNode = {
    id: "ec",
    type: ENTRY_CONTENT_TYPE,
    version: 1,
    props: { contained: true },
    name: "Post body",
    classes: ["shared-prose"],
    visibility: {
      conditions: [[{ field: "status", op: "eq", value: "vip" }]],
      devices: { mobile: false },
    } as never,
    cssId: "post-body",
    nosnippet: true,
    styles: {
      base: {
        // Spacing, which Rich text supports, and a layout, which it doesn't.
        desktop: { marginTop: "2rem", display: "grid" },
      },
    } as never,
  };

  it("keeps its name, classes, visibility, Advanced settings and the styles Rich text supports", () => {
    const editor = renderHook(() =>
      useEditorState({
        initialDocument: { ...template, nodes: [dressed] },
      })
    ).result;
    act(() => replaceWithRichTextBody(editor.current, "ec", "content"));
    const replaced = editor.current.document.nodes[0];
    expect(replaced).toMatchObject({
      id: "ec",
      type: "core/rich-text",
      bindings: { content: { $bind: "content" } },
      name: "Post body",
      classes: ["shared-prose"],
      visibility: dressed.visibility,
      cssId: "post-body",
      nosnippet: true,
    });
    expect(replaced?.styles?.base?.desktop).toEqual({ marginTop: "2rem" });
    // Entry content's own props are not Rich text's.
    expect(replaced?.props).toEqual({});
  });
});
