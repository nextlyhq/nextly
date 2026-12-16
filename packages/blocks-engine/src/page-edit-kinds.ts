/**
 * What kinds of change a write makes to a stored page: the one reading the
 * server judges a role's Page Builder rights by, and the editor asks before
 * it offers a control, so the two never disagree about what a change is.
 *
 * A change is one of five kinds, each a right a role may lack:
 *
 * - `content`: what a block says or shows (a prop marked `role: "content"`,
 *   or any prop on its Content or Advanced tab), a placed component's chosen
 *   properties and variant, the page's search settings, picking one of the
 *   site's styles (a class), and picking one of the site's named values
 *   (`{ $token }`) for any style property;
 * - `structure`: adding, removing or moving a block, changing its type,
 *   swapping a placed component, renaming or locking a block in Layers, and
 *   binding a block to data (its bindings, or the conditions it is shown on);
 * - `layout`: a block's spacing, layout, size, position or container
 *   settings, other than picking a named value for one; a prop on its Style
 *   tab; hiding it on a device;
 * - `customValues`: a value typed in place of a named one, wherever the
 *   property offers named values (a length, a color); never a keyword. A
 *   color of their own on words is one too, where no words on the page had it;
 * - `code`: a block's HTML id, hand-typed classes and attributes. Custom CSS
 *   and a page's code are judged by checks of their own, which know what a
 *   saved section or a copied entry brings, so they are not counted here.
 *
 * A write is compared node by node, matched by id, with the stored form it
 * changes least (a save of a draft changes the draft, a publish of that draft
 * changes nothing). A block the write adds asks for `structure`, and its own
 * design is judged as a change from nothing, unless it copies, apart from its
 * ids, a block a stored form or a vouched document already holds: a
 * duplicate, or a section placed from the site's library brings its design
 * whole, which is what building with approved sections means. A change this
 * reading does not recognise asks for every kind, so nothing new slips past.
 *
 * @module page-edit-kinds
 * @experimental
 */
import {
  insertionPropSets,
  type PlacedBlockDefinition,
} from "./block-insertion";
import type { BlockDocument, BlockNode } from "./document";
import { COMPONENT_INSTANCE_TYPE } from "./document";
import { isTokenRef } from "./document-styles";
import { sameValueInAnyKeyOrder } from "./ops-values";
import { isPlainRecord } from "./plain-record";
import { getStyleProperty } from "./style/catalog";
import {
  type StyleGroup,
  isStyleLeaf,
  type StyleLeaf,
  type StyleShape,
  type UnionShape,
} from "./style/catalog-types";
import { CSS_WIDE_KEYWORDS } from "./style/css-value-vocabulary";
import { inlineStylesIn } from "./style/inline-styles-in";
import { siteColourId, styleColours } from "./style/site-colour";
import { styleUnionVariant } from "./style/validate-style-value";

/** The kinds of change, in the order a refusal names them. */
export const PAGE_EDIT_KINDS = [
  "content",
  "structure",
  "layout",
  "customValues",
  "code",
] as const;

/** One kind of change a write can make to a page. */
export type PageEditKind = (typeof PAGE_EDIT_KINDS)[number];

/**
 * The site's blocks as reading a write needs them: which tab each prop is on,
 * and what a block starts as when it is placed.
 */
export interface PageEditDefinitions {
  get(type: string): PlacedBlockDefinition | undefined;
}

/** What reading a write needs beyond the documents. */
export interface PageEditKindsOptions {
  /** The site's blocks, whose prop declarations say which tab a prop is on. */
  readonly definitions: PageEditDefinitions;
  /**
   * Documents whose blocks a new block may copy without its design counting
   * as a change: the saved sections it was placed from, the entry a create
   * copies. The stored forms always vouch.
   */
  readonly vouched?: readonly BlockDocument[];
}

/** The style groups a block's arrangement is set in: "layout and spacing". */
const LAYOUT_GROUPS: ReadonlySet<StyleGroup> = new Set([
  "spacing",
  "layout",
  "dimensions",
  "position",
  "container",
]);

/**
 * A node's own keys, and what a change to each is. `slots` is judged through
 * where its children sit; `customCss` by its own check; the rest of the
 * bookkeeping the editor and migrations keep (`version`, `migrationFailed`,
 * `origin`) is no change an author makes.
 */
const NODE_KEY_KINDS: Readonly<Record<string, PageEditKind | "none" | "own">> =
  {
    id: "none",
    slots: "own",
    version: "none",
    migrationFailed: "none",
    origin: "none",
    customCss: "none",
    type: "structure",
    bindings: "structure",
    locked: "structure",
    name: "structure",
    classes: "content",
    nosnippet: "content",
    cssId: "code",
    cssClasses: "code",
    attributes: "code",
    props: "own",
    styles: "own",
    visibility: "own",
  };

/**
 * The kinds of change `written` makes, compared with each of the `stored`
 * forms and answered for the one it changes least. No stored form is a new
 * document, compared with an empty one; a `null` write empties the field.
 *
 * @experimental
 */
export function pageEditKinds(
  written: BlockDocument | null,
  stored: readonly BlockDocument[],
  options: PageEditKindsOptions
): Set<PageEditKind> {
  let least: Set<PageEditKind> | undefined;
  for (const found of pageEditKindsPerForm(written, stored, options)) {
    if (least === undefined || found.size < least.size) least = found;
  }
  return least ?? new Set();
}

/**
 * The kinds of change `written` makes to each of the `stored` forms, in
 * their order: one set per form, or one against an empty document where
 * there is none. A caller allowed the changes to any one form may make the
 * write, as it may publish over either.
 *
 * @experimental
 */
export function pageEditKindsPerForm(
  written: BlockDocument | null,
  stored: readonly BlockDocument[],
  options: PageEditKindsOptions
): Set<PageEditKind>[] {
  const baselines = stored.length === 0 ? [null] : stored;
  const copies = copyIndex([...stored, ...(options.vouched ?? [])]);
  return baselines.map(baseline =>
    kindsAgainst(written, baseline, copies, options.definitions)
  );
}

/** Where a node sits: its parent, slot and position among its siblings. */
interface Placed {
  readonly node: BlockNode;
  readonly at: string;
}

/** Every node of a forest by id, with where it sits. */
function placements(nodes: readonly BlockNode[]): Map<string, Placed> {
  const found = new Map<string, Placed>();
  const visit = (list: unknown, parent: string, slot: string) => {
    if (!Array.isArray(list)) return;
    list.forEach((node: unknown, index) => {
      if (!isPlainRecord(node) || typeof node.id !== "string") return;
      const block = node as unknown as BlockNode;
      found.set(block.id, { node: block, at: `${parent}/${slot}/${index}` });
      if (isPlainRecord(block.slots)) {
        for (const [name, children] of Object.entries(block.slots)) {
          visit(children, block.id, name);
        }
      }
    });
  };
  visit(nodes, "", "");
  return found;
}

/**
 * A node as it reads apart from the ids it and the blocks in its slots carry,
 * and their copy records: two blocks equal by it are one block placed twice.
 * Only a block's own `id` and `origin` are set aside; a prop, an attribute or
 * anything else named the same is compared like any other value. Keys are
 * compared in any order, as a database's JSON column may reorder them.
 */
function copyKey(node: unknown): string {
  return JSON.stringify(nodeCanonical(node));
}

/** A block, its own identity set aside, its slots' blocks the same way. */
function nodeCanonical(node: unknown): unknown {
  if (!isPlainRecord(node)) return canonical(node);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(node).sort()) {
    if (key === "id" || key === "origin") continue;
    const value = node[key];
    out[key] =
      key === "slots" && isPlainRecord(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map(slot => {
                const children = value[slot];
                return [
                  slot,
                  Array.isArray(children)
                    ? children.map(nodeCanonical)
                    : canonical(children),
                ];
              })
          )
        : canonical(value);
  }
  return out;
}

/** A value with its records' keys in one order. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!isPlainRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) out[key] = canonical(value[key]);
  return out;
}

/** Every block the vouching documents hold, at any depth, by its copy key. */
function copyIndex(documents: readonly BlockDocument[]): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const document of documents) {
    for (const { node } of placements(document.nodes ?? []).values()) {
      keys.add(copyKey(node));
    }
  }
  return keys;
}

/**
 * Whether two stored values hold the same data, whatever order their keys
 * were written in: a database's JSON column reorders keys, so a page sent back
 * untouched must not read as changed.
 */
const same = sameValueInAnyKeyOrder;

function kindsAgainst(
  written: BlockDocument | null,
  baseline: BlockDocument | null,
  copies: ReadonlySet<string>,
  definitions: PageEditDefinitions
): Set<PageEditKind> {
  const kinds = new Set<PageEditKind>();
  const before = placements(baseline?.nodes ?? []);
  const after = placements(written?.nodes ?? []);
  const copied = placementKinds(before, after, copies, kinds);
  const held = wordColoursHeldIn(before);
  for (const [id, { node }] of after) {
    if (copied.has(id)) continue;
    const old = before.get(id)?.node;
    nodeKinds(old, node, definitions, kinds);
    if (kinds.has("customValues")) continue;
    if (choosesWordColour(old, node, held, definitions)) {
      kinds.add("customValues");
    }
  }
  documentKinds(baseline, written, kinds);
  return kinds;
}

/**
 * The colours of their own the page's words have. Asked of the page rather
 * than of one block, so typing in coloured words, splitting them into two
 * blocks or joining them to another never reads as choosing their colour.
 * Read once, and only when asked: for a write whose words have such a colour.
 */
function wordColoursHeldIn(
  before: ReadonlyMap<string, Placed>
): () => ReadonlySet<string> {
  let held: ReadonlySet<string> | undefined;
  return () =>
    (held ??= ownWordColours(
      [...before.values()].map(({ node }) => [node.props, node.bindings])
    ));
}

/**
 * Whether a block's words take a colour of their own that no words on the page
 * had; a new block (`old` absent) also starts with what it is placed with.
 */
function choosesWordColour(
  old: BlockNode | undefined,
  node: BlockNode,
  held: () => ReadonlySet<string>,
  definitions: PageEditDefinitions
): boolean {
  const colours = [...ownWordColours([node.props, node.bindings])];
  if (colours.length === 0) return false;
  const placedWith =
    old === undefined
      ? ownWordColours(startingProps(node, definitions))
      : new Set<string>();
  return colours.some(colour => !held().has(colour) && !placedWith.has(colour));
}

/**
 * The colours of their own the words in a value take, each with the property
 * it is on: not the site's, and not a keyword such as `inherit`.
 */
function ownWordColours(values: unknown): Set<string> {
  const found = new Set<string>();
  for (const style of inlineStylesIn(values)) {
    for (const { property, value } of styleColours(style)) {
      const colour = value.toLowerCase();
      if (siteColourId(value) !== undefined) continue;
      if (!CSS_WIDE_KEYWORDS.has(colour)) found.add(`${property}:${colour}`);
    }
  }
  return found;
}

/**
 * Into `kinds`, a structure change for every block added, removed or moved;
 * answers the ids of the blocks a write copies whole, and everything inside
 * them, which ask only for the placing.
 */
function placementKinds(
  before: ReadonlyMap<string, Placed>,
  after: ReadonlyMap<string, Placed>,
  copies: ReadonlySet<string>,
  kinds: Set<PageEditKind>
): Set<string> {
  const copied = new Set<string>();
  for (const [id, { node, at }] of after) {
    const old = before.get(id);
    if (old !== undefined) {
      if (old.at !== at) kinds.add("structure");
      continue;
    }
    kinds.add("structure");
    if (!copies.has(copyKey(node))) continue;
    for (const inner of placements([node]).keys()) copied.add(inner);
  }
  for (const id of before.keys()) if (!after.has(id)) kinds.add("structure");
  return copied;
}

/** Every kind: the answer for a change nothing here recognises. */
function everyKind(kinds: Set<PageEditKind>): void {
  for (const kind of PAGE_EDIT_KINDS) kinds.add(kind);
}

/**
 * A document's own keys a write is judged by elsewhere, or that say nothing
 * an author changes: its blocks, its settings (judged one by one), and the
 * media list derived from its blocks.
 */
const DOCUMENT_KEYS_JUDGED_APART: ReadonlySet<string> = new Set([
  "nodes",
  "settings",
  "assets",
]);

/**
 * The document's own keys beyond its blocks: its settings one by one, and any
 * other key (its format or kind, a component's variants, exposed properties
 * or slots) as a change nothing here recognises, so it asks every kind.
 */
function documentKinds(
  before: BlockDocument | null,
  after: BlockDocument | null,
  kinds: Set<PageEditKind>
): void {
  if (envelopeChanged(before, after)) everyKind(kinds);
  const old = isPlainRecord(before?.settings) ? before.settings : {};
  const next = isPlainRecord(after?.settings) ? after.settings : {};
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (!same(old[key], next[key])) {
      settingKinds(key, old[key], next[key], kinds);
    }
  }
}

/**
 * Whether a document key other than its blocks, settings and media list
 * changed. A new or emptied document's format and kind come and go with it.
 */
function envelopeChanged(
  before: BlockDocument | null,
  after: BlockDocument | null
): boolean {
  const oldDoc: Record<string, unknown> = before === null ? {} : { ...before };
  const nextDoc: Record<string, unknown> = after === null ? {} : { ...after };
  const both = before !== null && after !== null;
  for (const key of new Set([
    ...Object.keys(oldDoc),
    ...Object.keys(nextDoc),
  ])) {
    if (DOCUMENT_KEYS_JUDGED_APART.has(key)) continue;
    if (!both && (key === "formatVersion" || key === "kind")) continue;
    if (!same(oldDoc[key], nextDoc[key])) return true;
  }
  return false;
}

/** What changing one of the page's settings is. */
function settingKinds(
  key: string,
  before: unknown,
  after: unknown,
  kinds: Set<PageEditKind>
): void {
  // A page's code and CSS are judged by their own checks.
  if (key === "code" || key === "customCss") return;
  if (key === "seo") kinds.add("content");
  else if (key === "styles") styleKinds(before, after, kinds);
  else everyKind(kinds);
}

/** What changing one node's own keys is, from `before` (absent: a new block). */
function nodeKinds(
  before: BlockNode | undefined,
  after: BlockNode,
  definitions: PageEditDefinitions,
  kinds: Set<PageEditKind>
): void {
  const old: Record<string, unknown> =
    before === undefined ? {} : { ...before };
  const next: Record<string, unknown> = { ...after };
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (same(old[key], next[key])) continue;
    const kind = NODE_KEY_KINDS[key];
    if (kind === undefined) everyKind(kinds);
    else if (kind === "own") {
      ownKeyKinds(key, before, after, definitions, kinds);
    } else if (kind !== "none") kinds.add(kind);
  }
}

/** What changing one of a node's keys read value by value is. */
function ownKeyKinds(
  key: string,
  before: BlockNode | undefined,
  after: BlockNode,
  definitions: PageEditDefinitions,
  kinds: Set<PageEditKind>
): void {
  const old = before === undefined ? undefined : before[key as keyof BlockNode];
  const next = after[key as keyof BlockNode];
  if (key === "slots") {
    // The blocks in them are judged where they sit; which slots a block fills
    // is structure of its own: a placed component's slot overridden with
    // nothing hides the blocks its definition puts there.
    if (!sameSlotNames(old, next)) kinds.add("structure");
  } else if (key === "styles") styleKinds(old, next, kinds);
  else if (key === "visibility") visibilityKinds(old, next, kinds);
  // A new block's props are judged against where the block starts: the
  // values it is placed with, which placing it brings and asks nothing more of.
  else {
    propKinds(
      after,
      before === undefined ? startingProps(after, definitions) : old,
      next,
      definitions,
      kinds
    );
  }
}

/** Whether two slot maps name the same slots, filled or empty. */
function sameSlotNames(before: unknown, after: unknown): boolean {
  const names = (slots: unknown) =>
    isPlainRecord(slots) ? Object.keys(slots).sort().join("\u0000") : "";
  return names(before) === names(after);
}

/** Showing a block on some entries binds it to data; hiding it on a device is layout. */
function visibilityKinds(
  before: unknown,
  after: unknown,
  kinds: Set<PageEditKind>
): void {
  const old = isPlainRecord(before) ? before : {};
  const next = isPlainRecord(after) ? after : {};
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (same(old[key], next[key])) continue;
    if (key === "conditions") kinds.add("structure");
    else if (key === "devices") kinds.add("layout");
    else everyKind(kinds);
  }
}

/** What changing a block's props is, prop by prop, by the tab each sits on. */
function propKinds(
  node: BlockNode,
  before: unknown,
  after: unknown,
  definitions: PageEditDefinitions,
  kinds: Set<PageEditKind>
): void {
  const old = isPlainRecord(before) ? before : {};
  const next = isPlainRecord(after) ? after : {};
  const schemas = definitions.get(node.type)?.props ?? {};
  for (const prop of new Set([...Object.keys(old), ...Object.keys(next)])) {
    if (same(old[prop], next[prop])) continue;
    const kind = propKind(node, prop, schemas);
    if (kind === undefined) everyKind(kinds);
    else kinds.add(kind);
    // A prop that takes the site's named values, typed in place of one.
    if (typesAPropValue(schemas[prop], next[prop])) kinds.add("customValues");
  }
}

/** The prop types an editor offers the site's named values for. */
const NAMED_VALUE_PROP_TYPES: ReadonlySet<string> = new Set([
  "length",
  "color",
]);

/**
 * Whether a prop's value is one typed in place of a named one: a literal on a
 * prop that takes the site's named values, other than a CSS-wide keyword.
 */
function typesAPropValue(
  schema: { readonly type: string } | undefined,
  value: unknown
): boolean {
  if (schema === undefined || !NAMED_VALUE_PROP_TYPES.has(schema.type)) {
    return false;
  }
  if (isTokenRef(value) || isEmptyProp(value)) return false;
  if (typeof value === "string") {
    return !CSS_WIDE_KEYWORDS.has(value.trim().toLowerCase());
  }
  return typeof value === "number";
}

/**
 * What changing one prop is: which component is placed is structure, what it
 * shows is words; a block's Style-tab prop is layout and any other it
 * declares is words. A prop its block does not declare is a change nothing
 * here recognises (`undefined`).
 */
function propKind(
  node: BlockNode,
  prop: string,
  schemas: NonNullable<PlacedBlockDefinition["props"]>
): PageEditKind | undefined {
  if (node.type === COMPONENT_INSTANCE_TYPE) {
    return prop === "componentId" ? "structure" : "content";
  }
  const schema = schemas[prop];
  if (schema === undefined) return undefined;
  return schema.group === "style" && schema.role !== "content"
    ? "layout"
    : "content";
}

/**
 * The props a new block starts with, as far as each of the props it holds
 * goes: its value where it is one the block is placed with (its defaults and
 * example, or one of its insert presets, as the Add panel places it), or left
 * empty for the author to fill. A placed component starts placing nothing of
 * its own. What a new block holds beyond them is a change of its own.
 */
function startingProps(
  node: BlockNode,
  definitions: PageEditDefinitions
): Record<string, unknown> {
  const start: Record<string, unknown> = {};
  if (!isPlainRecord(node.props)) return start;
  if (node.type === COMPONENT_INSTANCE_TYPE) {
    if ("componentId" in node.props) start.componentId = node.props.componentId;
    return start;
  }
  const definition = definitions.get(node.type);
  const placed = definition === undefined ? [] : insertionPropSets(definition);
  for (const [prop, value] of Object.entries(node.props)) {
    const offered = placed.some(set => same(set[prop], value));
    if (isEmptyProp(value) || offered) start[prop] = value;
  }
  return start;
}

/** Whether a prop holds nothing an author put there. */
function isEmptyProp(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (isPlainRecord(value) && Object.keys(value).length === 0)
  );
}

/** Every value set under one node's styles, keyed by state, breakpoint and property. */
function styleValues(styles: unknown): Map<string, unknown> {
  const values = new Map<string, unknown>();
  if (!isPlainRecord(styles)) return values;
  for (const [state, byBreakpoint] of Object.entries(styles)) {
    if (!isPlainRecord(byBreakpoint)) continue;
    for (const [breakpoint, properties] of Object.entries(byBreakpoint)) {
      if (!isPlainRecord(properties)) continue;
      for (const [property, value] of Object.entries(properties)) {
        values.set(JSON.stringify([state, breakpoint, property]), value);
      }
    }
  }
  return values;
}

/** What changing a node's or the page's styles is, property by property. */
function styleKinds(
  before: unknown,
  after: unknown,
  kinds: Set<PageEditKind>
): void {
  const old = styleValues(before);
  const next = styleValues(after);
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const value = next.get(key);
    if (same(old.get(key), value)) continue;
    const property = (JSON.parse(key) as string[])[2];
    const declared = getStyleProperty(property);
    if (declared === undefined) {
      // A property the catalog does not know is judged as the widest change.
      kinds.add("layout");
      kinds.add("customValues");
      continue;
    }
    const arranges = LAYOUT_GROUPS.has(declared.group);
    if (value !== undefined && isNamed(value)) kinds.add("content");
    else kinds.add(arranges ? "layout" : "content");
    if (
      value !== undefined &&
      typesAValue(old.get(key), value, declared.shape)
    ) {
      kinds.add("customValues");
    }
  }
}

/** Whether every value set inside a style value is one of the site's named ones. */
function isNamed(value: unknown): boolean {
  if (isTokenRef(value)) return true;
  if (!isPlainRecord(value)) return false;
  const parts = Object.values(value);
  return parts.length > 0 && parts.every(isNamed);
}

/**
 * Whether a style value changes a leaf to a value typed in place of a named
 * one: walked alongside the property's catalog shape, so each leaf is judged
 * by its own declaration, and only where the write changes it. A leaf that
 * offers no named values (an image's address) never holds a typed one.
 */
function typesAValue(
  before: unknown,
  after: unknown,
  shape: StyleShape
): boolean {
  if (same(before, after)) return false;
  if (isStyleLeaf(shape)) return typedLeaf(after, shape);
  switch (shape.kind) {
    case "logicalSides":
      return typedParts(before, after, shape.sides);
    case "logicalCorners":
      return typedParts(before, after, shape.corners);
    case "object":
      return typedParts(before, after, shape.fields);
    case "union":
      return typedInUnion(before, after, shape);
  }
}

/**
 * A value of a property that takes one of several shapes, judged against the
 * shape validation reads it as: a number typed for a weight is judged by the
 * weight's number, not let through by a keyword list that refuses it. A value
 * no shape reads is judged by every one, so it asks rather than passes.
 */
function typedInUnion(
  before: unknown,
  after: unknown,
  shape: UnionShape
): boolean {
  const index = styleUnionVariant(shape, after);
  const arm = index === undefined ? undefined : shape.of[index];
  return arm === undefined
    ? shape.of.some(alternative => typesAValue(before, after, alternative))
    : typesAValue(before, after, arm);
}

/**
 * Each part of a structured value against its own shape. A single value
 * set for every part (`padding: "12px"`) is judged against each part's shape.
 */
function typedParts(
  before: unknown,
  after: unknown,
  parts: Readonly<Record<string, StyleShape>>
): boolean {
  if (!isPlainRecord(after)) {
    return Object.values(parts).some(part => typesAValue(before, after, part));
  }
  const old = isPlainRecord(before) ? before : {};
  return Object.entries(after).some(([key, value]) => {
    const part = parts[key];
    // A part the shape does not declare: validation refuses it, so there is
    // nothing typed to ask about here.
    return part !== undefined && typesAValue(old[key], value, part);
  });
}

/**
 * Whether one leaf's value is typed in place of a named one: a literal where
 * the leaf offers named values, other than a keyword it accepts, a CSS-wide
 * keyword, or zero.
 */
function typedLeaf(value: unknown, leaf: StyleLeaf): boolean {
  if (leaf.tokenKinds.length === 0 || leaf.kind === "keyword") return false;
  if (value === undefined || isTokenRef(value)) return false;
  if (value === 0 || value === "0") return false;
  if (typeof value === "number") return true;
  if (typeof value !== "string") return true;
  const word = value.trim().toLowerCase();
  const keywords =
    leaf.kind === "dimension" || leaf.kind === "url"
      ? (leaf.keywords ?? [])
      : [];
  return (
    !CSS_WIDE_KEYWORDS.has(word) &&
    !keywords.some(keyword => keyword.toLowerCase() === word)
  );
}
