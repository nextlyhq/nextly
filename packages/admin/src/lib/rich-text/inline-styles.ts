/**
 * A run's own style while it is edited in the inline editor: what a toolbar
 * sets of it, and the two forms it takes, one stored and one drawn.
 *
 * Apart from the editor so this holds no Lexical at all: it works on style
 * strings and on a passage's JSON.
 *
 * @module inline-styles
 */

/** A property of a run's own style a toolbar sets: its text and its highlight. */
export type InlineStyleProperty = "color" | "background-color";

/**
 * What the selected words hold of one style property: its value as stored,
 * `null` where none of them sets it, or `"mixed"` where they differ, some
 * setting it and some not among them.
 */
export type InlineStyleValue = string | null;

/**
 * How a run's style is written while it is edited, for a host that stores a
 * value no browser draws, such as a reference to one of its own colours.
 *
 * Lexical has no seam between what a text node holds and what is drawn: it
 * copies the node's one style string onto the run's element, property by
 * property, whenever either changes. A stored value that is not CSS would so
 * be held faithfully and drawn as nothing. A transform or a mutation listener
 * painting the element afterwards would be undone by the next change to the
 * run. So the node holds the DRAWN form, and the two forms meet only where a
 * value enters or leaves this editor: attaching, what a toolbar sets, and a
 * restriction's answer are drawn; reading, what the selection holds, and what
 * a host is told are stored.
 *
 * Everything in between then needs no knowledge of it. Splitting a run copies
 * the string, joining compares it, undo restores it, and a copy within the
 * editor carries it, since each treats a style as one opaque string. That
 * holds only while one stored value has one drawn form, which is what `draw`
 * must promise; and `store(draw(style))` must be `style`, or opening a passage
 * would change it.
 *
 * Whole style strings, so the host reads them with the parser it stores them
 * by and this module needs none of its own.
 */
export interface InlineStyleForms {
  /** A stored style as CSS the editor draws, with what it stands for kept. */
  readonly draw: (stored: string) => string;
  /** The stored form of a style {@link draw} made. */
  readonly store: (drawn: string) => string;
  /**
   * What a paste keeps of a run's style, stored form in and out: `""` for
   * nothing. Absent, a paste keeps no style at all.
   */
  readonly keepPasted?: (stored: string) => string;
}

/**
 * `value`, a passage or its JSON copy, with every run's style rewritten in
 * place.
 *
 * A block's `textStyle` is left out where it would be rewritten. Lexical keeps
 * there what words typed into the block would take, so a blank line goes on
 * holding a value the host gave words that are since gone or changed. No one
 * sees it there, and nothing that asks which words use the value reads it.
 */
export function rewriteStyles(
  value: unknown,
  rewrite: (style: string) => string
): void {
  const stack: unknown[] = [(value as { root?: unknown } | null)?.root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node !== "object" || node === null) continue;
    const held = node as Record<string, unknown>;
    if (typeof held.text === "string" && typeof held.style === "string")
      held.style = rewrite(held.style);
    if (
      typeof held.textStyle === "string" &&
      rewrite(held.textStyle) !== held.textStyle
    )
      delete held.textStyle;
    if (!Array.isArray(held.children)) continue;
    for (const child of held.children) stack.push(child);
  }
}

/** A passage's JSON with its styles as the editor draws them. */
export function drawnJson(
  json: string,
  forms: InlineStyleForms | undefined
): string {
  if (forms === undefined) return json;
  const value = JSON.parse(json) as unknown;
  rewriteStyles(value, forms.draw);
  return JSON.stringify(value);
}
