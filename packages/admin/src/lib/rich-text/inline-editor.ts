/**
 * ONE rich-text editor, moved between the elements an author edits in place.
 *
 * The page builder lets an author type into a passage on the canvas. Every such
 * passage is the same kind of value, and Lexical's own model separates the
 * editor from the DOM it is currently attached to — `setRootElement` associates
 * an instance with an element, and passing another element moves it. So one
 * instance serves every block, created the first time an author edits anything
 * and never again.
 *
 * ## Why one instance rather than one per block
 *
 * The node classes bring Lexical and PrismJS with them, measured at 630KB. A
 * builder that mounted an editor per block would pay that once but hold as many
 * editor states, command listeners and history stacks as the page has passages
 * — and Lexical's own ecosystem does not support several simultaneously live
 * regions in one instance, which is the arrangement this deliberately avoids by
 * keeping at most ONE passage live at a time.
 *
 * That is also the honest model of the interaction: a caret is in one place.
 *
 * ## Why the builder is handed a controller and not the editor
 *
 * The one-copy rule for Lexical is enforced by keeping it bundled here rather
 * than shared as a peer, because its node classes are recognised by
 * `instanceof` and a second declarer anywhere in the dependency graph produces
 * nodes that fail their own type checks — with content saving and reading back
 * as plain text, silently.
 *
 * A consumer handed `createEditor` would have to import Lexical to call it,
 * which is the second declarer. Handed an
 * attachment instead, it never names a Lexical type and cannot become one.
 *
 * ## What it refuses, and why refusing is the safe answer
 *
 * This editor registers one node set. A stored passage may contain a node it
 * does not know — the engine accepts unknown types deliberately, and the
 * renderer draws their children — and `parseEditorState` answers that with an
 * EMPTY root rather than an exception. It may also contain a decorator node,
 * whose visible output comes from `decorate()` and is mounted by the React
 * plugin this raw editor does not use.
 *
 * Either way the editor would hold less than the document does, and the first
 * keystroke would write that back. So `attach` answers `null` and the passage
 * stays exactly as the page rendered it.
 *
 * ## Values cross this boundary as `unknown`
 *
 * Deliberately. The stored shape is defined once, in the blocks engine, and
 * this package does not depend on it; restating it here would be a second
 * declaration of one format, which is the failure the shared definition exists
 * to prevent. The caller narrows with the engine's own predicate, which is
 * structural precisely because the value arrives as parsed JSON.
 *
 * ## What a paste keeps
 *
 * Words pasted from a word processor or a web page keep their structure and
 * lose their looks, as Google Docs, Notion and WordPress's block editor treat
 * a paste from elsewhere: headings, lists, quotes, links, line breaks, and
 * bold and italic words stay; fonts, sizes, colours, highlights, underlines,
 * alignment, indents and spacing go, so pasted words take the page's own
 * styles. Only what the host names as its own in a run's style stays
 * ({@link InlineStyleForms.keepPasted}), so words copied within one editor keep
 * a colour the site defines. Images and other embedded media go too (the
 * passage holds words);
 * a table, a code block or any other container keeps its words as
 * paragraphs. A direction the source wrote down goes as well: each block's
 * own words decide it, as they do for typed words.
 *
 * Applied to what Lexical's own clipboard import produced, at the command it
 * hands every paste's nodes to (`SELECTION_INSERT_CLIPBOARD_NODES_COMMAND`),
 * so HTML from anywhere and a copy from another Lexical editor are kept
 * alike, and the insertion itself stays Lexical's. One gap is filled first:
 * Word puts a list on the clipboard as paragraphs carrying `mso-list`, which
 * Lexical turns into lists only in an editor built from its extensions, so
 * those paragraphs are read as the list they are before the import runs.
 *
 * @module lib/rich-text/inline-editor
 */

// The editor's parts live in `./inline-editor/`, one module per area: the
// types a host is handed, the marks put on an element while it is edited, the
// reading of Word's pasted lists, and the editor build itself. This file keeps
// the shared instance's loader and re-exports every name imported from it, so
// every import of it keeps working.

import { build } from "./inline-editor/build";
import type { InlineRichTextEditor } from "./inline-editor/types";

export type {
  InlineRichTextSession,
  InlineSelectionState,
  InlineAttachOptions,
  InlineRichTextRefusal,
  InlineRichTextAttachment,
  InlineRichTextEditor,
} from "./inline-editor/types";

export type { InlineStyleForms } from "./inline-styles";

/** The build in flight or already finished, so concurrent callers share one. */
let pending: Promise<InlineRichTextEditor> | null = null;

/**
 * Load the shared inline editor, building it on first use.
 *
 * Await it wherever it is needed. The dynamic import is cached by the module
 * system and the instance is cached here, so every call after the first is
 * cheap and returns the SAME editor — which is what makes the node classes one
 * set rather than one set per caller.
 */
export async function loadInlineRichTextEditor(): Promise<InlineRichTextEditor> {
  pending ??= build().catch((error: unknown) => {
    // A REJECTED promise must not be the cached one. The chunk request fails
    // for reasons that pass — a dropped connection, a deployment swapping the
    // asset out from under an open tab — and keeping the rejection would make
    // every later attempt fail identically until the page was reloaded, with
    // nothing on screen explaining why editing had stopped working.
    pending = null;
    throw error;
  });
  return pending;
}
