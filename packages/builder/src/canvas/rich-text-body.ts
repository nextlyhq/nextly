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
 * keeps its id and place and one undo brings the Entry content block back;
 * the new block is made by the engine's `retypedNode`, as Turn into makes
 * one, so nothing a block keeps whatever its type is lost. The connection is
 * written as the Article start writes a Rich text body: the block's text
 * read from the entry's field.
 *
 * @experimental Settles when collection templates ship.
 * @module rich-text-body
 */
import {
  ENTRY_CONTENT_TYPE,
  findNode,
  getBlock,
  retypedNode,
} from "@nextlyhq/blocks-engine";

import type { EditorState } from "../store/editor-state";

/** The block type Entry content is replaced with. */
const RICH_TEXT_TYPE = "core/rich-text";

/**
 * Put a Rich text block connected to `field` in the place of Entry content
 * block `id`, and select it. A block that is not Entry content is left
 * alone, and so is the selection, as is everything where Rich text is not
 * registered.
 *
 * @experimental Settles when collection templates ship.
 */
export function replaceWithRichTextBody(
  editor: Pick<EditorState, "document" | "apply" | "select">,
  id: string,
  field: string
): void {
  const node = findNode(editor.document.nodes, id);
  const definition = getBlock(RICH_TEXT_TYPE);
  if (node?.type !== ENTRY_CONTENT_TYPE || definition === undefined) return;
  // Made as Turn into makes a block of another type: the block keeps its
  // name, classes, visibility, Advanced settings and the styles Rich text
  // supports. Its props are Rich text's own, its text read from the field.
  // No class library: the block style it wears is kept as its class, as
  // it is, rather than folded into its own styles.
  const { turned } = retypedNode(
    node,
    {
      type: RICH_TEXT_TYPE,
      definition,
      props: {},
      bindings: { content: { $bind: field } },
    },
    []
  );
  const done = editor.apply({ kind: "turnInto", id, node: turned });
  // Selected, so the inspector shows the block and its connection.
  if (done !== null) editor.select(id);
}
