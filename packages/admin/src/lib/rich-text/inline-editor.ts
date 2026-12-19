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

import type {
  EditorState,
  ElementNode,
  LexicalNode,
  RangeSelection,
} from "lexical";

import {
  drawnJson,
  rewriteStyles,
  type InlineStyleForms,
  type InlineStyleProperty,
  type InlineStyleValue,
} from "./inline-styles";
import {
  wordStyleTools,
  type InlineWordStyles,
  type InlineWordStyleState,
} from "./inline-word-style";

export type {
  InlineStyleForms,
  InlineStyleProperty,
  InlineStyleValue,
} from "./inline-styles";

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

/**
 * An empty passage, which is ONE empty paragraph rather than nothing.
 *
 * Lexical refuses an editor state with no children, and a root with none also
 * renders to nothing at all — leaving an author an element with no line to put
 * a caret on.
 */
const EMPTY_STATE = JSON.stringify({
  root: {
    type: "root",
    format: "",
    indent: 0,
    version: 1,
    direction: null,
    children: [
      {
        type: "paragraph",
        format: "",
        indent: 0,
        version: 1,
        direction: null,
        children: [],
      },
    ],
  },
});

/**
 * The value to load, as Lexical takes it.
 *
 * A stored passage is used only when it carries a root with children. Anything
 * else — a string left by a document written before the prop was rich, a null,
 * a half-written object — becomes an empty passage rather than an exception
 * thrown into the canvas while an author is trying to type.
 *
 * Checked structurally rather than by the engine's predicate because this
 * package cannot depend on it; the check is narrower here on purpose, asking
 * only what Lexical itself will refuse.
 */
function loadable(value: unknown): string | null {
  const children = (
    value as { root?: { children?: unknown } } | null | undefined
  )?.root?.children;
  // Optional chaining answers `undefined` for a primitive and for null alike,
  // so the three ways a value can fail to be a passage collapse into one test.
  // NOT a passage at all: an empty one is the right reading, and there is
  // nothing to lose by starting from empty.
  if (!Array.isArray(children) || children.length === 0) return EMPTY_STATE;
  /*
   * It IS a passage, so failing to serialize it is a different answer.
   *
   * Serialization is not safe merely because the shape is: a cycle throws, a
   * `BigInt` throws, a `toJSON` returning nothing yields `undefined`, and
   * `JSON.stringify` itself recurses — a validly stored passage nested a few
   * thousand containers deep raises `RangeError` while sitting far below the
   * document's byte cap.
   *
   * Reading any of those as "empty" would hand the editor an empty passage over
   * content that is really there, and the author's first keystroke would commit
   * it. `null` refuses instead, and the passage stays as the page rendered it.
   */
  try {
    return JSON.stringify(value) ?? null;
  } catch {
    return null;
  }
}

/**
 * A toolbar's verbs are applied at once rather than batched to the next
 * microtask, so what is read straight after a press (a "Turn into" judged on
 * the words, an edit finished by the next click) already holds it.
 */
const DISCRETE = { discrete: true } as const;

/** Asked of Lexical for a style property no run sets; no style holds it. */
const UNSET = "(unset)";

/** What a registration the passage does not need returns, to stop nothing. */
const noop = (): void => {};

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

/**
 * What the editor changes about an element it is given, and how to put it back.
 *
 * `setRootElement` mutates the root: it writes `data-lexical-editor` and three
 * inline styles, and it does NOT set `contentEditable` — the editor expects an
 * element that is already editable, so an element handed over without it takes
 * no caret and no typing. It also does not undo any of this on release.
 *
 * The caller cannot be asked to know that. Whatever this module turns on, it
 * turns off again, so an element comes back the way it arrived rather than
 * keeping `white-space: pre-wrap` on a published canvas for the rest of the
 * session.
 */
interface RootMarks {
  readonly contentEditable: string | null;
  readonly style: string | null;
  readonly lexical: string | null;
  /**
   * Written by the editor on FOCUS rather than on attach, which is why
   * restoring the three above is not enough.
   *
   * Measured: focusing sets `off`, and releasing the root removes the attribute
   * outright. So an element that arrived WITHOUT one is already returned as it
   * came; what is lost is an element that arrived WITH a value, which comes
   * back with none — changing how a mobile keyboard behaves in a host that
   * reuses the element for anything else.
   */
  readonly autocapitalize: string | null;
  /**
   * The child NODES the element arrived with — the nodes themselves, not their
   * markup.
   *
   * `setRootElement` replaces the root's children with the editor's own
   * reconciled output, and passing `null` clears them rather than putting the
   * originals back. Restoring only attributes would leave a caller that edited
   * nothing holding an empty element.
   *
   * Reparsing the markup would look identical and be wrong. The caller here is
   * React: it rendered those children and its fibers still point at the exact
   * node objects. Reinserting freshly-parsed copies leaves those fibers
   * addressing nodes that are no longer in the document, so the next render
   * updates detached nodes while the canvas keeps showing the stale copies —
   * and nothing reports it, because the markup compares equal.
   */
  readonly children: readonly ChildNode[];
}

function markRoot(element: HTMLElement): RootMarks {
  const marks: RootMarks = {
    contentEditable: element.getAttribute("contenteditable"),
    style: element.getAttribute("style"),
    lexical: element.getAttribute("data-lexical-editor"),
    autocapitalize: element.getAttribute("autocapitalize"),
    children: [...element.childNodes],
  };
  element.setAttribute("contenteditable", "true");
  return marks;
}

/** Restores an attribute, removing it when it was absent to begin with. */
function restore(element: HTMLElement, name: string, was: string | null): void {
  if (was === null) element.removeAttribute(name);
  else element.setAttribute(name, was);
}

function unmarkRoot(element: HTMLElement, marks: RootMarks): void {
  /*
   * The original node objects, not copies of them — see {@link RootMarks}.
   *
   * Collected into a fragment and inserted as ONE argument rather than spread:
   * a spread passes every child as an argument, and a passage long enough
   * exceeds the call's own argument limit — turning a restore into a throw on
   * the way out of an edit, which is the worst possible moment for one.
   */
  const restored = element.ownerDocument.createDocumentFragment();
  for (const child of marks.children) restored.append(child);
  element.replaceChildren(restored);
  restore(element, "contenteditable", marks.contentEditable);
  restore(element, "style", marks.style);
  restore(element, "data-lexical-editor", marks.lexical);
  restore(element, "autocapitalize", marks.autocapitalize);
}

/**
 * Word's list paragraph: `mso-list:l<list> level<depth> lfo<n>` in its
 * `style` attribute, read from the attribute itself because a browser's CSS
 * parser drops the property, which it does not know.
 */
const WORD_LIST_ITEM = /mso-list:\s*l(\d+)\s+level(\d+)/i;

/** The span holding a Word list item's marker ("·", "1.", "a)"). */
const WORD_LIST_MARKER = /mso-list:\s*ignore/i;

/** A marker that numbers its item, as Lexical's own Word import reads one. */
const WORD_NUMBERED_MARKER = /^[A-Za-z0-9]+[.)]/;

/** A marker's number, where it is one ("4." or "4)"). */
const WORD_NUMBER = /^(\d+)[.)]/;

/** A Word list paragraph's place: its list, its depth, and its marker. */
interface WordListItem {
  readonly element: Element;
  readonly list: string;
  readonly depth: number;
  readonly numbered: boolean;
  /** The marker's number, where it is one: where a copied list starts. */
  readonly number: number | undefined;
  /** The span holding the marker, taken out as the item becomes a `<li>`. */
  readonly marker: Element | null;
}

/** The number a Word list marker shows, or `undefined` for none. */
function wordNumber(marker: string): number | undefined {
  const found = WORD_NUMBER.exec(marker);
  return found === null ? undefined : Number(found[1]);
}

/** `element` as a Word list item, or `null` when it is not one. */
function wordListItem(element: Element): WordListItem | null {
  const found = WORD_LIST_ITEM.exec(element.getAttribute("style") ?? "");
  if (found === null) return null;
  const marker =
    Array.from(element.querySelectorAll("span")).find(span =>
      WORD_LIST_MARKER.test(span.getAttribute("style") ?? "")
    ) ?? null;
  const markerText = (marker?.textContent ?? "").replace(/\s+/g, "");
  return {
    element,
    list: found[1] ?? "",
    depth: Math.max(1, Number(found[2])),
    numbered: WORD_NUMBERED_MARKER.test(markerText),
    number: wordNumber(markerText),
    marker,
  };
}

/**
 * Word's clipboard HTML with each run of list paragraphs written as the list
 * it stands for (`<ul>` or `<ol>`, nested by depth), so Lexical's own HTML
 * import reads lists; `null` when it holds no list, which leaves the paste
 * as it came. A run ends where the next element is not a list paragraph of
 * the same list.
 */
function wordListsAsLists(html: string): string | null {
  if (!WORD_LIST_ITEM.test(html)) return null;
  const parsed = new DOMParser().parseFromString(html, "text/html");
  let changed = false;
  // A static list, read in order: a paragraph already moved into a list is
  // no longer in the page and is passed over.
  const paragraphs: Element[] = [];
  parsed.body.querySelectorAll("p").forEach(p => paragraphs.push(p));
  for (const first of paragraphs) {
    const run = first.isConnected ? wordListRun(first) : [];
    if (run.length === 0) continue;
    first.replaceWith(wordList(parsed, run));
    for (const item of run) item.element.remove();
    changed = true;
  }
  return changed ? parsed.documentElement.outerHTML : null;
}

/**
 * The run of Word list paragraphs starting at `first`: it and each following
 * paragraph of the same list. Empty when `first` is not a list paragraph.
 */
function wordListRun(first: Element): WordListItem[] {
  const head = wordListItem(first);
  if (head === null) return [];
  const run = [head];
  for (
    let next = first.nextElementSibling;
    next?.tagName === "P";
    next = next.nextElementSibling
  ) {
    const item = wordListItem(next);
    if (item?.list !== head.list) break;
    run.push(item);
  }
  return run;
}

/** One run of Word list paragraphs as a list, nested by each item's depth. */
function wordList(document: Document, run: readonly WordListItem[]): Element {
  const open: { depth: number; list: Element; item: Element | null }[] = [];
  let root: Element | null = null;
  // Depths read from the shallowest item copied, so sub-points copied alone
  // are siblings at the top; and at most one level deeper than the item
  // before, so a copy that starts deeper than what follows, or skips a level,
  // loses none of its items.
  const shallowest = Math.min(...run.map(entry => entry.depth));
  for (const entry of run) {
    const depth = Math.min(
      entry.depth - shallowest + 1,
      (open.at(-1)?.depth ?? 0) + 1
    );
    while ((open.at(-1)?.depth ?? 0) > depth) open.pop();
    let level = open.at(-1);
    if (level === undefined || level.depth < depth) {
      const list = wordListElement(document, entry);
      (level?.item ?? level?.list)?.append(list);
      root ??= list;
      level = { depth, list, item: null };
      open.push(level);
    }
    const item = wordListEntry(document, entry);
    level.list.append(item);
    level.item = item;
  }
  return root ?? document.createElement("ul");
}

/**
 * The list a Word list item opens: numbered from the number its marker
 * shows, so steps 4 and 5 copied alone stay 4 and 5.
 */
function wordListElement(document: Document, entry: WordListItem): Element {
  const list = document.createElement(entry.numbered ? "ol" : "ul");
  if (entry.number !== undefined && entry.number > 1)
    list.setAttribute("start", String(entry.number));
  return list;
}

/** A Word list paragraph's words as a list item, its marker left out. */
function wordListEntry(document: Document, entry: WordListItem): Element {
  const item = document.createElement("li");
  entry.marker?.remove();
  // One node at a time rather than spread into one call: a paragraph may
  // hold more nodes than a call takes arguments.
  while (entry.element.firstChild !== null)
    item.append(entry.element.firstChild);
  return item;
}

async function build(): Promise<InlineRichTextEditor> {
  const [
    lexical,
    richText,
    list,
    { registerTablePlugin, registerTableSelectionObserver },
    { registerCodeHighlighting },
    history,
    links,
    blocks,
    kit,
  ] = await Promise.all([
    import("lexical"),
    import("@lexical/rich-text"),
    import("@lexical/list"),
    import("@lexical/table"),
    import("@lexical/code-prism"),
    import("@lexical/history"),
    import("@lexical/link"),
    import("@lexical/selection"),
    import("@admin/components/features/entries/fields/special/rich-text-kit"),
  ]);
  const { registerRichText } = richText;
  const { registerList, registerCheckList } = list;
  const {
    createEditor,
    $isDecoratorNode,
    $isElementNode,
    $isRootNode,
    $isTextNode,
    $getRoot,
  } = lexical;

  // The field editor's nodes, with the theme a passage is drawn with while it
  // is edited in place (`RICH_TEXT_INLINE_THEME`): on the canvas, the page's
  // own styles draw it, as they draw the published page.
  const { nodes } = kit.richTextEditorKit();
  const theme = kit.RICH_TEXT_INLINE_THEME;
  // The word-style verbs, on this editor's own Lexical.
  const wordStyles = wordStyleTools(lexical);
  /**
   * Whether the editor reported a problem since this was last cleared.
   *
   * `onError` is how Lexical reports a node type it does not recognise, and it
   * does NOT throw — `parseEditorState` returns an EMPTY root instead. Logging
   * and continuing would install that empty state as the passage, so the first
   * keystroke commits it and the author's words are gone with nothing raised.
   *
   * Recorded here rather than inferred from the parsed result, because an empty
   * root is also what an empty passage legitimately parses to.
   */
  /**
   * Whether a parsed passage contains a node whose output this editor cannot
   * mount.
   *
   * Asked of Lexical's own predicate rather than a list of type names kept
   * here: the registry is shared with the CMS field and gains nodes without
   * this module hearing about it, and a list would answer "no decorators" for
   * the one that was added last.
   */
  const holdsDecorator = (state: EditorState): boolean =>
    state.read(() => {
      const stack: LexicalNode[] = [$getRoot()];
      while (stack.length > 0) {
        const node = stack.pop();
        if (node === undefined) continue;
        if ($isDecoratorNode(node)) return true;
        if ($isElementNode(node))
          for (const child of node.getChildren()) stack.push(child);
      }
      return false;
    });

  /**
   * Puts the caret at a character offset into the passage.
   *
   * Counted across the passage's text rather than addressed as a DOM position,
   * because attaching REBUILDS the element's subtree — a range captured before
   * the handover points at nodes that are no longer in the document by the time
   * there is an editor to give it to. A character offset survives that, and it
   * is what the author's gesture meant anyway.
   *
   * An offset past the end simply leaves the caret wherever the walk ran out,
   * which is the end — the same place it would have gone with no offset at all.
   */
  const placeCaret = (at: number | InlineCaretPlace): void => {
    if (typeof at !== "number") {
      placeCaretInBlock(at);
      return;
    }
    editor.update(() => {
      let remaining = at;
      for (const node of $textInOrder()) {
        const size = node.getTextContentSize();
        if (remaining <= size) {
          node.select(remaining, remaining);
          return;
        }
        remaining -= size;
      }
    });
  };

  /**
   * Puts the caret in a top-level block, `offset` characters into its words:
   * at its start when it holds none (an empty paragraph), and at the
   * passage's end when there is no such block.
   */
  const placeCaretInBlock = (at: InlineCaretPlace): void => {
    editor.update(() => {
      const block = $getRoot().getChildAtIndex(at.block);
      if (!$isElementNode(block)) return;
      let remaining = at.offset;
      for (const node of $textInOrder(block)) {
        const size = node.getTextContentSize();
        if (remaining <= size) {
          node.select(remaining, remaining);
          return;
        }
        remaining -= size;
      }
      if (remaining === 0 || block.getTextContentSize() === 0)
        block.selectStart();
      else block.selectEnd();
    });
  };

  /**
   * The passage's text nodes in reading order, inside a read or an update:
   * what a character offset into the passage is counted across, both ways.
   */
  const $textInOrder = (
    within: LexicalNode = $getRoot()
  ): ReturnType<typeof lexical.$createTextNode>[] => {
    const found: ReturnType<typeof lexical.$createTextNode>[] = [];
    const stack: LexicalNode[] = [within];
    while (stack.length > 0) {
      const node = stack.pop();
      if (node === undefined) continue;
      if ($isTextNode(node)) {
        found.push(node);
        continue;
      }
      if (!$isElementNode(node)) continue;
      const kids = node.getChildren();
      for (let i = kids.length - 1; i >= 0; i--) {
        const kid = kids[i];
        if (kid !== undefined) stack.push(kid);
      }
    }
    return found;
  };

  let reportedError = false;

  const editor = createEditor({
    namespace: "nextly-canvas-inline",
    nodes: [...nodes],
    theme,
    // Recorded and logged rather than thrown, matching the field editor. An
    // exception raised inside an update would otherwise take down the canvas
    // around the author rather than the one passage that produced it.
    onError: (error: Error) => {
      reportedError = true;
      console.error("[inline-rich-text] Lexical error:", error);
    },
  });

  /**
   * The attachment that currently owns the editor.
   *
   * There is one editor, so there is one owner. Sessions compare against this
   * rather than holding a flag of their own: a stale session must be able to
   * tell that it was superseded, and only the shared value knows.
   */
  let owner: object | null = null;

  /** Undoes whatever the live attachment did, in the reverse order it did it. */
  let release: (() => void) | null = null;

  /**
   * Whether the live attachment has asked not to be moved.
   *
   * Kept HERE rather than in the session, because what it guards is the shared
   * editor: the request to supersede arrives through `attach`, from a consumer
   * that knows nothing about whoever holds it now.
   */
  let held = false;

  /** How the live passage's styles are stored and drawn, where its host says. */
  let forms: InlineStyleForms | undefined;

  const detachCurrent = (): void => {
    release?.();
    release = null;
    owner = null;
    held = false;
    forms = undefined;
  };

  /**
   * A state in the shape the passage is stored in.
   *
   * Through JSON, because that is the stored shape. Lexical exports a node
   * stored without some of its fields (no `direction`, no `indent`, a text
   * node with only its format) with those fields `undefined`, which JSON drops
   * — and a document op refuses a value JSON would not carry unchanged, so the
   * edit was lost on leaving.
   */
  const storedValue = (state: EditorState): unknown => {
    const value = JSON.parse(JSON.stringify(state.toJSON())) as unknown;
    if (forms !== undefined) rewriteStyles(value, forms.store);
    return value;
  };

  /** One property's value in the form the editor holds, or the stored one. */
  const styleValueAs = (
    rewrite: ((style: string) => string) | undefined,
    property: InlineStyleProperty,
    value: string
  ): string =>
    rewrite === undefined
      ? value
      : (lexical.getStyleObjectFromCSS(rewrite(`${property}: ${value}`))[
          property
        ] ?? value);

  /**
   * Inside a read: what the selection holds of one style property, as stored.
   * A caret says what the next typed words take, as Bold's button does.
   */
  const $styleOf = (
    selection: RangeSelection,
    property: InlineStyleProperty
  ): InlineStyleValue => {
    const drawn = selection.isCollapsed()
      ? (lexical.getStyleObjectFromCSS(selection.style)[property] ?? UNSET)
      : blocks.$getSelectionStyleValueForProperty(selection, property, UNSET);
    if (drawn === UNSET) return null;
    // Lexical's own answer for runs that differ.
    if (drawn === "") return "mixed";
    // Its value alone: a stored priority ranks it among declarations and is
    // no part of the colour a toolbar compares and shows.
    return styleValueAs(forms?.store, property, drawn).replace(
      /\s*!\s*important$/i,
      ""
    );
  };

  /**
   * Where the caret is, as a character offset into the passage's text: the
   * counterpart of {@link placeCaret}, so a passage rewritten by its
   * restriction keeps the caret where the author left it.
   */
  const caretOffset = (): number | undefined =>
    editor.getEditorState().read(() => {
      const selection = lexical.$getSelection();
      if (!lexical.$isRangeSelection(selection)) return undefined;
      const focus = selection.focus;
      let offset = 0;
      for (const node of $textInOrder()) {
        if (node.getKey() === focus.key) return offset + focus.offset;
        offset += node.getTextContentSize();
      }
      return offset;
    });

  /** What the selection holds, read in the editor's current state. */
  const selectionState = (): InlineSelectionState =>
    editor.getEditorState().read(() => {
      const selection = lexical.$getSelection();
      if (!lexical.$isRangeSelection(selection)) {
        return {
          collapsed: true,
          bold: false,
          italic: false,
          wordStyles: [null],
          link: null,
          styles: { color: null, "background-color": null },
          block: "paragraph",
        };
      }
      const anchor = selection.anchor.getNode();
      let found: LexicalNode | null = anchor;
      while (found !== null && !links.$isLinkNode(found))
        found = found.getParent();
      return {
        collapsed: selection.isCollapsed(),
        bold: selection.hasFormat("bold"),
        italic: selection.hasFormat("italic"),
        wordStyles: wordStyles.$current(),
        link: links.$isLinkNode(found)
          ? { url: found.getURL(), newTab: found.getTarget() === "_blank" }
          : null,
        styles: {
          color: $styleOf(selection, "color"),
          "background-color": $styleOf(selection, "background-color"),
        },
        block: $blockKindAt(anchor),
      };
    });

  /**
   * Inside a read or an update: which of a toolbar's blocks `node` sits in,
   * read from the passage's top-level block, so an item of a list nested in
   * another says the outer list's kind.
   */
  const $blockKindAt = (node: LexicalNode): InlineBlockKind | "other" => {
    const top = $isRootNode(node) ? null : node.getTopLevelElement();
    if (top === null || lexical.$isParagraphNode(top)) return "paragraph";
    if (richText.$isQuoteNode(top)) return "quote";
    if (richText.$isHeadingNode(top)) {
      const tag = top.getTag();
      return tag === "h2" || tag === "h3" ? tag : "other";
    }
    if (list.$isListNode(top)) {
      const type = top.getListType();
      return type === "bullet" || type === "number" ? type : "other";
    }
    return "other";
  };

  /**
   * Inside an update: give each block the selection touches an indent of 0
   * where it was stored without one. A stored passage may leave `indent` out
   * (the Rich text block's own empty passage does), Lexical then holds it
   * unset, and making a list of such a block throws, as a list item's indent
   * must be a number.
   */
  const $settleIndents = (): void => {
    const selection = lexical.$getSelection();
    if (selection === null) return;
    for (const node of selection.getNodes()) {
      const top = $isRootNode(node) ? null : node.getTopLevelElement();
      if ($isElementNode(top) && !Number.isInteger(top.getIndent()))
        top.setIndent(0);
    }
  };

  /**
   * Inside an update: make the blocks the selection touches `kind`, or a
   * paragraph where the caret's block already is one. A list is left first,
   * so turning a list into a heading or the other list takes its items'
   * words with it rather than nesting a heading in an item.
   */
  const $setBlockKind = (kind: InlineBlockKind): void => {
    const selection = lexical.$getSelection();
    if (!lexical.$isRangeSelection(selection)) return;
    const now = $blockKindAt(selection.anchor.getNode());
    const to = now === kind ? "paragraph" : kind;
    if (now === "bullet" || now === "number") list.$removeList();
    if (to === "bullet" || to === "number") {
      $settleIndents();
      list.$insertList(to);
      return;
    }
    blocks.$setBlocksType(lexical.$getSelection(), () =>
      to === "paragraph"
        ? lexical.$createParagraphNode()
        : to === "quote"
          ? richText.$createQuoteNode()
          : richText.$createHeadingNode(to)
    );
  };

  /**
   * Inside an update: take every word format off the selected words, as
   * {@link InlineRichTextSession.clearFormatting} describes. `extract` splits
   * the runs at the selection's edges first, so only the selected characters
   * change. The selection's own format and style go too: it is what the next
   * typed words take, and what the toolbar reads to say B and I are on.
   */
  const $clearWordFormats = (): void => {
    const selection = lexical.$getSelection();
    if (!lexical.$isRangeSelection(selection)) return;
    if (!selection.isCollapsed()) {
      for (const node of selection.extract()) {
        if (!$isTextNode(node)) continue;
        if (node.getFormat() !== 0) node.setFormat(0);
        if (node.getStyle() !== "") node.setStyle("");
      }
    }
    const after = lexical.$getSelection();
    if (lexical.$isRangeSelection(after)) {
      after.setFormat(0);
      after.setStyle("");
    }
  };

  /**
   * Inside an update: a pasted text node as words alone, keeping only bold
   * and italic, and of its style (font, size, colour) only what the host says
   * a paste keeps. Every other mark goes. A code token or a tab is its words
   * too.
   */
  const $keptWords = (node: ReturnType<typeof lexical.$createTextNode>) => {
    if (lexical.$isTabNode(node)) return [lexical.$createTabNode()];
    const text = node.getTextContent();
    if (text === "") return [];
    const kept = lexical.$createTextNode(text);
    if (node.hasFormat("bold")) kept.toggleFormat("bold");
    if (node.hasFormat("italic")) kept.toggleFormat("italic");
    // Judged in its stored form, then drawn again, so what came from a copy of
    // another passage is drawn as this one draws it.
    const style = forms?.keepPasted?.(forms.store(node.getStyle())) ?? "";
    if (forms !== undefined && style !== "") kept.setStyle(forms.draw(style));
    return [kept];
  };

  /**
   * Inside an update: pasted inline nodes as the passage keeps them, words,
   * line breaks and links, with any other inline container's words taken
   * out of it and an inline decorator (an image) dropped.
   */
  const $keptInlines = (nodes: readonly LexicalNode[]): LexicalNode[] => {
    const kept: LexicalNode[] = [];
    for (const node of nodes) {
      if (lexical.$isLineBreakNode(node)) {
        kept.push(lexical.$createLineBreakNode());
      } else if ($isTextNode(node)) {
        kept.push(...$keptWords(node));
      } else if (links.$isLinkNode(node)) {
        const words = $keptInlines(node.getChildren());
        if (words.length > 0) {
          kept.push(
            links
              .$createLinkNode(node.getURL(), {
                target: node.getTarget(),
                rel: node.getRel(),
                title: node.getTitle(),
              })
              .append(...words)
          );
        }
      } else if ($isElementNode(node)) {
        kept.push(...$keptInlines(node.getChildren()));
      }
    }
    return kept;
  };

  /**
   * Inside an update: a pasted block of words made fresh, so it keeps its
   * words and none of the alignment, indent, spacing or direction the source
   * gave it. A block whose words were all dropped (an image's paragraph) is
   * left out.
   */
  const $keptBlock = (
    fresh: ElementNode,
    source: ElementNode
  ): LexicalNode[] => {
    const words = $keptInlines(source.getChildren());
    if (words.length === 0 && source.getChildren().length > 0) return [];
    return [fresh.append(...words)];
  };

  /**
   * Inside an update: a pasted list as a bulleted or numbered one (a
   * checklist becomes bullets), each item its words and any list nested in
   * it, and a numbered list's start kept.
   */
  const $keptList = (
    node: ReturnType<typeof list.$createListNode>
  ): ReturnType<typeof list.$createListNode> => {
    const numbered = node.getListType() === "number";
    const fresh = list.$createListNode(
      numbered ? "number" : "bullet",
      numbered ? node.getStart() : 1
    );
    for (const entry of node.getChildren()) {
      const item = list.$createListItemNode();
      const parts = $isElementNode(entry) ? entry.getChildren() : [entry];
      for (const part of parts) {
        if (list.$isListNode(part)) item.append($keptList(part));
        else if ($isElementNode(part) && !part.isInline())
          item.append(...$keptInlines(part.getChildren()));
        else item.append(...$keptInlines([part]));
      }
      fresh.append(item);
    }
    return fresh;
  };

  /**
   * Inside an update: pasted block nodes as the passage keeps them. A
   * paragraph, a heading, a quote and a list are kept (made fresh); any other
   * container (a table, a code block, a collapsible section) gives its own
   * blocks, a run of words in it becoming a paragraph; a block decorator (an
   * image, a video, a rule) is dropped.
   */
  const $keptBlocks = (nodes: readonly LexicalNode[]): LexicalNode[] => {
    const kept: LexicalNode[] = [];
    let run: LexicalNode[] = [];
    const flush = (): void => {
      const words = $keptInlines(run);
      if (words.length > 0)
        kept.push(lexical.$createParagraphNode().append(...words));
      run = [];
    };
    for (const node of nodes) {
      if (!$isElementNode(node) || node.isInline()) {
        run.push(node);
        continue;
      }
      flush();
      if (lexical.$isParagraphNode(node)) {
        kept.push(...$keptBlock(lexical.$createParagraphNode(), node));
      } else if (richText.$isHeadingNode(node)) {
        kept.push(
          ...$keptBlock(richText.$createHeadingNode(node.getTag()), node)
        );
      } else if (richText.$isQuoteNode(node)) {
        kept.push(...$keptBlock(richText.$createQuoteNode(), node));
      } else if (list.$isListNode(node)) {
        kept.push($keptList(node));
      } else {
        kept.push(...$keptBlocks(node.getChildren()));
      }
    }
    flush();
    return kept;
  };

  /**
   * Inside an update: what a paste keeps of the nodes Lexical's clipboard
   * import made (see the module), in their order. A block stays a block and
   * a run of words stays inline, so words copied from inside a line join the
   * line the caret is in.
   */
  const $keptFromPaste = (nodes: readonly LexicalNode[]): LexicalNode[] => {
    const kept: LexicalNode[] = [];
    let run: LexicalNode[] = [];
    for (const node of nodes) {
      if (!$isElementNode(node) || node.isInline()) {
        run.push(node);
        continue;
      }
      kept.push(...$keptInlines(run), ...$keptBlocks([node]));
      run = [];
    }
    kept.push(...$keptInlines(run));
    return kept;
  };

  /** Whether a pasted node is a block other than a paragraph. */
  const $startsALine = (node: LexicalNode | undefined): boolean =>
    $isElementNode(node) && !node.isInline() && !lexical.$isParagraphNode(node);

  /**
   * Inside an update: an empty line at the caret for pasted blocks to start
   * on, where the caret is among words: before the block when the caret is
   * at its start, else the words split at the caret with an empty line
   * between their halves (or after them, at their end). The selection is
   * left on that line. Answers whether it made one; a selection that is not
   * a caret, or a caret in an empty line, is left as it is.
   */
  const $emptyLineAtCaret = (
    selection: ReturnType<typeof lexical.$getSelection>
  ): boolean => {
    if (!lexical.$isRangeSelection(selection) || !selection.isCollapsed())
      return false;
    const anchor = selection.anchor.getNode();
    const block = $isRootNode(anchor) ? null : anchor.getTopLevelElement();
    if (block === null || block.getTextContentSize() === 0) return false;
    // Not in a list: its items are lines of the one list, which the editor's
    // own insertion keeps in place; a line of the page's own would split it.
    if (list.$isListNode(block)) return false;
    const first = block.getFirstDescendant();
    const atStart =
      selection.anchor.offset === 0 &&
      (anchor.is(block) || first === null || anchor.is(first));
    if (!atStart) selection.insertParagraph();
    const now = lexical.$getSelection();
    const line = lexical.$isRangeSelection(now)
      ? now.anchor.getNode().getTopLevelElement()
      : null;
    if (line !== null && line.getTextContentSize() > 0) {
      const empty = lexical.$createParagraphNode();
      line.insertBefore(empty);
      empty.select();
    }
    return true;
  };

  /**
   * Registers what a paste keeps, returning what takes it off again: Word's
   * list paragraphs read as lists before Lexical's own import runs, and the
   * nodes that import made reduced to what a passage keeps as they are
   * inserted (see the module).
   *
   * Word's lists are handed on as a paste of their own, of the same
   * clipboard with its HTML rewritten, so the import and the insertion stay
   * Lexical's; that paste holds no Word list and goes straight through.
   */
  const registerPaste = (): (() => void) => {
    const words = editor.registerCommand(
      lexical.SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
      payload => {
        const kept = $keptFromPaste(payload.nodes);
        // A paste starting with a heading, a list or a quote starts it on a
        // line of its own, rather than merging its words into the line the
        // caret is in and losing what it is.
        if ($startsALine(kept[0]) && $emptyLineAtCaret(payload.selection)) {
          const now = lexical.$getSelection();
          if (lexical.$isRangeSelection(now)) {
            now.insertNodes(kept);
            return true;
          }
        }
        // Replaced where they stand, so Lexical's own insertion, and the
        // caret it places after it, carry on with what is kept.
        payload.nodes.splice(0, payload.nodes.length, ...kept);
        return false;
      },
      lexical.COMMAND_PRIORITY_CRITICAL
    );
    const wordLists = editor.registerCommand(
      lexical.PASTE_COMMAND,
      event => {
        const clipboard = "clipboardData" in event ? event.clipboardData : null;
        if (clipboard === null) return false;
        const html = clipboard.getData("text/html");
        const rewritten = html === "" ? null : wordListsAsLists(html);
        if (rewritten === null) return false;
        // This paste is answered here: the browser inserts nothing of its own.
        event.preventDefault();
        // A paste event of its own, never dispatched, so it comes from no
        // element; its clipboard is the original's but for the HTML.
        const forwarded = new ClipboardEvent("paste", { cancelable: true });
        Object.defineProperty(forwarded, "clipboardData", {
          value: {
            types: clipboard.types,
            files: clipboard.files,
            items: clipboard.items,
            getData: (type: string) =>
              type === "text/html" ? rewritten : clipboard.getData(type),
          },
        });
        editor.dispatchCommand(lexical.PASTE_COMMAND, forwarded);
        return true;
      },
      lexical.COMMAND_PRIORITY_HIGH
    );
    return () => {
      words();
      wordLists();
    };
  };

  /**
   * Replace the passage with `value`, restricted, keeping the caret where it
   * was. As an update of its own, queued after whatever produced the change,
   * rather than by swapping the editor's state from inside the listener that
   * saw it: a swap there is overtaken by updates a paste is still applying,
   * and the heading or list it brought stays on screen.
   */
  const replaceWith = (value: unknown): void => {
    const caret = caretOffset();
    // A copy, since the host's own answer is not this editor's to rewrite.
    const drawn = JSON.parse(
      drawnJson(JSON.stringify(value), forms)
    ) as unknown;
    const blocks = (drawn as { root?: { children?: unknown[] } }).root
      ?.children;
    editor.update(
      () => {
        const root = $getRoot();
        root.clear();
        for (const block of blocks ?? []) {
          root.append(
            lexical.$parseSerializedNode(
              block as Parameters<typeof lexical.$parseSerializedNode>[0]
            )
          );
        }
      },
      { tag: lexical.HISTORY_MERGE_TAG }
    );
    if (caret !== undefined) placeCaret(caret);
  };

  /**
   * Registers what makes the editor hold ONE paragraph, and returns what
   * takes it off again.
   *
   * Enter and Shift+Enter both insert a line break: a new paragraph is the
   * one thing the passage cannot hold. Marks other than bold and italic are
   * refused at the command, so their shortcuts do nothing. And every change
   * is put through the caller's restriction: whatever a paste or a drop
   * brought in that the passage cannot hold is replaced by its words at
   * once, with the caret kept where it was, and the caller is told.
   */
  const restrictToParagraph = (mode: InlineParagraphMode): (() => void) => {
    const high = lexical.COMMAND_PRIORITY_CRITICAL;
    const lineBreak = (): boolean => {
      editor.update(() => {
        const selection = lexical.$getSelection();
        if (lexical.$isRangeSelection(selection)) selection.insertLineBreak();
      });
      return true;
    };
    const stops = [
      editor.registerCommand(
        lexical.KEY_ENTER_COMMAND,
        event => {
          event?.preventDefault();
          return lineBreak();
        },
        high
      ),
      editor.registerCommand(
        lexical.INSERT_PARAGRAPH_COMMAND,
        () => lineBreak(),
        high
      ),
      editor.registerCommand(
        lexical.FORMAT_TEXT_COMMAND,
        format => format !== "bold" && format !== "italic",
        high
      ),
      // Alignment and indentation belong to the block's own styles.
      editor.registerCommand(lexical.FORMAT_ELEMENT_COMMAND, () => true, high),
      editor.registerCommand(lexical.INDENT_CONTENT_COMMAND, () => true, high),
      editor.registerCommand(lexical.OUTDENT_CONTENT_COMMAND, () => true, high),
      editor.registerUpdateListener(
        ({ editorState, dirtyElements, dirtyLeaves }) => {
          if (dirtyElements.size === 0 && dirtyLeaves.size === 0) {
            mode.onSelection?.(selectionState());
            return;
          }
          const whole = storedValue(editorState);
          const restricted = mode.restrict(whole);
          if (restricted.dropped) {
            // A host that takes the whole passage is moving it to where it
            // fits, so it is neither restricted nor reported as a loss.
            if (mode.takeBlocks?.(whole) === true) return;
            replaceWith(restricted.value);
            mode.onDropped?.();
            // The restricted state's own update reports the change.
            return;
          }
          mode.onChange?.(restricted.value);
          mode.onSelection?.(selectionState());
        }
      ),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  };

  /**
   * The range the author last selected in the live passage, kept so a link
   * applied after the focus went to an address field applies to it.
   */
  let lastRange: ReturnType<typeof lexical.$createRangeSelection> | null = null;

  /**
   * Inside an update: the author's own selection when the passage still has
   * one, and the range they last made when a toolbar or an address field took
   * the focus and the passage's selection went with it.
   */
  const $restoreRange = (): void => {
    if (lexical.$isRangeSelection(lexical.$getSelection())) return;
    if (lastRange !== null) lexical.$setSelection(lastRange.clone());
  };

  return {
    attach(element, value, options) {
      /*
       * A held attachment is never superseded.
       *
       * Asked FIRST, before parsing and before anything is touched: the answer
       * cannot depend on the incoming passage, because what is being protected
       * is the outgoing one. A consumer holds when it has refused to write and
       * the author's words exist only inside this editor — so moving it, for
       * any reason, is the one thing that loses them.
       */
      if (held) return { status: "refused", reason: "held" };
      /*
       * Parsed BEFORE anything is touched, so a passage this editor cannot
       * represent leaves the element exactly as the page rendered it.
       *
       * Two things can go wrong and both end the same way — an editor holding
       * less than the document does, which the next keystroke writes back:
       *
       * - a node type this registry does not know. The engine accepts unknown
       *   nodes deliberately and the renderer draws their children, so a
       *   passage can legitimately contain one; this editor cannot.
       * - a decorator node — an image, a gallery, a video, a button. Their
       *   visible output comes from `decorate()` and is mounted by the React
       *   plugin this raw editor does not use, so they would vanish from the
       *   canvas for the duration of the edit and could not be selected.
       * - a passage that cannot be serialized at all, which is not the same as
       *   an absent one — see {@link loadable}.
       */
      const json = loadable(value);
      if (json === null) return { status: "refused", reason: "unsupported" };
      reportedError = false;
      const parsed = editor.parseEditorState(drawnJson(json, options?.styles));
      if (reportedError || holdsDecorator(parsed))
        return { status: "refused", reason: "unsupported" };

      /*
       * Released only once the new passage is known to be acceptable.
       *
       * Detaching first would destroy a live edit on behalf of a passage this
       * editor then refuses: the previous session goes stale, its `read()`
       * answers nothing, and whatever the author had already typed into it is
       * unrecoverable — spent on a request that was never going to succeed.
       *
       * Parsing does not touch the live editor, so asking first costs nothing.
       */
      detachCurrent();

      const token = {};
      owner = token;
      forms = options?.styles;
      const marks = markRoot(element);
      editor.setEditorState(parsed);
      editor.setRootElement(element);
      lastRange = null;
      const stopRichText = registerRichText(editor);
      // What a paste keeps, for either kind of passage: a one-paragraph
      // passage then restricts what is left, as it restricts typing.
      const stopPaste = registerPaste();
      /*
       * A one-paragraph passage takes only what it can hold: no lists, no
       * tables, no code, and the restriction run on every change.
       */
      const paragraph = options?.paragraph;
      const stopParagraph =
        paragraph === undefined ? null : restrictToParagraph(paragraph);
      // A whole passage's selection, told to a host's toolbar on every update:
      // a move of the caret is an update with nothing dirty, as a change is.
      const told = options?.onSelection;
      const stopSelection =
        paragraph !== undefined || told === undefined
          ? noop
          : // A block body: Lexical calls what a listener returns as its own
            // clean-up, so a host's return value must not reach it.
            editor.registerUpdateListener(() => {
              told(selectionState());
            });
      // What only a whole passage takes: a passage held to one paragraph has
      // no lists, tables or code to register for.
      const whenFull = (register: () => () => void): (() => void) =>
        paragraph === undefined ? register() : noop;
      const stopRange = editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => {
          const selection = lexical.$getSelection();
          if (lexical.$isRangeSelection(selection) && !selection.isCollapsed())
            lastRange = selection.clone();
        });
      });
      /*
       * Lists behave like lists, which the generic handler alone does not give.
       * Without it Enter on an empty list item asks `ListItemNode` to insert
       * another one, so an author cannot leave a list by the gesture every
       * editor uses — and list nodes ARE accepted here, so a stored list is
       * reachable. The field editor mounts `ListPlugin` for the same reason;
       * this is that plugin's imperative half.
       */
      const stopList = whenFull(() => registerList(editor));
      /*
       * And checklists respond to being clicked. Toggling one lives in its own
       * behaviour, which the field editor mounts as `CheckListPlugin` — without
       * it a checkbox in a stored passage renders and does nothing, so an
       * author can see the item and cannot tick it.
       *
       * Registered rather than refused, unlike the decorator nodes: a checklist
       * IS drawable and editable by this editor, it simply needed its handler.
       */
      const stopCheckList = whenFull(() => registerCheckList(editor));
      /*
       * A table needs its own two registrations, and the SELECTION OBSERVER is
       * the one that matters here. It is what intercepts Tab and moves the
       * caret to the next cell — without it Tab moves browser FOCUS out of the
       * root, which blurs, and a blur commits. So an author tabbing between
       * cells would find the passage closed and written instead of the caret
       * one cell along.
       */
      const stopTable = whenFull(() => registerTablePlugin(editor));
      const stopTableSelection = whenFull(() =>
        registerTableSelectionObserver(editor)
      );
      /*
       * And a code block retokenizes as it is edited. Its highlight classes are
       * stored ON the nodes, so without this the old classification stays
       * attached to changed text and `read()` persists it — a keyword edited
       * into an identifier is saved still marked as a keyword, and the
       * published page styles it that way.
       */
      const stopCodeHighlighting = whenFull(() =>
        registerCodeHighlighting(editor)
      );
      const drawStyles = options?.wordStyles;
      const stopWordStyles =
        drawStyles === undefined
          ? noop
          : wordStyles.register(editor, drawStyles);
      const stopHistory = history.registerHistory(
        editor,
        history.createEmptyHistoryState(),
        300
      );
      release = () => {
        stopParagraph?.();
        stopSelection();
        stopRange();
        lastRange = null;
        stopRichText();
        stopPaste();
        stopList();
        stopCheckList();
        stopTableSelection();
        stopTable();
        stopCodeHighlighting();
        stopWordStyles();
        stopHistory();
        editor.setRootElement(null);
        unmarkRoot(element, marks);
      };

      const owns = (): boolean => owner === token;
      const session: InlineRichTextSession = {
        focus(at) {
          if (!owns()) return;
          // Placed BEFORE focusing: `focus()` keeps a selection that already
          // exists and invents one at the end only when there is none.
          if (at !== undefined) placeCaret(at);
          editor.focus();
        },
        read() {
          // Nothing rather than another passage's state. A superseded session
          // reading the live editor is how one block's words reach another.
          return owns() ? storedValue(editor.getEditorState()) : undefined;
        },
        detach() {
          if (owns()) detachCurrent();
        },
        hold() {
          // Only the live owner may hold. A superseded session asking for this
          // would freeze the editor on behalf of an edit that is already gone.
          if (owns()) held = true;
        },
        format(mark) {
          if (!owns()) return;
          editor.update(() => {
            $restoreRange();
            const selection = lexical.$getSelection();
            if (lexical.$isRangeSelection(selection))
              selection.formatText(mark);
          }, DISCRETE);
        },
        clearFormatting() {
          if (!owns()) return;
          editor.update(() => {
            $restoreRange();
            $clearWordFormats();
          }, DISCRETE);
        },
        wordStyle(id) {
          if (!owns()) return;
          editor.update(() => {
            $restoreRange();
            wordStyles.$apply(id);
          }, DISCRETE);
        },
        setStyle(property, value) {
          if (!owns()) return;
          const drawn =
            value === null ? null : styleValueAs(forms?.draw, property, value);
          editor.update(() => {
            $restoreRange();
            const selection = lexical.$getSelection();
            if (lexical.$isRangeSelection(selection))
              blocks.$patchStyleText(selection, { [property]: drawn });
          }, DISCRETE);
        },
        link(url, linkOptions) {
          if (!owns()) return;
          editor.update(() => {
            $restoreRange();
            links.$toggleLink(
              url === null
                ? null
                : {
                    url,
                    ...(linkOptions?.newTab === true
                      ? { target: "_blank", rel: "noopener noreferrer" }
                      : { target: null, rel: null }),
                  }
            );
          }, DISCRETE);
        },
        selection() {
          return owns() ? selectionState() : undefined;
        },
        block(kind) {
          if (!owns() || paragraph !== undefined) return;
          editor.update(() => {
            $restoreRange();
            $setBlockKind(kind);
          }, DISCRETE);
        },
      };
      return { status: "attached", session };
    },
  };
}
