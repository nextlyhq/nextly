/**
 * The shapes a host of the inline editor sees: the editor and its
 * attachment, a session's verbs, what a selection reads as, the paragraph
 * mode a host may ask for, and the ways an attach is refused. Types only;
 * no Lexical type crosses this boundary.
 */

import type {
  InlineStyleForms,
  InlineStyleProperty,
  InlineStyleValue,
} from "../inline-styles";
import type {
  InlineWordStyleState,
  InlineWordStyles,
} from "../inline-word-style";

/** One consumer's hold on the shared editor, for as long as it owns it. */
export interface InlineRichTextSession {
  /**
   * Put the caret in the attached element.
   *
   * `at` is a character offset into the passage's text — where the author's
   * gesture landed. Without one the caret goes wherever the editor puts it,
   * which is the END of the passage: `focus()` calls `root.selectEnd()` when
   * the state carries no selection, and a freshly parsed state never does. So
   * a caller that knows where the author clicked must say so, or their first
   * keystroke appends to the end of the passage instead of editing the word
   * they double-clicked.
   *
   * `at` may also name a block and an offset into its words
   * ({@link InlineCaretPlace}): where a character offset alone is ambiguous,
   * as at the start of an empty paragraph after a heading, which has the
   * same offset as the heading's end.
   */
  focus(at?: number | InlineCaretPlace): void;
  /**
   * The passage as it now stands, in the stored shape.
   *
   * `undefined` once this session has been superseded or detached, because the
   * editor has moved and its state is another passage's. Answering with that
   * state instead is how one block's words get written into another.
   */
  read(): unknown;
  /**
   * Release the element, if this session still owns it.
   *
   * A no-op once superseded, for the same reason `read` answers nothing: the
   * root belongs to whoever attached last, and tearing it down from a stale
   * session takes the live one's editor away.
   */
  detach(): void;
  /**
   * Keep this attachment against a later request to move the editor.
   *
   * There is ONE editor behind every consumer, so ownership is global while a
   * decision to preserve an edit is local to whoever made it. A consumer that
   * has refused to write — because the words exist only in this editor and
   * nowhere else — has to say so HERE, or the next `attach` from anywhere,
   * including another canvas with its own hook, supersedes it and the words go
   * with it.
   *
   * Cleared by detaching, which is the only way this attachment ends — so a
   * holder MUST detach. There is one editor for the whole admin, and a hold
   * left standing refuses every later attachment anywhere in it; nothing times
   * it out, because an editor that let go on a timer would lose the words at a
   * moment nobody chose.
   */
  hold(): void;
  /**
   * Turn a mark on or off over the selection, as its keyboard shortcut does.
   * Only bold and italic: the marks a one-paragraph passage keeps, and the
   * two a toolbar offers.
   */
  format(mark: InlineMark): void;
  /**
   * Take every word format off the selected words, and nothing else: the
   * format bits (bold, italic, underline, a case, …) and the inline style
   * (a colour, a highlight, a size) of each run the selection covers, split
   * at its edges so the words either side keep theirs. A link stays a link,
   * since its address is content rather than a look, and the blocks stay as
   * they are, since a heading, a list or a quote is the passage's structure.
   * With only a caret, the words are left and what is typed next is plain.
   */
  clearFormatting(): void;
  /**
   * Give the selected words the word style `id`, or take theirs off with
   * `null` (`inline-word-style`). Only the selected characters change; a
   * caret alone changes nothing.
   */
  wordStyle(id: string | null): void;
  /**
   * Give the selected words a value for one property of their own style, as the
   * passage stores it ({@link InlineStyleForms}), or take it off with `null`.
   *
   * Applied to the selection the author last made, as {@link link} is. The
   * runs are split at its edges, so the words either side keep theirs, and
   * runs left with equal styles join again. With only a caret, what is typed
   * next takes it.
   */
  setStyle(property: InlineStyleProperty, value: string | null): void;
  /**
   * Make the selection a link to `url`, or take the link off it with `null`.
   *
   * Applied to the selection the author last made in the passage, so a field
   * that took the focus to ask for the address does not lose what it applies
   * to. `newTab` opens it in a new tab.
   */
  link(url: string | null, options?: { readonly newTab?: boolean }): void;
  /** What the selection holds now, or `undefined` once superseded. */
  selection(): InlineSelectionState | undefined;
  /**
   * Make the block the caret is in (every block the selection touches) a
   * heading, a list or a quote, as a toolbar's button does: pressed again on
   * a block that already is one, it goes back to a paragraph. A no-op on a
   * passage held to one paragraph, which holds no blocks but its one.
   */
  block(kind: InlineBlockKind): void;
}

/**
 * A caret's place in a passage by its block: the passage's `block`-th
 * top-level block, `offset` characters into its words.
 */
export interface InlineCaretPlace {
  readonly block: number;
  readonly offset: number;
}

/** A mark a toolbar turns on and off. */
export type InlineMark = "bold" | "italic";

/**
 * A block a toolbar makes the selected one: the headings, lists and quote a
 * passage's toolbar offers, and the paragraph pressing one again goes back to.
 */
export type InlineBlockKind =
  | "paragraph"
  | "h2"
  | "h3"
  | "bullet"
  | "number"
  | "quote";

/** What the selection in an attached passage holds. */
export interface InlineSelectionState {
  /** No words are selected: the caret sits between two characters. */
  readonly collapsed: boolean;
  readonly bold: boolean;
  readonly italic: boolean;
  /** The word styles the selected words wear, each once; `null` for none. */
  readonly wordStyles: InlineWordStyleState;
  /** The link the selection is in, if any. */
  readonly link: { readonly url: string; readonly newTab: boolean } | null;
  /** What the selected words hold of each property a toolbar sets. */
  readonly styles: Readonly<Record<InlineStyleProperty, InlineStyleValue>>;
  /**
   * The block the caret is in, so a toolbar says which of its blocks is on;
   * `other` for one it offers no button for (an H1, a checklist, a table).
   */
  readonly block: InlineBlockKind | "other";
}

/**
 * How a passage restricted to ONE paragraph is edited: words with bold,
 * italic, links and line breaks, nothing more.
 *
 * The restriction itself is the caller's, handed in rather than restated
 * here: this package does not depend on the engine that defines the stored
 * format, and a second statement of "what a one-paragraph value may hold"
 * would drift from the one the page is saved and drawn by.
 */
export interface InlineParagraphMode {
  /**
   * The restriction: the value as one paragraph, and whether it left
   * anything out. Run after every change, so what the author sees is what
   * will be stored; a paste of headings or lists becomes their words.
   */
  readonly restrict: (value: unknown) => {
    readonly value: unknown;
    readonly dropped: boolean;
  };
  /** Told when a change lost something the passage cannot hold. */
  readonly onDropped?: () => void;
  /**
   * Offered, before the restriction, a change that brought more than the
   * passage can hold (a paste of headings or lists), with the whole passage
   * as it now stands. Answering `true` takes it: the editor leaves it as it
   * is, unrestricted and unreported, for a host about to move it somewhere
   * that holds it (the block becoming one that keeps headings and lists).
   * Answering `false`, or no host, restricts it as before.
   */
  readonly takeBlocks?: (value: unknown) => boolean;
  /**
   * Told after every change of the words, with the restricted value, so a
   * host can write it as it is typed.
   */
  readonly onChange?: (value: unknown) => void;
  /** Told when the selection, or the marks under it, change. */
  readonly onSelection?: (state: InlineSelectionState) => void;
}

/** How a passage is attached. */
export interface InlineAttachOptions {
  /** How a run's style is stored and drawn; see {@link InlineStyleForms}. */
  readonly styles?: InlineStyleForms;
  /** Restrict the passage to one paragraph; see {@link InlineParagraphMode}. */
  readonly paragraph?: InlineParagraphMode;
  /**
   * Told when the selection, or what is under it, changes, for a whole
   * passage. A passage held to one paragraph tells its own mode's
   * `onSelection` instead.
   */
  readonly onSelection?: (state: InlineSelectionState) => void;
  /**
   * How the host draws its word styles while the words are edited; without
   * it, marked words keep their mark and draw plain here.
   */
  readonly wordStyles?: InlineWordStyles;
}

/** Why the editor would not take a passage. */
export type InlineRichTextRefusal =
  /**
   * This passage cannot be represented here — a node type the registry does not
   * know, a decorator, or a value that will not serialize. Nothing about it
   * changes by waiting.
   */
  | "unsupported"
  /**
   * The editor is HELD by an attachment protecting words that exist nowhere
   * else. A different value entirely, and the only thing that resolves it is
   * finishing the edit that is holding on — which is why a caller has to be
   * able to tell the two apart rather than seeing one absence.
   */
  | "held";

/** What asking for the editor produced. */
export type InlineRichTextAttachment =
  | { readonly status: "attached"; readonly session: InlineRichTextSession }
  | { readonly status: "refused"; readonly reason: InlineRichTextRefusal };

/** The one operation the page builder needs; everything else hangs off it. */
export interface InlineRichTextEditor {
  /**
   * Hand the editor to an element and load a value into it.
   *
   * Supersedes any previous attachment: the element it held is released and
   * restored first, so an author moving between passages never leaves two live.
   *
   * Refused when this passage must NOT be edited here — see the module for the
   * cases — and when the live attachment is HELD, because superseding one that
   * is deliberately keeping an author's unwritten words would destroy exactly
   * what holding it protects. Refusing leaves the passage as the page rendered
   * it, which is the only outcome that cannot lose an author's work.
   *
   * The reason is STATED rather than left as an absence: a host can do nothing
   * about a passage this editor cannot represent, and can do something about an
   * editor that is busy — at minimum say so, since the author's gesture
   * otherwise appears to do nothing at all.
   *
   * @param element - the element to edit inside
   * @param value - the stored passage, or anything unusable for an empty one
   * @returns the caller's hold on the editor, or why it was refused
   */
  attach(
    element: HTMLElement,
    value: unknown,
    options?: InlineAttachOptions
  ): InlineRichTextAttachment;
}
