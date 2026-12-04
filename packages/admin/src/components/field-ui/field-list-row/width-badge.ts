/**
 * A field's width as a field list row shows it: a badge for any width less
 * than the full row ("50%"), with the words a screen reader says for it
 * ("half width"), and nothing for a full-width field.
 *
 * @module components/field-ui/field-list-row/width-badge
 */

/** What a screen reader says for each width the form offers. */
const SPOKEN: Readonly<Record<string, string>> = {
  "25%": "quarter width",
  "33%": "third width",
  "50%": "half width",
  "66%": "two-thirds width",
  "75%": "three-quarters width",
};

/** The width badge's text and spoken words. */
export interface WidthBadge {
  text: string;
  spoken: string;
}

/**
 * The badge for a field stored at `width`, or `null` for a full-width field,
 * or one with no width set. A width the form doesn't offer (a hand-written
 * "40%") is shown as it is stored, and said as that percentage of the width.
 */
export function widthBadge(width: unknown): WidthBadge | null {
  if (typeof width !== "string") return null;
  const text = width.trim();
  if (text === "" || text === "100%") return null;
  return { text, spoken: SPOKEN[text] ?? `${text} width` };
}
