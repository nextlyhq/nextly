"use client";

/**
 * Editing a block's passage directly on the canvas.
 *
 * The DOM half of {@link module:inline-rich-text}, which decides WHAT may be
 * edited; this decides how. The split is the same one the plain-text pair
 * makes, and earns its keep the same way: the rules are asserted without a
 * browser, and the part that genuinely needs one stays small enough to read.
 *
 * ## ONE editor, moved between passages
 *
 * The editor is not built here. It is loaded from the admin facade, which hands
 * over four operations rather than Lexical itself — because building an editor
 * means importing Lexical, and a second copy of Lexical anywhere produces nodes
 * that fail their own `instanceof` checks, with content saving and reading back
 * as plain text on documents that already saved.
 *
 * It is loaded on FIRST EDIT rather than on mount. The node classes carry a
 * 630KB chunk, and an author who never edits a passage should never fetch it.
 *
 * ## The subtree is given back exactly as it was found
 *
 * React renders the passage from the document; the editor then owns that DOM
 * for the duration and rewrites it as the author types. When the edit ends,
 * React's picture of the subtree is whatever it last rendered, and the real DOM
 * is whatever the editor left — so a later render would diff against a tree
 * that is no longer there and patch around the editor's nodes.
 *
 * So the markup is snapshotted before the handover and restored after it, on
 * EVERY exit rather than only on cancel. That puts the DOM back in agreement
 * with React, and a committed edit then re-renders from the document the
 * ordinary way, because the op changed it.
 *
 * @module use-inline-rich-text
 */

import {
  findNode,
  toOneParagraph,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { registeredBlocks } from "@nextlyhq/blocks-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { composingKey } from "../inspector/commit-on-enter";
import type { EditorState } from "../store/editor-state";

import { useCanvasFrame } from "./canvas-frame-context";
import {
  formatBar,
  RICH_TEXT_FORMAT_ACTIONS,
  TEXT_FORMAT_ACTIONS,
  type FormatAction,
  type FormatBlockAction,
  type FormatSelection,
  type FormatSession,
  type FormatStyleProperty,
  type FormatTurnInto,
  type FormatInlineStyles,
} from "./format-bar-state";
import { formatTurnInto } from "./format-turn-into";
import { WORD_STYLE_DRAWING } from "./format-word-style";
import {
  INLINE_EDIT_DISCARDED,
  INLINE_EDIT_UNAVAILABLE,
  INLINE_EDIT_UNCHANGED,
  type InlineEditOutcome,
} from "./inline-edit-outcome";
import {
  holdsWholePassageBlocks,
  richInlineTargets,
  richTextChanged,
  wholePassageProp,
} from "./inline-rich-text";
import { namedTarget } from "./inline-target";
import {
  passageKeptBy,
  passageMovedOn,
  passageNow,
  passageOp,
  type RichPassageAddress,
} from "./rich-passage";
import { announcePlaceholder, placeholderWordsAt } from "./text-placeholders";
import {
  runTurnInto,
  turnIntoOffers,
  TURN_INTO_TARGETS,
} from "./turn-into-verb";
import {
  crossedAtEdge,
  editableElement,
  EDITING_ATTRIBUTE,
  type InlineEdgeCrossing,
} from "./use-inline-text";

/**
 * What a `begin` handed over: the element, where a pointer fell on it, and
 * where the caret goes when a key rather than a pointer opened it.
 */
interface Handover {
  readonly element: HTMLElement | null;
  readonly point: CaretPoint | null;
  /**
   * A character offset into the passage (past its end is its end), or a
   * block and an offset into its words.
   */
  readonly caret?: number | CaretPlace | undefined;
}

const NO_HANDOVER: Handover = { element: null, point: null };

/**
 * The passage's element in the document the canvas is drawn in, or `null`
 * when there is no document to search, as in a server render.
 */
function passageIn(
  doc: Document | null,
  editing: InlineRichTextEditing
): HTMLElement | null {
  return doc === null
    ? null
    : editableElement(doc, { nodeId: editing.nodeId, prop: editing.prop });
}

/**
 * A caret's place in a passage by its block: the passage's `block`-th
 * top-level block, `offset` characters into its words.
 */
interface CaretPlace {
  readonly block: number;
  readonly offset: number;
}

/**
 * Where the selection's caret is in `element`, by the top-level block it is
 * in: unlike a character offset alone, it tells the start of an empty
 * paragraph from the end of the heading before it.
 */
function caretPlaceIn(element: HTMLElement): CaretPlace | undefined {
  const selection = element.ownerDocument.getSelection();
  const at = selection?.focusNode ?? null;
  if (selection === null || at === null || !element.contains(at)) {
    return undefined;
  }
  const blocks = Array.from(element.children);
  const block = blocks.findIndex(child => child.contains(at));
  if (block === -1) return undefined;
  const line = blocks[block];
  const offset =
    line === undefined
      ? undefined
      : characterOffsetIn(line, at, selection.focusOffset);
  return offset === undefined ? undefined : { block, offset };
}

/** Where a point falls in a document's text, however this engine spells it. */
interface CaretLocator {
  /** WebKit and Chromium. */
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
  /** The standard spelling, which Firefox implements. */
  caretPositionFromPoint?: (
    x: number,
    y: number
  ) => { offsetNode: Node; offset: number } | null;
}

/** A point where the author pressed, in client coordinates. */
export interface CaretPoint {
  readonly x: number;
  readonly y: number;
}

/**
 * The text position under a point, as a range.
 *
 * Two spellings because no single one is implemented everywhere, and both are
 * optional because a runtime may have neither — jsdom does not, which is one of
 * the reasons this behaviour cannot be observed there at all.
 */
function caretRangeAt(
  document: Document,
  point: CaretPoint
): { container: Node; offset: number } | undefined {
  const locator: CaretLocator = document;
  const range = locator.caretRangeFromPoint?.(point.x, point.y);
  if (range)
    return { container: range.startContainer, offset: range.startOffset };
  const position = locator.caretPositionFromPoint?.(point.x, point.y);
  if (position)
    return { container: position.offsetNode, offset: position.offset };
  return undefined;
}

/**
 * Where the author's pointer fell inside an element, as a character offset into
 * its text.
 *
 * Taken from the POINT rather than from the document's selection, and that is
 * the whole difficulty. A press on a block is a grab, not a text selection —
 * the canvas suppresses the browser's own selection so that dragging a block
 * does not highlight its words — so at the moment a double-click arrives there
 * is no selection to read. Measured in a browser: `rangeCount` is 0. An earlier
 * version of this read the selection and therefore always answered `undefined`,
 * which sent every edit's caret to the end of the passage.
 *
 * Counted rather than kept as a range, because attaching REBUILDS the subtree:
 * a range captured now points at nodes that will not be in the document by the
 * time there is an editor to hand it to. An offset survives that.
 *
 * `undefined` when the point is outside this element or the engine cannot
 * locate it — both meaning "no better answer than the editor's own".
 */
function caretOffsetAt(
  element: HTMLElement,
  point: CaretPoint
): number | undefined {
  const found = caretRangeAt(element.ownerDocument, point);
  if (found === undefined) return undefined;
  return characterOffsetIn(element, found.container, found.offset);
}

/**
 * How many characters of `element`'s text come before a position in it, or
 * `undefined` when the position is outside it or no range can end there. The
 * one measure both a pointer's caret and the selection's are taken by.
 */
function characterOffsetIn(
  element: Element,
  container: Node,
  offset: number
): number | undefined {
  if (!element.contains(container)) return undefined;
  const upToCaret = element.ownerDocument.createRange();
  upToCaret.selectNodeContents(element);
  try {
    upToCaret.setEnd(container, offset);
  } catch {
    // The located node is not one this range can end in — an offset past its
    // length, or a node type the range refuses. The editor's own answer stands.
    return undefined;
  }
  return upToCaret.toString().length;
}

/** Where the selection's caret is in `element`, as a character offset. */
function selectionOffsetIn(element: HTMLElement): number | undefined {
  const selection = element.ownerDocument.getSelection();
  const at = selection?.focusNode;
  if (selection === null || at === null || at === undefined) return undefined;
  return characterOffsetIn(element, at, selection.focusOffset);
}

/** Which passage is being edited. */
export interface InlineRichTextEditing {
  readonly nodeId: string;
  readonly prop: string;
  /**
   * The placement and exposure a component's exposed passage is stored
   * under; absent for a node's own passage.
   */
  readonly exposure?: RichPassageAddress["exposure"];
}

export interface UseInlineRichTextResult {
  /** The passage being edited, or `null` when none is. */
  editing: InlineRichTextEditing | null;
  /**
   * Start editing a passage, reporting whether it could be.
   *
   * `prop` defaults to the block's FIRST declared rich value, which is what a
   * keyboard caller wants: it has a selected block and no element.
   *
   * `element` is the one a pointer landed on. A caller that has it should pass
   * it: finding the element again from the document alone searches the whole
   * page, and two canvases showing one document carry the same node ids — so
   * the search can answer with the other canvas's passage, attaching there
   * while committing here.
   */
  begin: (
    nodeId: string,
    prop?: string,
    element?: HTMLElement,
    point?: CaretPoint,
    exposure?: RichPassageAddress["exposure"],
    caret?: number
  ) => boolean;
  /**
   * Finish, writing whatever the author left behind.
   *
   * A caller about to hand the document somewhere else needs the outcome, not
   * just the document: its own copy is the one from before this commit, and a
   * REFUSED commit leaves the passage open with the author's words in it, so
   * closing or opening anything else on top of that destroys them.
   */
  commit: () => InlineEditOutcome;
  /** Finish, discarding it. */
  cancel: () => void;
}

/** One consumer's hold on the shared editor, as this module uses it. */
interface EditorSession {
  focus(at?: number | CaretPlace): void;
  read(): unknown;
  detach(): void;
  /** Keep this attachment when something else asks for the shared editor. */
  hold(): void;
  /** The format bar's verbs, where the editor offers them. */
  format?(mark: "bold" | "italic"): void;
  link?(url: string | null, options?: { readonly newTab?: boolean }): void;
  selection?(): FormatSelection | undefined;
  /** A whole passage's headings, lists and quote, where the editor has them. */
  block?(kind: FormatBlockAction): void;
  /** Every word format off the selected words, where the editor has it. */
  clearFormatting?(): void;
  /** A word style on the selected words, where the editor has it. */
  wordStyle?(id: string | null): void;
  /** The selected words' own colours, where the editor sets them. */
  readonly setStyle?: FormatSession["setStyle"];
}

/**
 * How a passage is attached: held to ONE paragraph, for a value restricted
 * to one (`oneParagraph`), by the engine's own restriction.
 */
interface AttachOptions {
  readonly paragraph?: {
    readonly restrict: (value: unknown) => {
      readonly value: unknown;
      readonly dropped: boolean;
    };
    readonly onDropped?: () => void;
    /**
     * Offered a change holding more than one paragraph can, with the whole
     * passage; `true` takes it, unrestricted, for the host to move.
     */
    readonly takeBlocks?: (value: unknown) => boolean;
    /** Told after every change of the words, with the restricted value. */
    readonly onChange?: (value: unknown) => void;
    readonly onSelection?: (state: FormatSelection) => void;
  };
  /** A whole passage's selection, told as it moves and changes. */
  readonly onSelection?: (state: FormatSelection) => void;
  /** How the words wearing a word style are drawn while edited. */
  readonly wordStyles?: {
    readonly classOf: (id: string) => string | undefined;
  };
  /** How the words' own colours are stored, drawn and pasted. */
  readonly styles?: FormatInlineStyles;
}

/** The bar's verbs on a session, when the editor offers all of them. */
function formatVerbs(session: EditorSession): FormatSession | null {
  if (
    session.format === undefined ||
    session.link === undefined ||
    session.selection === undefined
  )
    return null;
  return {
    format: mark => session.format?.(mark),
    link: (url, options) => session.link?.(url, options),
    selection: () => session.selection?.(),
    focus: () => session.focus(),
    // Offered only where the editor has it, so the bar draws its block
    // buttons only where pressing one does something.
    ...(session.block === undefined
      ? {}
      : { block: (kind: FormatBlockAction) => session.block?.(kind) }),
    // Offered only where the editor has it, as the block buttons are.
    ...(session.clearFormatting === undefined
      ? {}
      : { clearFormatting: () => session.clearFormatting?.() }),
    // And Word style, as the block buttons are.
    ...(session.wordStyle === undefined
      ? {}
      : { wordStyle: (id: string | null) => session.wordStyle?.(id) }),
    ...(session.setStyle === undefined
      ? {}
      : {
          setStyle: (property: FormatStyleProperty, value: string | null) =>
            session.setStyle?.(property, value),
        }),
  };
}

/**
 * How a one-paragraph value is attached: held to one paragraph by the engine's
 * own restriction, so the editor holds what is saved and drawn, with a paste
 * that lost formatting and every move of the selection told to the format bar.
 */
const ONE_PARAGRAPH_MODE: NonNullable<AttachOptions["paragraph"]> = {
  restrict: toOneParagraph,
  onDropped: () => formatBar.setDropped(true),
  onSelection: state => formatBar.selected(state),
};
const ONE_PARAGRAPH: AttachOptions = {
  paragraph: ONE_PARAGRAPH_MODE,
  // Marked words drawn with the page's own class while they are edited.
  wordStyles: WORD_STYLE_DRAWING,
};

/**
 * How a whole passage is attached: its selection told to the format bar, so
 * the bar says which marks, link and block are on under it.
 */
const WHOLE_PASSAGE: AttachOptions = {
  onSelection: state => formatBar.selected(state),
  wordStyles: WORD_STYLE_DRAWING,
};

/**
 * Hand the editor a passage, held to one paragraph when its value is one,
 * with what takes a paste of headings or lists into it where the host can.
 */
function attachPassage(
  live: LoadedEditor,
  element: HTMLElement,
  target: { readonly oneParagraph?: true },
  value: unknown,
  takeBlocks: ((value: unknown) => boolean) | undefined
): Attachment {
  const styles = formatBar.wordForms();
  const coloured: AttachOptions = styles === undefined ? {} : { styles };
  if (target.oneParagraph !== true) {
    return live.attach(element, value, { ...WHOLE_PASSAGE, ...coloured });
  }
  const mode =
    takeBlocks === undefined
      ? ONE_PARAGRAPH
      : { ...ONE_PARAGRAPH, paragraph: { ...ONE_PARAGRAPH_MODE, takeBlocks } };
  return live.attach(element, value, { ...mode, ...coloured });
}

/** The block a Text becomes when a paste brings it headings or lists. */
const PASTED_BLOCKS_TURN_INTO = TURN_INTO_TARGETS["turn-into-rich-text"];

/** The block a paste of headings or lists turns: a Text. */
const PASTED_BLOCKS_TURN_FROM = TURN_INTO_TARGETS["turn-into-text"];

/**
 * Whether the block is a Text that can be turned into a Rich text in this
 * page now. Only a Text: other words held to one paragraph (a heading's)
 * keep a paste to their words, as a heading is not a passage.
 */
function turnsIntoWholePassage(editor: EditorState, nodeId: string): boolean {
  const { document } = editor;
  const node = findNode(document.nodes, nodeId);
  if (node?.type !== PASTED_BLOCKS_TURN_FROM) return false;
  /*
   * Not a Text wearing a style: what a style made for a Text becomes on a
   * Rich text is decided with the site's styles, which "Turn into" from the
   * block's menu is given and a paste is not, so the style is kept by
   * leaving the block a Text.
   */
  if ((node.classes?.length ?? 0) > 0) return false;
  // Judged as the editor judges a turn: its locks and its size limits.
  return turnIntoOffers(document, nodeId, {
    planned: true,
    ask: editor.lockRefusalFor,
    limits: editor.limits,
  }).some(offer => offer.to === PASTED_BLOCKS_TURN_INTO && offer.enabled);
}

/**
 * Turn the block into a Rich text holding `words`, a paste's headings and
 * lists with the words around them, as ONE undo step: the editor's own turn,
 * judged as "Turn into" judges it, its new block given the passage as typed
 * rather than its words alone. The page it left and the passage's name, or
 * `null` when it did not.
 */
function turnHolding(
  editor: EditorState,
  nodeId: string,
  words: unknown
): { readonly written: BlockDocument; readonly prop: string } | null {
  const prop = wholePassageProp(PASTED_BLOCKS_TURN_INTO);
  if (prop === undefined) return null;
  let written: BlockDocument | null = null;
  runTurnInto(
    {
      document: editor.document,
      lockRefusalFor: editor.lockRefusalFor,
      apply: op => {
        if (op.kind !== "turnInto") return null;
        const node = { ...op.node, props: { ...op.node.props, [prop]: words } };
        written = editor.apply({ ...op, node });
        return written;
      },
    },
    nodeId,
    PASTED_BLOCKS_TURN_INTO,
    () => {},
    { limits: editor.limits }
  );
  return written === null ? null : { written, prop };
}

/**
 * What the bar offers a passage: a one-paragraph value (a Text's) its marks
 * and link; a whole passage (a Rich text's) those and its headings, lists and
 * quote, where the editor can change a block. `null` where the editor offers
 * the bar no verbs.
 */
function barActionsFor(
  target: { readonly oneParagraph?: true },
  verbs: FormatSession
): readonly FormatAction[] | null {
  if (target.oneParagraph === true) return TEXT_FORMAT_ACTIONS;
  return verbs.block === undefined ? null : RICH_TEXT_FORMAT_ACTIONS;
}

/**
 * Serve the format bar for the passage, where the editor can, with
 * "Turn into" where the block can be turned.
 */
function serveFormatBar(
  target: { readonly oneParagraph?: true },
  session: EditorSession,
  element: HTMLElement,
  finish: () => unknown,
  turnInto: () => FormatTurnInto | undefined
): void {
  const verbs = formatVerbs(session);
  if (verbs === null) return;
  const actions = barActionsFor(target, verbs);
  if (actions === null) return;
  const turn = turnInto();
  formatBar.open({
    element,
    session: verbs,
    actions,
    finish: () => {
      finish();
    },
    ...(turn === undefined ? {} : { turnInto: turn }),
  });
}

/** Which of the format bar's keys a press is, if any. */
function formatKeyOf(event: KeyboardEvent): "mark" | "link" | "bar" | null {
  if (commandWith(event, "b") || commandWith(event, "i")) return "mark";
  if (commandWith(event, "k")) return "link";
  return event.altKey && event.key === "F10" ? "bar" : null;
}

/**
 * The format bar's keys, for a passage it serves, answering whether the press
 * was one of them. ⌘B and ⌘I are the editor's own and are only kept from the
 * page's shortcuts; ⌘K opens the address field for the selected words (or the
 * link the caret is in); Alt+F10 takes the focus to the bar, as it takes it
 * to a toolbar everywhere else in the builder.
 */
function handleFormatKey(event: KeyboardEvent, element: HTMLElement): boolean {
  const served = formatBar.get().target;
  if (served?.element !== element) return false;
  const key = formatKeyOf(event);
  if (key === null) return false;
  event.stopPropagation();
  if (key === "mark") return true;
  event.preventDefault();
  if (key === "bar") {
    formatBar.requestFocus();
    return true;
  }
  const selection = served.session.selection();
  if (selection !== undefined && (!selection.collapsed || selection.link))
    formatBar.setLinking(true);
  return true;
}

/** Whether a key press is the platform's command modifier with `key`. */
function commandWith(event: KeyboardEvent, key: string): boolean {
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    event.key.toLowerCase() === key
  );
}

/** What asking the facade for the editor produced, as this module reads it. */
type Attachment =
  | { readonly status: "attached"; readonly session: EditorSession }
  | { readonly status: "refused"; readonly reason: "unsupported" | "held" };

/** The facade's editor, as this module uses it. */
interface LoadedEditor {
  /** Refused for a passage this editor cannot take, or while it is held. */
  attach(
    element: HTMLElement,
    value: unknown,
    options?: AttachOptions
  ): Attachment;
}

/**
 * Told how every finished edit turned out.
 *
 * A host cannot learn this from `commit`'s return value alone, because most
 * edits do not end by the host calling `commit`. Leaving the passage ends one,
 * so does opening another, so does the canvas unmounting — and the outcome that
 * most needs saying, an edit whose value stopped being editable while it was
 * open, is reached almost entirely through the first of those. A host reporting
 * only what its own calls returned would say nothing on the common path.
 *
 * Called for EVERY commit including the host's own, so that reporting has one
 * home. A host should read `commit`'s return value for control flow — whether
 * it may close, which document to save — and this for anything it says to the
 * author; doing both from the return value reports the same edit twice.
 */
export type InlineRichTextFinished = (outcome: InlineEditOutcome) => void;

/**
 * A passage carried across a frame's page replacement: its words as typed and
 * the baselines it opened with, for the next attach to take up.
 */
interface CarriedPassage {
  readonly editing: InlineRichTextEditing;
  readonly words: unknown;
  readonly opened: unknown;
  readonly baseline: unknown;
  /** Where the caret was, so the passage resumes there. */
  readonly caret?: number;
}

/**
 * Finish a carried passage that cannot go on in a page: written, as finishing
 * the edit would write it, unless the document moved on meanwhile or the
 * value can no longer be stored, which loses the words and is said.
 */
function settleCarried(
  editor: EditorState,
  carry: CarriedPassage
): InlineEditOutcome {
  if (!richTextChanged(carry.baseline, carry.words)) {
    return INLINE_EDIT_UNCHANGED;
  }
  if (passageMovedOn(editor, carry.editing, carry.opened)) {
    return INLINE_EDIT_DISCARDED;
  }
  const op = passageOp(
    editor,
    carry.editing,
    carry.words,
    carry.baseline,
    carry.opened
  );
  const written = op === null ? null : editor.apply(op);
  return written === null
    ? INLINE_EDIT_DISCARDED
    : { status: "written", document: written };
}

/** What a paste that turns its Text into a Rich text needs from the hook. */
interface PasteTurnHost {
  /** The passage: only a node's own is turned, never a component's. */
  readonly editing: InlineRichTextEditing;
  readonly editor: () => EditorState;
  /** The passage as typed, or `null` once the edit is not this one. */
  readonly typed: () => TypedPassage | null;
  /**
   * The block turned into the page `written`, holding the passage as its
   * `prop`, with the caret where the paste left it.
   */
  readonly turned: (
    written: BlockDocument,
    prop: string,
    caret: CaretPlace | undefined
  ) => void;
  /** The turn could not be made: the edit is finished as leaving it is. */
  readonly refused: () => void;
}

/** An open passage as typed, with where it opened and where the caret is. */
interface TypedPassage {
  readonly words: unknown;
  readonly editing: InlineRichTextEditing;
  readonly opened: unknown;
  readonly caret: CaretPlace | undefined;
}

/** The passage open on `element`, as typed, or `null` when none is. */
function passageTyped(
  live: {
    readonly session: EditorSession;
    readonly element: HTMLElement;
    readonly editing: InlineRichTextEditing;
    readonly opened: unknown;
  } | null,
  element: HTMLElement
): TypedPassage | null {
  if (live?.element !== element) return null;
  return {
    words: live.session.read(),
    editing: live.editing,
    opened: live.opened,
    caret: caretPlaceIn(element),
  };
}

/**
 * What a Text being typed answers a paste of headings, lists or a quote
 * with: the block becomes a Rich text holding them, the words around them
 * kept, as one undo step, and it opens again with the caret after the paste.
 * Decided at the change, and done once the editor has finished it. A paste
 * of nothing more than words, or one into a Text that cannot be turned, is
 * left to be restricted to its words, as before; a turn the page refuses
 * finishes the edit as leaving it would, which keeps the words.
 */
function pastedBlocksTaker(
  host: PasteTurnHost
): ((whole: unknown) => boolean) | undefined {
  if (host.editing.exposure !== undefined) return undefined;
  let taking = false;
  const turn = (): void => {
    const typed = host.typed();
    if (typed === null) return;
    const editor = host.editor();
    const turned = passageMovedOn(editor, typed.editing, typed.opened)
      ? null
      : turnHolding(editor, typed.editing.nodeId, typed.words);
    if (turned !== null) {
      host.turned(turned.written, turned.prop, typed.caret);
      return;
    }
    // Not taken after all: a later paste into the words held open is
    // offered again.
    taking = false;
    host.refused();
  };
  return whole => {
    if (taking) return true;
    if (!holdsWholePassageBlocks(whole)) return false;
    if (!turnsIntoWholePassage(host.editor(), host.editing.nodeId)) {
      return false;
    }
    taking = true;
    queueMicrotask(turn);
    return true;
  };
}

/**
 * How the editor is fetched.
 *
 * A parameter rather than a hard import so the rules of this hook can be
 * exercised without loading Lexical — and because the editor is genuinely
 * optional: a builder embedded somewhere that never supplies one still edits
 * plain text, and a passage simply does not open.
 */
export type InlineRichTextEditorLoader = () => Promise<LoadedEditor>;

/**
 * @param editor - the editor state whose document is being edited
 * @param load - how to obtain the shared rich-text editor
 * @param onFinished - told how every finished edit turned out
 * @param onEdge - asked to take the caret on to the next or previous text
 *   when an arrow key would move it past the passage's start or end
 * @returns the current edit and the ways in and out
 */
export function useInlineRichText(
  editor: EditorState,
  load: InlineRichTextEditorLoader | undefined,
  onFinished?: InlineRichTextFinished,
  onEdge?: InlineEdgeCrossing
): UseInlineRichTextResult {
  const [editing, setEditing] = useState<InlineRichTextEditing | null>(null);
  // The document the canvas is drawn in: the frame's when it is in one, where
  // a keyboard caller's passage is found.
  const canvasDocument = useCanvasFrame().document;

  /*
   * Read through refs inside the callbacks below rather than captured as
   * dependencies, so a commit is decided against the document as it stands now
   * rather than the one that was current when the caret went in.
   */
  const editorRef = useRef(editor);
  editorRef.current = editor;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  // Held in a ref for the same reason, and for one more: a host passing an
  // inline arrow would otherwise give `commit` a new identity every render, and
  // `commit` is what the handover effect depends on.

  /*
   * The loader, read through a ref for a reason that costs an author their
   * words otherwise.
   *
   * A consumer passing an inline closure — the ordinary way to write
   * `useInlineRichText(editor, () => import("..."))` — gives it a new identity
   * every render. As a DEPENDENCY that reruns the handover effect while the
   * element is still mounted, and the cleanup below deliberately releases a
   * held session because it assumes it is unmounting. So a re-render for any
   * unrelated reason would tear down a passage being kept open precisely
   * because its words exist nowhere else.
   *
   * The effect therefore depends on WHICH passage is being edited, not on how
   * the editor is fetched. A loader that changes mid-edit is not a reason to
   * re-open anything; the chunk in flight is already the right one.
   */
  /*
   * The host's ear and the loader, held together, and the document the canvas
   * draws in as of this render: the effect's cleanup compares it with the one
   * it attached in, which is how a frame REPLACING its page is told from the
   * passage closing.
   */
  const latest = useRef({ finished: onFinished, load, canvasDocument, onEdge });
  latest.current = { finished: onFinished, load, canvasDocument, onEdge };

  /*
   * A passage carried across a frame's page replacement: its words as typed
   * and the baselines it opened with, for the next attach to take up, so the
   * replacement neither writes an unfinished edit nor loses a refused one.
   */
  const carried = useRef<CarriedPassage | null>(null);

  /**
   * The element a pointer handed over, used in place of searching for one,
   * and where the pointer fell on it. Both or neither: they come with one
   * `begin` and are read together by the effect that follows it.
   *
   * A ref rather than state: it is read once by that effect, and re-rendering
   * for it would be a render nobody needs.
   */
  const handed = useRef<Handover>(NO_HANDOVER);

  /** The live editor, the element it holds, and what to put back. */
  const mounted = useRef<{
    session: EditorSession;
    element: HTMLElement;
    /**
     * WHICH passage this session was mounted for.
     *
     * Recorded with the session rather than read from the hook's current state
     * when the write happens. A caller that begins a second passage before the
     * first has released changes that state first, and the cleanup that follows
     * would then read the live session — the first passage — while addressing
     * the op with the second's node and prop, copying one block's words over
     * another. Bound here, a session can only ever write to the passage it was
     * opened for.
     */
    editing: InlineRichTextEditing;
    /**
     * The STORED passage the session was handed.
     *
     * Kept so the write can refuse when the document's copy has moved on:
     * another surface, an undo or an op from anywhere else can rewrite the same
     * prop while the caret is open, and this editor is holding a copy from
     * before that.
     */
    opened: unknown;
    /** The editor's own reading of the passage when it opened. */
    baseline: unknown;
    /**
     * Where the caret last was, as a character offset, kept as the author
     * moves it: by the time a frame replaces its page, the old page's
     * selection may be gone with it.
     */
    caret?: number;
    /**
     * The passage as it was when its write was last refused, while it stays
     * open. A second deliberate Escape over the SAME passage lets it go; one
     * revised since is a new write, tried again. Gone with the session.
     */
    refusedWith?: unknown;
  } | null>(null);

  /**
   * Take the subtree back, whatever else happens.
   *
   * Reads nothing. Whether the passage is worth reading is the caller's
   * question, and a `release` that answered it too made every caller look like
   * it had considered the answer.
   */
  const letGo = useCallback(() => {
    const live = mounted.current;
    mounted.current = null;
    setEditing(null);
    if (live === null) return;
    formatBar.close(live.element);
    // The element's markup and attributes are the editor's to put back: it is
    // what changed them, and it is what a plugin using the facade directly
    // relies on. Only this module's own mark is this module's to remove.
    live.session.detach();
    live.element.removeAttribute(EDITING_ATTRIBUTE);
    announcePlaceholder(live.element, undefined);
  }, []);

  /**
   * Say how an edit turned out, and answer with it.
   *
   * Every path out of `commit` goes through this, so a new one cannot be added
   * that a host never hears about — which is the defect this exists to close:
   * the outcome was reported at the two places the host itself called, and the
   * ways an edit actually ends most often are not those.
   */
  const report = useCallback(
    (outcome: InlineEditOutcome): InlineEditOutcome => {
      latest.current.finished?.(outcome);
      return outcome;
    },
    []
  );

  const commit = useCallback((): InlineEditOutcome => {
    const live = mounted.current;
    if (live === null) {
      // No session, but possibly a pending one: `editing` is set from the
      // moment the passage is requested and the editor arrives later. A
      // passage carried across a page replacement is the edit's outcome
      // while its editor loads, and is settled NOW: a host asking before it
      // saves or closes must not be told nothing changed.
      const pending = carried.current;
      carried.current = null;
      letGo();
      return report(
        pending === null
          ? INLINE_EDIT_UNCHANGED
          : settleCarried(editorRef.current, pending)
      );
    }
    /*
     * Let go only once the write is SETTLED, never before.
     *
     * Releasing is what destroys an author's words: they exist in the editor
     * and nowhere else, so tearing it down loses them and puts the page's older
     * copy back in their place with nothing said. So each way of failing to
     * write is asked first, and the ones an author can still act on keep the
     * passage open — their text stays on screen, and a second Escape discards
     * it deliberately.
     */
    // Read BEFORE detaching: a detached session answers nothing, deliberately,
    // so that a superseded one cannot read the live passage. Read before
    // JUDGING as well — every refusal below is a refusal to destroy something,
    // so whether there is anything to destroy is the first question.
    const next = live.session.read();
    const typed = richTextChanged(live.baseline, next);
    if (passageMovedOn(editorRef.current, live.editing, live.opened)) {
      /*
       * The document moved on. Holding the passage open protects an author's
       * words from being replaced by the older copy — but only if they wrote
       * any. A caret that merely sat in a passage has nothing to protect, and
       * refusing there is worse than doing nothing: the host cannot close, and
       * the untouched editor goes on showing the stale passage over the newer
       * one that arrived, until somebody presses Escape.
       */
      if (!typed) {
        letGo();
        return report(INLINE_EDIT_UNCHANGED);
      }
      /*
       * Held at the SHARED editor as well as here. This hook's own `begin`
       * guard covers one canvas; ownership of the editor is global, so a second
       * canvas with its own hook sees nothing mounted and would attach straight
       * over the top of these words.
       */
      live.session.hold();
      live.refusedWith = next;
      return report({ status: "refused", reason: "moved-on" });
    }
    // The passage this session was opened for, not whichever is current now.
    const op = passageOp(
      editorRef.current,
      live.editing,
      next,
      live.baseline,
      live.opened
    );
    if (op === null) {
      /*
       * Nothing to write here.
       *
       * `richInlineTextOp` refuses an unchanged passage, one the editor did not
       * return as rich text, and one whose node was deleted or locked while the
       * caret was in it. Where the author typed and the passage is still on the
       * page, it stays open with their words: they can copy them, and a second
       * Escape lets them go, so holding traps nobody. Where the element has left
       * the page there is nothing to hold them in, and whether the typing was
       * lost is worth saying; the comparison that says it is the one the op
       * made.
       */
      if (typed && live.element.isConnected) {
        live.session.hold();
        live.refusedWith = next;
        return report({ status: "refused", reason: "no-longer-editable" });
      }
      letGo();
      return report(typed ? INLINE_EDIT_DISCARDED : INLINE_EDIT_UNCHANGED);
    }
    const written = editorRef.current.apply(op);
    if (written === null) {
      /*
       * The op layer refused the group — a cap this passage would exceed, or a
       * node that went between the checks above and the write. Nothing was
       * applied, so the words are still only in the editor and the passage
       * stays open: an author who has hit a cap can shorten what they wrote.
       */
      live.session.hold();
      live.refusedWith = next;
      return report({ status: "refused", reason: "rejected" });
    }
    letGo();
    return report({ status: "written", document: written });
  }, [letGo, report]);

  const cancel = useCallback(() => {
    // Cancelling lets the words go, carried ones included.
    carried.current = null;
    letGo();
  }, [letGo]);

  const begin = useCallback(
    (
      nodeId: string,
      prop?: string,
      element?: HTMLElement,
      point?: CaretPoint,
      exposure?: RichPassageAddress["exposure"],
      caret?: number
    ) => {
      if (load === undefined) return false;
      // A component's exposed passage is named outright, through its
      // placement; a node's own is found among the passages it declares.
      const target =
        exposure === undefined
          ? namedTarget(
              richInlineTargets(editorRef.current.document, nodeId),
              prop
            )
          : prop === undefined
            ? undefined
            : (passageNow(editorRef.current, { nodeId, prop, exposure }) ??
              undefined);
      if (target === undefined) return false;
      /*
       * Finish the open passage FIRST, synchronously.
       *
       * Otherwise the old edit's effect cleanup runs after this one's state is
       * installed, and its `commit` clears `editing` — cancelling the passage
       * just requested instead of the one it belongs to. `useInlineEditing`
       * sequences this correctly, but this hook is exported on its own and its
       * `begin` does not oblige a caller to.
       *
       * A commit that REFUSED is still holding the previous passage, and the
       * words in it are the author's only copy. There is one editor, so opening
       * anything else supersedes that session and takes them with it — the
       * request is declined instead, which is what the return value is for.
       */
      if (mounted.current !== null && commit().status === "refused")
        return false;
      handed.current = {
        element: element ?? null,
        point: point ?? null,
        caret,
      };
      setEditing({
        nodeId: target.nodeId,
        prop: target.prop,
        ...(exposure === undefined ? {} : { exposure }),
      });
      return true;
    },
    [commit, load]
  );

  /*
   * Drop an edit the author has already walked away from.
   *
   * The editor arrives asynchronously, and until it does the element is neither
   * focused nor editable — this module marks it inside `attach`. So none of the
   * ordinary ways of leaving a block emit `blur`: clicking the canvas
   * background, selecting another block, or deselecting from the keyboard each
   * change only the selection. Nothing would cancel the pending load, and when
   * it landed it would attach to the passage they left and take the caret back.
   *
   * Only a load that has NOT attached yet is dropped this way. Once the editor
   * is live the element is focused, leaving it blurs, and blur commits — so
   * cancelling here as well would throw away what the author had just typed.
   */
  useEffect(() => {
    if (editing === null || mounted.current !== null) return;
    if (editor.selectedId === passageKeptBy(editing)) return;
    cancel();
  }, [editor.selectedId, editing, cancel]);

  /*
   * Hand the subtree over, and take it back on the way out.
   *
   * In an effect rather than in `begin` so the handover happens after React has
   * finished rendering: attaching an editor mid-render fights whatever the
   * renderer is about to commit.
   */
  useEffect(() => {
    if (editing === null) return;
    // Read once, here, rather than depended on — see `latest`. A host that
    // supplies no loader edits plain text and simply never opens a passage.
    const fetch = latest.current.load;
    if (fetch === undefined) {
      // No editor to resume a carried passage in: it is finished here.
      const pending = carried.current;
      if (pending !== null) {
        carried.current = null;
        setEditing(null);
        report(settleCarried(editorRef.current, pending));
      }
      return;
    }
    // The element the gesture landed on, when there was one. Searching the
    // canvas's document is the fallback for a keyboard caller, which has no
    // element: the frame's when the canvas is in one.
    const { element: given, point, caret: keyed } = handed.current;
    handed.current = NO_HANDOVER;
    /*
     * The carry stays where it is until a session takes it up: a second page
     * replacement before the editor arrives runs this again, and the words
     * must still be there. One carried for a different passage cannot go on.
     */
    const pending = carried.current;
    const carry = pending?.editing === editing ? pending : null;
    if (pending !== null && carry === null) {
      carried.current = null;
      report(settleCarried(editorRef.current, pending));
    }
    const element = given ?? passageIn(canvasDocument, editing);
    if (element === null) {
      // Nothing on screen carries this passage. The node may have been removed
      // between the request and this effect; dropping the edit is the honest
      // answer, and leaving `editing` set would show a caret nobody can see.
      // Words carried from a replaced page have nowhere to go here.
      setEditing(null);
      if (carry !== null) {
        carried.current = null;
        report(settleCarried(editorRef.current, carry));
      }
      return;
    }

    let cancelled = false;
    /*
     * A paste of headings, lists or a quote into a Text: the block becomes a
     * Rich text holding them, the words around them kept, as one undo step,
     * and it opens again with the caret after the paste. Decided here, at the
     * change, and done once the editor has finished it. Where the block
     * cannot be turned, or the turn is refused, the paste is restricted to
     * its words as before and the edit written as leaving it writes it.
     */
    const takeBlocks = pastedBlocksTaker({
      editing,
      editor: () => editorRef.current,
      typed: () => passageTyped(mounted.current, element),
      turned: (written, prop, caret) => {
        letGo();
        report({ status: "written", document: written });
        // Opened again on its passage, with the caret after the paste: the
        // author goes on typing. The page draws the new block first.
        handed.current = { element: null, point: null, caret };
        setEditing({ nodeId: editing.nodeId, prop });
      },
      refused: () => {
        commit();
      },
    });
    /*
     * The POINT is taken now and the offset from it later.
     *
     * The ref has to be cleared synchronously, or a second edit begun before
     * this one attaches inherits its gesture. The offset must not be computed
     * yet though: it is a character count into the passage, and the passage can
     * be rewritten while the editor loads — an offset measured against the old
     * text lands somewhere unrelated in the new, or past its end. The element
     * still holds what the page rendered when the loader resolves, because this
     * is what replaces it.
     */
    void fetch().then(
      live => {
        /*
         * The author may have left before the chunk arrived. Attaching then
         * would put a caret into a passage they are no longer editing.
         *
         * All three conditions are asked, because `cancelled` alone is not
         * enough: it is set by an effect CLEANUP, and this callback can run
         * before React has flushed that — so a selection that has already moved
         * is visible here while the cleanup that would record it has not run.
         */
        if (cancelled) return;
        if (editingRef.current !== editing) return;
        if (editorRef.current.selectedId !== passageKeptBy(editing)) return;
        /*
         * The ELEMENT can go while the chunk is in flight, without the edit
         * being cancelled: React re-renders the canvas and replaces this
         * subtree, and the node captured before the request is then detached
         * while the passage is still selected and still being edited. None of
         * the three checks above sees that — they ask about the edit, not about
         * the element it was measured against.
         *
         * Attaching anyway puts the editor on a node nobody is looking at: no
         * caret appears, typing goes nowhere visible, and the commit writes
         * back whatever that orphan holds.
         */
        if (!element.isConnected) {
          setEditing(null);
          return;
        }
        /*
         * Read the passage NOW, not before the chunk was requested.
         *
         * An undo, a remote update or another surface can rewrite it while the
         * editor is in flight, and the page has already re-rendered with the
         * new words by the time this runs. Attaching the copy taken earlier
         * puts the caret into content nobody can see any more, and the first
         * thing the author types is refused as `moved-on` — a write lost to a
         * conflict that had already resolved before the editor existed.
         */
        const target = passageNow(editorRef.current, editing);
        if (target === null) {
          // The passage stopped being editable while the chunk was loading.
          // A carry is settled by the cleanup this sets off.
          setEditing(null);
          return;
        }
        /*
         * Measured BEFORE the handover, and that ordering is the whole point.
         *
         * Attaching replaces this subtree and applies the editor's own theme —
         * a heading's size, a list's indentation, a table's box all change — so
         * hit-testing afterwards asks where a point falls in a layout the
         * author never saw. It is measured here rather than before the chunk
         * was requested, because the passage may have been rewritten while it
         * was in flight: this is the first moment where what is on screen is
         * also what is about to be edited.
         */
        const caret = point === null ? keyed : caretOffsetAt(element, point);
        // A one-paragraph value is held to it while it is typed, by the
        // restriction it is saved and drawn by; either kind of passage has
        // its selection told to the format bar.
        const attachment = attachPassage(
          live,
          element,
          target,
          carry === null ? target.value : carry.words,
          takeBlocks
        );
        if (attachment.status === "refused") {
          /*
           * Dropping this edit is right either way: it leaves the passage as the
           * page rendered it, which is the only outcome that cannot lose words,
           * here or in whatever is holding on.
           *
           * The two reasons differ in what a host can say about it. A passage
           * this editor cannot represent is nothing the author did and nothing
           * they can act on, so it passes in silence. An editor busy protecting
           * an edit elsewhere is worth saying: otherwise their gesture appears
           * to do nothing, which is the same silent refusal this module already
           * refuses to ship on the way OUT of an edit.
           */
          setEditing(null);
          if (attachment.reason === "held") report(INLINE_EDIT_UNAVAILABLE);
          return;
        }
        const session = attachment.session;
        // Taken up: the session holds the words now.
        carried.current = null;
        element.setAttribute(EDITING_ATTRIBUTE, editing.prop);
        // The gray words an empty Text shows, said to a screen reader as well.
        announcePlaceholder(
          element,
          placeholderWordsAt(
            editorRef.current.document.nodes,
            editing.nodeId,
            editing.prop,
            registeredBlocks()
          )
        );
        session.focus(carry?.caret ?? caret);
        mounted.current = {
          session,
          element,
          editing,
          // The RAW stored value, kept so the write can tell one unusable value
          // from another — the narrowed form collapses them all to `undefined`.
          opened: carry === null ? target.stored : carry.opened,
          // Taken AFTER the editor loaded the value, so it is the editor's own
          // reading of an untouched passage — which is what makes an unchanged
          // edit compare equal rather than differing by normalisation alone.
          // A carried passage keeps the baselines it opened with.
          baseline: carry === null ? session.read() : carry.baseline,
        };
        serveFormatBar(target, session, element, commit, () =>
          formatTurnInto({
            editing,
            editor: () => editorRef.current,
            typed: () => {
              const live = mounted.current;
              return live === null || live.session !== session
                ? null
                : {
                    editing: live.editing,
                    words: session.read(),
                    baseline: live.baseline,
                    opened: live.opened,
                  };
            },
            commit,
          })
        );
      },
      () => {
        /*
         * The chunk did not arrive. Leaving `editing` set would show a passage
         * marked as being edited with no editor behind it — and because the
         * element then swallows the double-click that would retry, the author
         * would be locked out of it for the rest of the session.
         *
         * Dropping the edit puts the gesture back in their hands. The loader
         * discards its rejected promise, so the next double-click genuinely
         * tries again rather than replaying the failure.
         */
        if (!cancelled) setEditing(null);
      }
    );

    /*
     * Stopped at the element rather than by teaching the canvas about editing.
     * Selection and dragging both listen on the canvas root, so a press inside
     * the passage would start a drag instead of placing the caret — and the
     * rule belongs to the element that is currently something else.
     */
    const swallow = (event: Event) => event.stopPropagation();
    /*
     * Escape keeps what was typed and ends the edit, as leaving the passage
     * does; the NEXT Escape selects the block's parent. Where the write is
     * refused the passage stays open with the words in it, and a second
     * Escape then lets them go: the author's deliberate way out of a write
     * the page will not take. A passage revised since the refusal is a new
     * write, tried again. A held key's auto-repeat is not a second press: it
     * would destroy the words before the author let go of the key.
     */
    /*
     * An arrow key at the passage's start or end takes the caret on to the
     * text before or after it, as moving through a document does; anywhere
     * else it moves through the words, as the editor moves it. Heard before
     * the editor's own keys, which a key taken on never reaches.
     */
    const onArrowKey = (event: KeyboardEvent) => {
      crossedAtEdge(
        event,
        element,
        latest.current.onEdge,
        () => commit().status !== "refused"
      );
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (handleFormatKey(event, element)) return;
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      const live = mounted.current;
      if (
        live?.refusedWith !== undefined &&
        !richTextChanged(live.refusedWith, live.session.read())
      ) {
        cancel();
        return;
      }
      commit();
    };
    /*
     * Enter in words that take their line breaks on Shift+Enter (a heading's)
     * ends the edit, as it did when a heading was typed as plain text;
     * Shift+Enter is the break, which the editor types. Heard before the
     * editor's own key handling, in the capture phase, since the editor
     * turns Enter into a line break in one paragraph. Whether the value
     * takes breaks is read from its schema at the press, as the plain-text
     * editor reads it. Not while an input method is composing, whose Enter
     * picks a word (Safari's confirming Enter included). Enter only finishes: where the write is refused it tries
     * again, and never lets the typed words go, which only a second Escape
     * does.
     */
    const onEnterKey = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.shiftKey || composingKey(event)) {
        return;
      }
      if (passageNow(editorRef.current, editing)?.lineBreaks !== true) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.repeat) return;
      commit();
    };

    /*
     * Leaving the passage finishes the edit, as it does for plain text. Enter
     * is NOT an exit here, except in a heading's words (above): a passage
     * holds paragraphs, and a Text its line breaks, so Enter belongs to the
     * value. Nor is moving to the format bar: an author pressing
     * its buttons, or typing a link's address, is still editing.
     */
    const onBlur = () => {
      if (formatBar.holdsFocus()) return;
      commit();
    };

    const trackCaret = () => {
      const live = mounted.current;
      if (live?.element === element) live.caret = selectionOffsetIn(element);
    };
    element.ownerDocument.addEventListener("selectionchange", trackCaret);
    element.addEventListener("keydown", onEnterKey, true);
    element.addEventListener("keydown", onArrowKey);
    element.addEventListener("keydown", onKeyDown);
    element.addEventListener("blur", onBlur);
    element.addEventListener("pointerdown", swallow);
    element.addEventListener("click", swallow);
    element.addEventListener("dblclick", swallow);
    return () => {
      cancelled = true;
      /*
       * Give the element back on the way out, not only when the author leaves
       * the passage. Unmounting the canvas — a navigation, a field removed,
       * access revoked — removes the focused element without reliably firing
       * `blur`, so nothing else would run: the editor would stay attached to a
       * detached tree, holding its listeners and its state, until some later
       * passage displaced it.
       */
      /*
       * COMMITTED, not discarded. Rich keystrokes go into the editor's own
       * history and never touch the document until an edit finishes, so the
       * canvas op history — which is what the unsaved-work guard reads — is
       * still at zero while a passage is being typed. Detaching without writing
       * would drop the words AND leave the guard silent about it, so a
       * navigation nobody warned about takes the work with it.
       */
      const live = mounted.current;
      const replaced =
        latest.current.canvasDocument !== canvasDocument &&
        editingRef.current === editing;
      if (live !== null && replaced) {
        /*
         * The frame REPLACED its page under the open passage, and this effect
         * runs again for the new one. Carried rather than committed: the
         * author has not finished, and a refused write here would lose the
         * words with the old page.
         */
        carried.current = {
          editing,
          words: live.session.read(),
          opened: live.opened,
          baseline: live.baseline,
          caret: live.caret,
        };
        mounted.current = null;
        formatBar.close(live.element);
        live.session.detach();
        live.element.removeAttribute(EDITING_ATTRIBUTE);
        announcePlaceholder(live.element, undefined);
      } else if (live !== null) {
        commit();
        /*
         * A refusal keeps the session by design, because staying open is what
         * saves the words. Here there is nowhere to stay: the element is being
         * removed, so the choice is between losing the text and ALSO leaving an
         * editor attached to a detached tree, holding its listeners and its
         * state until some later passage displaces it. Released explicitly.
         */
        if (mounted.current !== null) letGo();
      } else if (!replaced && carried.current !== null) {
        // A carry no session took up — the passage closed, the canvas went,
        // or the editor never arrived — is finished here, never dropped.
        const pending = carried.current;
        carried.current = null;
        report(settleCarried(editorRef.current, pending));
      }
      element.ownerDocument.removeEventListener("selectionchange", trackCaret);
      element.removeEventListener("keydown", onEnterKey, true);
      element.removeEventListener("keydown", onArrowKey);
      element.removeEventListener("keydown", onKeyDown);
      element.removeEventListener("blur", onBlur);
      element.removeEventListener("pointerdown", swallow);
      element.removeEventListener("click", swallow);
      element.removeEventListener("dblclick", swallow);
    };
  }, [editing, cancel, commit, letGo, report, canvasDocument]);

  return { editing, begin, commit, cancel };
}
