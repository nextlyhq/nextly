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
 *   go the moment a key is typed into it, and stay while the caret sits in
 *   it with nothing typed. One rule per block type, so a component's or a
 *   region's block shows them as the page's does; a block whose value a
 *   field fills shows none, since what it draws is the field's;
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
  resolveComponentInstances,
  walkNodes,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
  type ComponentLookup,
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
 * The selectors for the elements of a block type that carry `prop`: the
 * block's root itself, or an element inside it that is no nested block's
 * root and lies inside no nested block. `node` narrows them to one block.
 */
function markedElements(
  type: string,
  name: string,
  schema: PropSchema,
  node = `[${NODE_ID_ATTRIBUTE}]`
): string[] {
  const block = `.${blockTypeClassName(type)}`;
  // An item of a list of words is marked `items.0`, `items.1`, …
  const marked = isInlineItemsProp(schema)
    ? `[${PROP_ATTRIBUTE}^=${cssString(`${name}.`)}]`
    : `[${PROP_ATTRIBUTE}=${cssString(name)}]`;
  return [
    `${SCOPE} ${block}${node}${marked}`,
    `${SCOPE} ${block}${node} ${marked}:not([${NODE_ID_ATTRIBUTE}]):not(${block} [${NODE_ID_ATTRIBUTE}] *)`,
  ];
}

/** An element with no words: nothing in it at all. */
const EMPTY = ":empty";

/**
 * The attribute an element being typed into carries while it holds no
 * words. A browser keeps a `<br>` in an emptied line to hold the caret, so
 * the element is not `:empty` though its value is; the plain-text editor
 * says so with this (`markEditedEmpty`).
 */
const EDITED_EMPTY_ATTRIBUTE = "data-nx-edited-empty";

/**
 * An element being edited while it holds no words: one the plain-text editor
 * marks, or one the rich-text editor fills with one empty paragraph holding
 * the caret's line break (it draws typed words in spans of their own, so a
 * paragraph holding only a `<br>` has none).
 */
const EDITED_EMPTY = [
  `[${EDITED_EMPTY_ATTRIBUTE}]`,
  "[contenteditable]:has(> p:only-child > br:only-child)",
];

/**
 * Mark an element being typed into as holding no words, or clear the mark
 * once it holds some, or as the edit ends.
 */
export function markEditedEmpty(element: Element, empty: boolean): void {
  element.toggleAttribute(EDITED_EMPTY_ATTRIBUTE, empty);
}

/** The rules for one prop's placeholder in every block of a type. */
function inPlaceRules(
  type: string,
  name: string,
  schema: PropSchema,
  words: string
): string[] {
  const selectors = markedElements(type, name, schema);
  const shown =
    `  content: ${cssString(words)};\n` +
    `  color: ${PLACEHOLDER_INK};\n` +
    "  pointer-events: none;\n";
  return [
    `${selectors.map(each => `${each}${EMPTY}::before`).join(",\n")} {\n${shown}}`,
    // Floated with no height while edited, so the words sit on the caret's
    // line rather than taking a line of their own above the editor's.
    `${selectors.flatMap(each => EDITED_EMPTY.map(state => `${each}${state}::before`)).join(",\n")} {\n` +
      `${shown}  float: inline-start;\n  height: 0;\n}`,
  ];
}

/**
 * The rule taking the placeholder away from one block whose value a field
 * fills: what it shows is the field's, empty or not, and nothing to type
 * over. One attribute more specific than the rules above, so it wins
 * wherever either is written.
 */
function boundRule(
  type: string,
  name: string,
  schema: PropSchema,
  id: string
): string {
  const selectors = markedElements(
    type,
    name,
    schema,
    `[${NODE_ID_ATTRIBUTE}][${NODE_ID_ATTRIBUTE}=${cssString(id)}]`
  );
  return `${selectors
    .flatMap(each =>
      [EMPTY, ...EDITED_EMPTY].map(state => `${each}${state}::before`)
    )
    .join(",\n")} {\n  content: none;\n}`;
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
 * A document the canvas draws with the editor's addresses: the page, or a
 * header or footer edited in place.
 */
export interface DrawnDocument {
  readonly document: BlockDocument;
  /**
   * The definitions its component placements are drawn from: each placement
   * is read as the blocks it draws, under the ids the renderer gives them,
   * so a component's bound or empty block is judged too.
   */
  readonly components?: ComponentLookup | undefined;
}

/**
 * The documents the canvas draws with the editor's addresses, which the rules
 * about one block are read from: a header or footer while it is edited in
 * place, else the page. Never both: the page under an edited region carries
 * no addresses, and the two may share ids, so its rules would land on the
 * region's blocks.
 */
export function addressedDocuments(
  page: DrawnDocument,
  region: DrawnDocument | undefined
): DrawnDocument[] {
  return [region ?? page];
}

/** The rules about one block: a bound value, and a value not drawn in place. */
function blockRules(node: BlockNode, blocks: BlockResolver): string[] {
  const rules: string[] = [];
  const props = blocks.get(node.type)?.props ?? {};
  const after: string[] = [];
  for (const [name, schema] of Object.entries(props)) {
    const placeholder = placeholderOf(schema);
    if (schema === undefined || placeholder === undefined) continue;
    if (drawnInPlace(schema)) {
      if (node.bindings?.[name] !== undefined) {
        rules.push(boundRule(node.type, name, schema, node.id));
      }
    } else if (emptyValue(node, name)) {
      after.push(placeholder);
    }
  }
  if (after.length > 0) {
    rules.push(
      `${SCOPE} [${NODE_ID_ATTRIBUTE}=${cssString(node.id)}]::after {\n` +
        `  content: ${cssString(after.join(" · "))};\n` +
        "  display: block;\n" +
        "  margin-block-start: 0.75em;\n" +
        `  color: ${PLACEHOLDER_INK};\n` +
        "  pointer-events: none;\n}"
    );
  }
  return rules;
}

/**
 * The rules drawing every placeholder for what the canvas draws.
 *
 * @param definitions - every block the canvas may draw, for the values drawn
 *   in place
 * @param drawn - each document drawn with the editor's addresses, for the
 *   rules about one block
 * @param blocks - how a node's definition is found
 */
export function textPlaceholderRules(
  definitions: Iterable<AnyBlockDefinition>,
  drawn: readonly DrawnDocument[],
  blocks: BlockResolver
): string {
  const rules: string[] = [];
  for (const definition of definitions) {
    for (const [name, schema] of Object.entries(definition.props ?? {})) {
      const words = placeholderOf(schema);
      if (schema === undefined || words === undefined || !drawnInPlace(schema))
        continue;
      rules.push(...inPlaceRules(definition.name, name, schema, words));
    }
  }
  for (const { document, components } of drawn) {
    const nodes =
      components === undefined
        ? document.nodes
        : resolveComponentInstances(document, components).document.nodes;
    walkNodes(nodes, node => {
      rules.push(...blockRules(node, blocks));
    });
  }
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
