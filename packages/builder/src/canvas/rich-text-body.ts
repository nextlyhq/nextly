"use client";

/**
 * What an Entry content block's "Replace with Rich text connected to
 * <field>" does: in a template whose collection has no Page Builder field,
 * the block becomes a Rich text block connected to the collection's first
 * rich-text field, in the same place, and is selected.
 *
 * The note offering it is the canvas's (`entry-content-canvas.ts`), drawn by
 * the block, and the canvas hands a press of its button to the host
 * (`onUseRichText`); this is the edit the host makes of it. One `turnInto`,
 * so the block keeps its id and place and one undo brings the Entry content
 * block back. The connection is written as the Article start writes a
 * Rich text body: the block's text read from the entry's field.
 *
 * @experimental Settles when collection templates ship.
 * @module rich-text-body
 */
import {
  ENTRY_CONTENT_TYPE,
  findNode,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { useCallback } from "react";

import type { EditorState } from "../editor-state";

import { usePreviewedCollection } from "./previewed-entry";

/** The Rich text block put in place of Entry content `id`, reading `field`. */
function richTextBodyNode(id: string, field: string): BlockNode {
  return {
    id,
    type: "core/rich-text",
    version: 1,
    props: {},
    bindings: { content: { $bind: field } },
  };
}

/**
 * The edit a press of the note's button makes, given the Entry content
 * block's id: `undefined` where there is nothing to connect, outside a
 * template, or while the collection's rich-text fields are not known or it
 * has none, just as the note then offers no button.
 *
 * Only an Entry content block is replaced: a press naming any other block
 * changes nothing.
 *
 * @experimental Settles when collection templates ship.
 */
export function useRichTextBody(
  editor: Pick<EditorState, "document" | "apply" | "select">
): ((id: string) => void) | undefined {
  const field = usePreviewedCollection()?.richTextFields?.[0]?.name;
  const { document, apply, select } = editor;
  const replace = useCallback(
    (id: string) => {
      if (field === undefined) return;
      if (findNode(document.nodes, id)?.type !== ENTRY_CONTENT_TYPE) return;
      const done = apply({
        kind: "turnInto",
        id,
        node: richTextBodyNode(id, field),
      });
      // Selected, so the inspector shows the block and its connection.
      if (done !== null) select(id);
    },
    [field, document, apply, select]
  );
  return field === undefined ? undefined : replace;
}
