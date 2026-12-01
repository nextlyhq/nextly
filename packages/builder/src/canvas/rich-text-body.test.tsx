// @vitest-environment jsdom

/**
 * An Entry content block's "Replace with Rich text connected to <field>",
 * against the real editor state: the block becomes a Rich text block
 * connected to the collection's first rich-text field, in its place, as one
 * undo step, and is selected. Every case that offers nothing sits beside one
 * that does.
 *
 * @module rich-text-body.test
 */
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import {
  ENTRY_CONTENT_TYPE,
  findNode,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";

import { useEditorState } from "../editor-state";

import {
  PreviewedEntryProvider,
  type PreviewedCollection,
} from "./previewed-entry";
import { useRichTextBody } from "./rich-text-body";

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

/** Posts whose bodies are rich text: no Page Builder field at all. */
const RICH_POSTS: PreviewedCollection = {
  slug: "posts",
  singular: "post",
  plural: "Posts",
  blocksFields: [],
  richTextFields: [
    { name: "content", label: "Content" },
    { name: "summary", label: "Summary" },
  ],
  fieldLabel: name => name,
  entryHref: id => `/admin/collections/posts/${id}`,
};

/** The editor and the action, inside a template's preview of `collection`. */
function setUp(collection: PreviewedCollection | undefined) {
  const wrapper = ({ children }: { children: ReactNode }) =>
    collection === undefined ? (
      <>{children}</>
    ) : (
      <PreviewedEntryProvider
        value={{ kind: "none", reason: "empty" }}
        collection={collection}
      >
        {children}
      </PreviewedEntryProvider>
    );
  return renderHook(
    () => {
      const editor = useEditorState({ initialDocument: template });
      return { editor, useRichText: useRichTextBody(editor) };
    },
    { wrapper }
  ).result;
}

describe("Replace with Rich text connected to a field", () => {
  it("puts a Rich text block connected to the first rich-text field in the block's place, and selects it", () => {
    const result = setUp(RICH_POSTS);
    act(() => result.current.useRichText?.("ec"));
    const { document } = result.current.editor;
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
    expect(result.current.editor.selectedId).toBe("ec");
  });

  it("is one undo step, which brings the Entry content block back", () => {
    const result = setUp(RICH_POSTS);
    act(() => result.current.useRichText?.("ec"));
    expect(findNode(result.current.editor.document.nodes, "ec")?.type).toBe(
      "core/rich-text"
    );
    act(() => result.current.editor.undo());
    expect(result.current.editor.document.nodes[1]).toEqual(template.nodes[1]);
    expect(result.current.editor.canUndo).toBe(false);
  });

  it("changes nothing for a block that is not an Entry content block", () => {
    const result = setUp(RICH_POSTS);
    act(() => result.current.useRichText?.("title"));
    expect(result.current.editor.document).toBe(template);
    // The control: the same action on the Entry content block edits.
    act(() => result.current.useRichText?.("ec"));
    expect(result.current.editor.document).not.toBe(template);
  });

  it("is not offered where the collection has no rich-text field", () => {
    const result = setUp({ ...RICH_POSTS, richTextFields: [] });
    expect(result.current.useRichText).toBeUndefined();
  });

  it("is not offered while the rich-text fields are not known", () => {
    const { richTextFields: _unknown, ...notKnown } = RICH_POSTS;
    expect(setUp(notKnown).current.useRichText).toBeUndefined();
  });

  it("is not offered outside a template", () => {
    expect(setUp(undefined).current.useRichText).toBeUndefined();
  });
});
