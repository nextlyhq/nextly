/**
 * Word styles in the shared inline editor: a named look a site gives a few
 * words ("Accent", "Small print"), set on the selected words and drawn on
 * them while they are edited.
 *
 * ## Kept in the text node's own state
 *
 * A word style is stored on the words by an id, in Lexical's per-node state
 * (`"$": { "wordStyle": "accent" }`), the format's place for data a node
 * carries beside its text, format and style. Lexical keeps it through
 * splitting and typing, and never joins two runs whose state differs, so
 * marked words stay marked and the words beside them stay plain.
 *
 * What a style looks like is the site's, not the editor's: this module never
 * learns a size or a colour. The host hands in how a style's id is drawn
 * ({@link InlineWordStyles.classOf}), and the editor puts that class on the
 * words while they are edited, so the canvas's own sheet draws them as the
 * page does. A general capability of the one editor: any host that names its
 * own styles can offer them.
 *
 * ## Drawn in an element of their own
 *
 * The page draws marked words as the class's element around their format
 * elements (`<span class="nx-w-accent"><strong>…`), so bold words draw
 * bolder than the style's weight, or than any override of it. The editor
 * draws them the same: a marked text node's element sits inside a `<span>`
 * of its own, the one the class goes on ({@link WordStyleTools.dom}).
 *
 * @module lib/rich-text/inline-word-style
 */

import type * as Lexical from "lexical";
import type {
  EditorDOMRenderConfig,
  LexicalEditor,
  LexicalNode,
} from "lexical";

type LexicalModule = typeof Lexical;

/**
 * The key a text node's word style is kept under in its per-node state. The
 * stored format's own name for it (`WORD_STYLE_STATE_KEY` in the blocks
 * engine, which this package does not depend on); a test here holds the two
 * to one spelling.
 */
export const INLINE_WORD_STYLE_KEY = "wordStyle";

/** How a host draws its word styles while words are edited. */
export interface InlineWordStyles {
  /**
   * The class the words wearing `id` are drawn with, or `undefined` for an
   * id the host does not draw.
   */
  readonly classOf: (id: string) => string | undefined;
}

/**
 * The word styles the selected words wear, each once, in reading order:
 * an id, or `null` for words wearing none. One entry where they all wear the
 * same; a caret's is the style of the words it sits in.
 */
export type InlineWordStyleState = readonly (string | null)[];

/** The word-style verbs, bound to one Lexical module. */
export interface WordStyleTools {
  /**
   * Inside an update: give the selected words the style `id`, or take their
   * style off with `null`. The runs at the selection's edges are split
   * first, so only the selected characters change. Nothing for a caret.
   */
  readonly $apply: (id: string | null) => void;
  /** Inside a read: the selected words' styles, as {@link InlineWordStyleState}. */
  readonly $current: () => InlineWordStyleState;
  /**
   * Inside an update: give `to` the word style `from` wears, for a pasted
   * run made fresh. Only a copy made in this editor carries a style: its
   * clipboard holds the words' own state, which Lexical reads back only for
   * a copy of this editor's own namespace. Content from anywhere else comes
   * through its HTML, which names no style, so its words stay plain.
   */
  readonly $carry: (from: LexicalNode, to: LexicalNode) => void;
  /**
   * How the editor draws its text nodes, for `createEditor`'s `dom`: a
   * marked node's element inside a `<span>` that is its keyed element, the
   * one {@link register} puts the class on, so its format elements sit
   * inside the class's element as on the page. A node gaining or losing its
   * mark is drawn again; everything else of it is Lexical's own drawing, of
   * the element inside.
   */
  readonly dom: Pick<
    EditorDOMRenderConfig,
    "$createDOM" | "$updateDOM" | "$getDOMSlot"
  >;
  /**
   * Draw each text node's style as the host's class on its element while
   * the passage is attached; answers how to stop.
   */
  readonly register: (
    editor: LexicalEditor,
    styles: InlineWordStyles
  ) => () => void;
}

/** The word-style verbs for the editor built from `lexical`. */
export function wordStyleTools(lexical: LexicalModule): WordStyleTools {
  // One state config for the editor's life: Lexical reads a node's state by
  // its key, and keeps a value equal to the default (none) out of the JSON.
  const state = lexical.createState(INLINE_WORD_STYLE_KEY, {
    parse: (value: unknown): string | undefined =>
      typeof value === "string" && value !== "" ? value : undefined,
  });

  const $styleOf = (node: LexicalNode): string | null =>
    lexical.$getState(node, state) ?? null;

  const $apply = (id: string | null): void => {
    const selection = lexical.$getSelection();
    if (!lexical.$isRangeSelection(selection) || selection.isCollapsed()) {
      return;
    }
    for (const node of selection.extract()) {
      if (!lexical.$isTextNode(node)) continue;
      lexical.$setState(node, state, id ?? undefined);
    }
  };

  const $carry = (from: LexicalNode, to: LexicalNode): void => {
    const id = $styleOf(from);
    if (id !== null) lexical.$setState(to, state, id);
  };

  // The `<span>`s this editor drew around marked words, told from any element
  // Lexical draws itself.
  const wrappers = new WeakSet<Node>();
  const base = lexical.DEFAULT_EDITOR_DOM_CONFIG;
  const $marked = (node: LexicalNode): boolean =>
    lexical.$isTextNode(node) && $styleOf(node) !== null;
  const innerOf = (dom: HTMLElement): HTMLElement =>
    wrappers.has(dom) && lexical.isHTMLElement(dom.firstElementChild)
      ? dom.firstElementChild
      : dom;

  const dom: WordStyleTools["dom"] = {
    $createDOM: (node, editor) => {
      const drawn = base.$createDOM(node, editor);
      if (!$marked(node)) return drawn;
      const wrapper = drawn.ownerDocument.createElement("span");
      wrapper.append(drawn);
      wrappers.add(wrapper);
      return wrapper;
    },
    $updateDOM: (next, prev, element, editor) => {
      if (!lexical.$isTextNode(next))
        return base.$updateDOM(next, prev, element, editor);
      if (wrappers.has(element) !== $marked(next)) return true;
      return base.$updateDOM(next, prev, innerOf(element), editor);
    },
    $getDOMSlot: (node, element, editor) =>
      base.$getDOMSlot(
        node,
        lexical.$isTextNode(node) ? innerOf(element) : element,
        editor
      ),
  };

  const $current = (): InlineWordStyleState => {
    const selection = lexical.$getSelection();
    if (!lexical.$isRangeSelection(selection)) return [null];
    if (selection.isCollapsed()) return [$styleOf(selection.anchor.getNode())];
    // A run the selection only touches, ending at its very end or starting
    // at its very start, holds none of the selected characters, so its style
    // is not one the selected words wear.
    const [start, end] = selection.isBackward()
      ? [selection.focus, selection.anchor]
      : [selection.anchor, selection.focus];
    const touchedOnly = (node: Lexical.TextNode): boolean =>
      (start.type === "text" &&
        start.key === node.getKey() &&
        start.offset === node.getTextContentSize()) ||
      (end.type === "text" && end.key === node.getKey() && end.offset === 0);
    const found = new Set<string | null>();
    for (const node of selection.getNodes()) {
      if (lexical.$isTextNode(node) && !touchedOnly(node))
        found.add($styleOf(node));
    }
    return found.size === 0 ? [null] : [...found];
  };

  const register = (
    editor: LexicalEditor,
    styles: InlineWordStyles
  ): (() => void) => {
    // The class this module put on each element, so a changed style takes
    // its own class off and never one the theme or the format put there.
    const drawn = new WeakMap<HTMLElement, string>();
    const draw = (key: string): void => {
      const element = editor.getElementByKey(key);
      const node = lexical.$getNodeByKey(key);
      if (element === null || node === null) return;
      const id = $styleOf(node);
      const next = id === null ? undefined : styles.classOf(id);
      const was = drawn.get(element);
      if (was === next) return;
      if (was !== undefined) element.classList.remove(was);
      if (next === undefined) {
        drawn.delete(element);
        return;
      }
      element.classList.add(next);
      drawn.set(element, next);
    };
    // Lexical tells a mutation listener of its own node class only, so each
    // kind of words the editor holds is listened to: a code block's tokens
    // are a text node class of their own, and wear a style as words do.
    const textClasses = [...editor._nodes.values()]
      .map(registered => registered.klass)
      .filter(
        klass =>
          klass === lexical.TextNode ||
          klass.prototype instanceof lexical.TextNode
      );
    const stops = textClasses.map(klass =>
      editor.registerMutationListener(
        klass,
        mutations => {
          editor.getEditorState().read(() => {
            for (const [key, kind] of mutations) {
              if (kind !== "destroyed") draw(key);
            }
          });
        },
        // Called at once for the words already there, so a passage opened
        // with marked words draws them from the first frame.
        { skipInitialization: false }
      )
    );
    return () => {
      for (const stop of stops) stop();
    };
  };

  return { $apply, $current, $carry, dom, register };
}
