/**
 * What an Entry content block's "Replace with Rich text connected to
 * <field>" does: in a template whose collection has no Page Builder field,
 * the block becomes a Rich text block connected to the field the note
 * named, in the same place, and is selected.
 *
 * The note offering it is the canvas's (`entry-content-canvas.ts`), drawn by
 * the block. The canvas hands a press of its button to the host with the
 * field the note named (`onUseRichText`), and this is the edit the host
 * makes of it: a plain function rather than a hook, so a host that builds
 * its canvas in a render function can call it. One `turnInto`, so the block
 * keeps its id and place and one undo brings the Entry content block back.
 * The connection is written as the Article start writes a Rich text body:
 * the block's text read from the entry's field.
 *
 * @experimental Settles when collection templates ship.
 * @module rich-text-body
 */
import {
  ENTRY_CONTENT_TYPE,
  findNode,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import type { EditorState } from "../editor-state";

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
 * Put a Rich text block connected to `field` in the place of Entry content
 * block `id`, and select it. A block that is not Entry content is left
 * alone, and so is the selection.
 *
 * @experimental Settles when collection templates ship.
 */
export function replaceWithRichTextBody(
  editor: Pick<EditorState, "document" | "apply" | "select">,
  id: string,
  field: string
): void {
  if (findNode(editor.document.nodes, id)?.type !== ENTRY_CONTENT_TYPE) return;
  const done = editor.apply({
    kind: "turnInto",
    id,
    node: richTextBodyNode(id, field),
  });
  // Selected, so the inspector shows the block and its connection.
  if (done !== null) editor.select(id);
}
