/**
 * The styles words hold in stored values: the one walk behind which site
 * colours words use and which colours of their own they take.
 *
 * @module style/inline-styles-in
 */
import { isPlainRecord } from "../plain-record";
import {
  isRichTextNode,
  isRichTextValue,
  type RichTextValue,
} from "../rich-text";

/** The style of every node of one passage that has one, read without recursing. */
function* passageStyles(passage: RichTextValue): Generator<string> {
  const stack: unknown[] = [...passage.root.children];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isRichTextNode(node)) continue;
    if (typeof node.style === "string" && node.style !== "") yield node.style;
    if (!Array.isArray(node.children)) continue;
    for (const child of node.children) stack.push(child);
  }
}

/**
 * The inline style of every run of words in stored values, wherever a passage
 * sits in them: a Text's words, a list item's, a value a placement or a variant
 * sets on a component. Only rich text is read. A plain string that happens to
 * spell a style is words an author typed, and draws as words.
 */
export function* inlineStylesIn(values: unknown): Generator<string> {
  const stack: unknown[] = [values];
  while (stack.length > 0) {
    const value = stack.pop();
    if (isRichTextValue(value)) {
      yield* passageStyles(value);
      continue;
    }
    if (!Array.isArray(value) && !isPlainRecord(value)) continue;
    for (const inner of Object.values(value)) stack.push(inner);
  }
}
