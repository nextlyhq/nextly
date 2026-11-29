/**
 * The gray words the canvas shows in a block's empty text: "Type text…" in a
 * new Text, "List item" in an empty item, "Who said it" under a Quote with no
 * attribution.
 *
 * A block names them on its props (`PropSchema.placeholder`); nothing is
 * stored and the published render is untouched. They are drawn here, by
 * rules the canvas carries beside the page, only on elements that carry the
 * editor's addresses, which a published page or a preview never does.
 *
 * Two kinds of value, two ways to draw:
 *
 * - a value the block marks where it draws it (`inline`, through `markProp`)
 *   shows its words in that element while the element is empty, so the words
 *   go the moment a key is typed into it. One rule per block type, so a
 *   component's or a region's block shows them as the page's does;
 * - a value the block does not draw in place (a Quote's attribution, edited in
 *   the panel) shows its words after the block's content while the stored
 *   value is empty, one rule per block on the page.
 *
 * In the page's own text color, mixed toward transparent, so the words read
 * as a hint on a light page and a dark section alike: the frame has none of
 * the editor's tokens (see `canvas-frame-sheet.ts`).
 *
 * @module canvas/text-placeholders
 */
import {
  blockTypeClassName,
  findNode,
  isInlineItemsProp,
  itemOfPropName,
  walkNodes,
  type AnyBlockDefinition,
  type BlockNode,
  type PropSchema,
} from "@nextlyhq/blocks-engine";
import {
  NODE_ID_ATTRIBUTE,
  PROP_ATTRIBUTE,
  type BlockResolver,
} from "@nextlyhq/blocks-react";

import { BUILDER_CHROME_CLASS, CANVAS_ROOT_CLASS } from "../shell-state";

/** Every rule is the editor's own: inside a builder's canvas, never a page. */
const SCOPE = `.${BUILDER_CHROME_CLASS} .${CANVAS_ROOT_CLASS}`;

/**
 * How much of the page's text color the words are drawn in. At 70% they keep
 * 4.5:1 against the ground wherever the page's own text has about 7:1 or more
 * (black, or near it, on white; white on a dark section), and still read as
 * lighter than the words around them.
 */
const PLACEHOLDER_INK = "color-mix(in srgb, currentColor 70%, transparent)";

/** A value as a CSS string, safe in a declaration and in an attribute selector. */
function cssString(value: string): string {
  // Each character that could end the string, the line, or the style element
  // it is written into, as a CSS escape.
  return `"${value.replace(/["\\\n\r\f<]/g, character => `\\${character.charCodeAt(0).toString(16)} `)}"`;
}

/** The placeholder a prop names, when it names one with words in it. */
function placeholderOf(schema: PropSchema | undefined): string | undefined {
  const words = schema?.placeholder;
  return typeof words === "string" && words.trim() !== "" ? words : undefined;
}

/** Whether the block draws this prop in an element it marks for the editor. */
function drawnInPlace(schema: PropSchema): boolean {
  return schema.inline === true;
}

/**
 * The selector for the elements of a block type that carry `prop`: the block's
 * root itself, or an element inside it that no nested block owns.
 */
function markedElements(
  type: string,
  name: string,
  schema: PropSchema
): string {
  const block = `.${blockTypeClassName(type)}`;
  // An item of a list of words is marked `items.0`, `items.1`, …
  const marked = isInlineItemsProp(schema)
    ? `[${PROP_ATTRIBUTE}^=${cssString(`${name}.`)}]`
    : `[${PROP_ATTRIBUTE}=${cssString(name)}]`;
  return [
    `${SCOPE} ${block}[${NODE_ID_ATTRIBUTE}]${marked}:empty::before`,
    `${SCOPE} ${block}[${NODE_ID_ATTRIBUTE}] ${marked}:not(${block} [${NODE_ID_ATTRIBUTE}] *):empty::before`,
  ].join(",\n");
}

/** Whether a stored value holds no words, and no field fills it. */
function emptyValue(node: BlockNode, prop: string): boolean {
  if (node.bindings?.[prop] !== undefined) return false;
  const value = node.props[prop];
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  );
}

/**
 * The rules drawing every placeholder for a page.
 *
 * @param definitions - every block the canvas may draw, for the values drawn
 *   in place
 * @param nodes - the page as drawn, for the values that are not
 * @param blocks - how a node's definition is found
 */
export function textPlaceholderRules(
  definitions: Iterable<AnyBlockDefinition>,
  nodes: BlockNode[],
  blocks: BlockResolver
): string {
  const rules: string[] = [];
  for (const definition of definitions) {
    for (const [name, schema] of Object.entries(definition.props ?? {})) {
      const words = placeholderOf(schema);
      if (schema === undefined || words === undefined || !drawnInPlace(schema))
        continue;
      rules.push(
        `${markedElements(definition.name, name, schema)} {\n` +
          `  content: ${cssString(words)};\n` +
          `  color: ${PLACEHOLDER_INK};\n` +
          `  pointer-events: none;\n}`
      );
    }
  }
  walkNodes(nodes, node => {
    const props = blocks.get(node.type)?.props ?? {};
    const words = Object.entries(props).flatMap(([name, schema]) => {
      const placeholder = placeholderOf(schema);
      return schema === undefined ||
        placeholder === undefined ||
        drawnInPlace(schema) ||
        !emptyValue(node, name)
        ? []
        : [placeholder];
    });
    if (words.length === 0) return;
    rules.push(
      `${SCOPE} [${NODE_ID_ATTRIBUTE}=${cssString(node.id)}]::after {\n` +
        `  content: ${cssString(words.join(" · "))};\n` +
        "  display: block;\n" +
        "  margin-block-start: 0.75em;\n" +
        `  color: ${PLACEHOLDER_INK};\n` +
        "  pointer-events: none;\n}"
    );
  });
  return rules.join("\n");
}

/**
 * The placeholder an editable value shows while empty, for the editable
 * element's `aria-placeholder`: what the gray words say, given to a screen
 * reader too, which reads generated content unreliably.
 *
 * @param nodes - the document the value is in
 * @param nodeId - the value's block
 * @param prop - the value's address (`text`, or an item's `items.2`)
 */
export function placeholderWordsAt(
  nodes: BlockNode[],
  nodeId: string,
  prop: string,
  blocks: BlockResolver
): string | undefined {
  const node = findNode(nodes, nodeId);
  if (node === undefined) return undefined;
  const name = itemOfPropName(prop)?.prop ?? prop;
  return placeholderOf(blocks.get(node.type)?.props?.[name]);
}

/** The attribute an editable value's placeholder is announced by. */
const ARIA_PLACEHOLDER = "aria-placeholder";

/**
 * Give an element being edited the placeholder its value shows, or take it
 * away with `undefined` (as an edit ends).
 */
export function announcePlaceholder(
  element: Element,
  words: string | undefined
): void {
  if (words === undefined) element.removeAttribute(ARIA_PLACEHOLDER);
  else element.setAttribute(ARIA_PLACEHOLDER, words);
}
