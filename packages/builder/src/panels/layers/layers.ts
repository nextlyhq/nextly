/**
 * The document as a structure an author can see: the layers tree, the path to
 * the selected block, and what a search leaves standing.
 *
 * The canvas shows a page. It does not show that the heading is inside a box
 * which is inside a section, and it cannot show a block that renders nothing —
 * an empty container is a couple of pixels, and a block hidden at the current
 * breakpoint is not there at all. Those are exactly the blocks an author loses.
 * This module is the other view of the same document.
 *
 * **One tree, two consumers.** The layers panel draws it and the breadcrumb
 * walks it, so both take their labels, their nesting and their badges from
 * here. Computed separately they would agree until the first time either
 * changed what it matched, and the disagreement would be silent: a breadcrumb
 * naming one ancestor while the panel highlights another.
 *
 * ## Children are flattened across slots, and that is measured rather than
 * assumed
 *
 * A block may declare several named child regions. Every container in the core
 * library declares exactly ONE, always called `children` — measured across the
 * catalogue, 9 containers with one slot and none with more. So a flat tree
 * describes the document faithfully today, and slot rows would add a level of
 * nesting to every tree in order to name a distinction no block currently
 * makes.
 *
 * **One block has two regions an author tells apart:** a collection list's
 * template, repeated for each entry, and its empty state, drawn when none
 * match. Its row names both ({@link LayerNode.slotRows}) and each child says
 * which it sits in ({@link LayerNode.slot}), so the panel draws "Each entry"
 * and "When empty" between the list and its blocks. The children stay one
 * flat list here, so the breadcrumb, the search and every caller walking the
 * tree read it as before. Any other block declaring two slots still renders
 * its children in one flat run; this is the module that grows its rows too.
 *
 * Pure, and it takes a document rather than a registry lookup per row, so the
 * tree can be asserted without React and without a DOM.
 *
 * @module layers
 */

import {
  allBlocks,
  asOneLine,
  COLLECTION_LIST_TYPE,
  hiddenOnDevice,
  instanceExposure,
  isComponentInstance,
  isPlainRecord,
  oneParagraphLines,
  settingBindingKey,
  type AnyBlockDefinition,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
  type ComponentDocument,
} from "@nextlyhq/blocks-engine";
import { menuLinksOf, pageOutline } from "@nextlyhq/blocks-react";

import { gatedAsDrawn, gatedAsStored } from "../../conditions/condition-gate";
import { menuLinkCount } from "../../glossary/words";
import { holdsCustomCss } from "../../inspector/custom-css";
import { graphemesOf } from "../../shared/graphemes";
import { storedComponentId } from "../../shared/placement-props";
import { blockLabel, type SavedComponent } from "../add/inserter";

/**
 * A component's title, by the id a placement stores.
 *
 * A placement is one node of the engine's instance type, so its type says only
 * that it IS a placement; the document holds no title. The library is the one
 * holder of a component's title, and the host that read it hands this in.
 *
 * Handed the placement too, a lookup that holds the component's document
 * names a copy nobody renamed by its own first text as well ("Category chip
 * · Excavators"), so eight copies of one component do not read alike.
 */
export type ComponentTitleOf = (
  componentId: string,
  placement?: BlockNode
) => string | undefined;

/** What a placement reads as when nothing names its component. */
export const UNNAMED_COMPONENT = "Component";

/**
 * The title lookup for a library's rows, built once per list.
 *
 * A map rather than a search per row, since the tree asks once for every
 * placement on the page, on every render.
 */
export function componentTitles(
  components: readonly (Pick<SavedComponent, "id" | "title"> &
    Partial<Pick<SavedComponent, "document">>)[]
): ComponentTitleOf {
  const byId = new Map(
    components.map(component => [component.id, component] as const)
  );
  const copyText: CopyTextOf = (componentId, placement) => {
    const component = byId.get(componentId);
    if (component === undefined || component.title.trim() === "") {
      return undefined;
    }
    return firstTextOf(component.document, placement);
  };
  const lookup: ComponentTitleOf = (componentId, placement) => {
    const component = byId.get(componentId);
    if (component === undefined) return undefined;
    const text =
      placement === undefined ? undefined : copyText(componentId, placement);
    return text === undefined
      ? component.title
      : `${component.title.trim()} · ${text}`;
  };
  return Object.assign(lookup, { [COPY_TEXT]: copyText });
}

/** The copy's own text a title lookup appends to a placement's name. */
type CopyTextOf = (
  componentId: string,
  placement: BlockNode
) => string | undefined;

/**
 * The key a {@link componentTitles} lookup carries its own copy-text reader
 * under, so a row knows where the copy's text starts in its name from the
 * value that was appended, not by searching the name for a joint the title
 * may also hold.
 *
 * On the function itself, and keyed in the global symbol registry, so it is
 * found whichever copy of this module made the lookup: the package ships
 * this module in more than one entry, and a host may build the lookup from
 * one entry and hand it to a Layers panel from another.
 */
const COPY_TEXT = Symbol.for("@nextlyhq/builder:component-copy-text");

/** A title lookup that may carry its copy-text reader. */
type CarriesCopyText = ComponentTitleOf & {
  readonly [COPY_TEXT]?: CopyTextOf;
};

/**
 * The copy's own text at the end of a placement's label, when the label is
 * its component's title and that text (see {@link componentTitles}).
 */
function copyTextOf(
  node: BlockNode,
  label: string,
  componentTitle: ComponentTitleOf | undefined
): string | undefined {
  if (componentTitle === undefined || authoredName(node) !== undefined) {
    return undefined;
  }
  if (!isComponentInstance(node)) return undefined;
  const id = storedComponentId(node);
  const text =
    id === ""
      ? undefined
      : (componentTitle as CarriesCopyText)[COPY_TEXT]?.(id, node);
  return text !== undefined && label.endsWith(` · ${text}`) ? text : undefined;
}

/**
 * What a placement shows for its component's first text property: its own
 * value, else the component's, read through the resolver's own answer, so it
 * is the words the page draws. Undefined for a component with no text
 * property, or a blank one.
 */
function firstTextOf(
  document: ComponentDocument | null | undefined,
  placement: BlockNode
): string | undefined {
  if (document === null || document === undefined) return undefined;
  // Kept per placement and component: Layers draws every row on every
  // render, and a placement keeps its identity across unrelated edits.
  let byDocument = FIRST_TEXTS.get(placement);
  if (byDocument === undefined) {
    byDocument = new WeakMap();
    FIRST_TEXTS.set(placement, byDocument);
  }
  if (byDocument.has(document)) return byDocument.get(document);
  const text = readFirstText(document, placement);
  byDocument.set(document, text);
  return text;
}

/** {@link firstTextOf}'s answers, by placement and component document. */
const FIRST_TEXTS = new WeakMap<
  BlockNode,
  WeakMap<ComponentDocument, string | undefined>
>();

/** The longest a copy's own text runs in its name, so the title stays. */
const COPY_TEXT_LONGEST = 40;

function readFirstText(
  document: ComponentDocument,
  placement: BlockNode
): string | undefined {
  const rows = instanceExposure(document, placement).properties;
  const tree = componentTree(document);
  // A text in a block this copy hides is not on the page, so it names nothing.
  const hidden = hiddenInCopy(tree, rows);
  // Nor does a text relayed to a component placed inside this one: what the
  // page draws there is decided by that component's own definition, which
  // this view of the outer one does not read.
  const relayed = (nodeId: string): boolean => {
    const target = tree.byId.get(nodeId);
    return target !== undefined && isComponentInstance(target);
  };
  const first = rows.find(
    row =>
      row.property.type === "text" &&
      !hidden(row.property.nodeId) &&
      !relayed(row.property.nodeId)
  );
  if (first === undefined) return undefined;
  // Two exposures may write the same text; the one the page draws is the
  // one in force there (`shadowedBy`), so its value names the copy.
  const shown =
    first.shadowedBy === undefined
      ? first
      : (rows.find(row => row.property.id === first.shadowedBy) ?? first);
  // A text bound to a field shows the field's words, not its stored ones:
  // bound by this copy's setting, or by the component's own block, which
  // the resolver keeps on the copy.
  const bound =
    [first, shown].some(
      row =>
        placement.bindings?.[settingBindingKey(row.property.id)] !== undefined
    ) ||
    boundInDefinition(tree.byId.get(shown.property.nodeId), shown.property);
  if (bound) return undefined;
  const value = shown.cleared ? undefined : shown.value;
  // Plain words, or the words of one formatted paragraph (a Text's or a
  // Heading's bold, italic and links), each line break a new line.
  return rowWordsOf(oneParagraphLines(value));
}

/**
 * Words as a row's name carries them: one line, as a row is (a text of many
 * lines reads as one, a heading's line break a space, read as the outline
 * reads a heading), and cut short so the name before them stays. Undefined
 * for blank words.
 */
function rowWordsOf(value: string): string | undefined {
  const words = asOneLine(value);
  if (words === "") return undefined;
  // Counted in graphemes, so an emoji is never split at the cut.
  const chars = graphemesOf(words);
  return chars.length <= COPY_TEXT_LONGEST
    ? words
    : `${chars
        .slice(0, COPY_TEXT_LONGEST - 1)
        .join("")
        .trimEnd()}…`;
}

/** A component's blocks by id, and each one's parent. */
interface ComponentTree {
  readonly byId: ReadonlyMap<string, BlockNode>;
  readonly parentOf: ReadonlyMap<string, string>;
}

/**
 * The component's tree as stored, read tolerantly: a stored document reaches
 * the editor unvalidated, so an entry that is not a block with an id, or a
 * slot that is not a list, is skipped, as the resolver skips it, rather than
 * read and thrown on while naming a row.
 */
function componentTree(document: ComponentDocument): ComponentTree {
  const byId = new Map<string, BlockNode>();
  const parentOf = new Map<string, string>();
  const walk = (nodes: unknown, parent?: string): void => {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      if (!isPlainRecord(node) || typeof node.id !== "string") continue;
      const block = node as unknown as BlockNode;
      byId.set(block.id, block);
      if (parent !== undefined) parentOf.set(block.id, parent);
      if (!isPlainRecord(node.slots)) continue;
      for (const inner of Object.values(node.slots)) walk(inner, block.id);
    }
  };
  walk(document.nodes);
  return { byId, parentOf };
}

/**
 * Whether the component's own block binds the prop an exposure writes,
 * under its path or the top of it: the page then draws the field's words.
 */
function boundInDefinition(
  node: BlockNode | undefined,
  property: { readonly propPath?: string }
): boolean {
  const bindings = node?.bindings;
  if (bindings === undefined || typeof property.propPath !== "string") {
    return false;
  }
  const path = property.propPath;
  const top = path.split(".")[0] ?? path;
  return Object.hasOwn(bindings, path) || Object.hasOwn(bindings, top);
}

/**
 * Whether a node of the component is hidden on this copy: it, or a block
 * around it, is withheld as the resolver decides. A visibility setting in
 * force decides its node, whoever set it (the copy, its variant, or the
 * definition, whose own row reports the node's gate): `false` or cleared
 * hides, `true` shows. A node no setting decides is hidden by its own
 * condition gate, which is what the resolver falls back to.
 */
function hiddenInCopy(
  tree: ComponentTree,
  rows: ReturnType<typeof instanceExposure>["properties"]
): (nodeId: string) => boolean {
  const decided = new Map<string, boolean>();
  for (const row of rows) {
    if (row.property.type !== "visibility") continue;
    if (row.shadowedBy !== undefined) continue;
    if (row.cleared || row.value === false) {
      decided.set(row.property.nodeId, false);
    } else if (row.value === true) {
      decided.set(row.property.nodeId, true);
    }
  }
  return nodeId => {
    for (let at: string | undefined = nodeId; at !== undefined; ) {
      const node = tree.byId.get(at);
      const shown =
        decided.get(at) ?? !(node !== undefined && gatedAsDrawn(node));
      if (!shown) return true;
      at = tree.parentOf.get(at);
    }
    return false;
  };
}

/**
 * One block, as a row in the tree.
 *
 * Badges are FACTS about the node rather than switches. `locked` is a boolean
 * the engine defines; the two visibility flags are not, and conflating them
 * into one "hidden" is the mistake this shape exists to prevent — see
 * {@link LayerNode.conditional}.
 */
export interface LayerNode {
  readonly id: string;
  readonly type: string;
  /** The instance name if the author gave one, otherwise the block's name. */
  readonly label: string;
  /**
   * What the block's Layers row reads: its label, except for a block nobody
   * named, which reads its name and its first heading ("Section · How it
   * works") or its place among the blocks of its type beside it ("Section
   * 4"), so rows of one type are told apart. Layers' own: the trail, the
   * toolbar and the messages keep the label. See `rowNameOf`.
   *
   * Always set by {@link layersOf}. Optional because the shape is published
   * and a host may build rows of its own, which predate it: read it through
   * {@link rowNameShown}, which falls back to the label.
   */
  readonly rowLabel?: string;
  /**
   * The name the author gave, when they gave one: what a rename starts from.
   * The label falls back to the type or the component's title, which is not
   * a name the author wrote and must not be stored as one by a rename.
   */
  readonly name?: string;
  /**
   * A copy's own text at the end of its row's name ("Excavators" in
   * "Category chip · Excavators"), a Menu's count of links ("5 links" in
   * "Menu · 5 links"), or the heading a block holds ("How it works" in
   * "Section · How it works"), when the name carries one: where its row cuts
   * the name, so that end stays in view whatever the name before it holds.
   */
  readonly copyText?: string;
  /**
   * The block is a component placement, so its row is marked as one: its label
   * may be the component's title, which would otherwise read as a block's own
   * name.
   */
  readonly component: boolean;
  /** The author has locked this block in Layers. */
  readonly locked: boolean;
  /**
   * The row name of the block locked in Layers that this one sits inside,
   * when it is not locked itself: a lock covers everything inside the block,
   * so the row says it is held and by which block, where the lock is lifted.
   */
  readonly lockedBy?: string;
  /**
   * The block declares conditions, so whether it appears depends on the entry.
   *
   * NOT "hidden". Conditions are predicates over an entry's fields evaluated at
   * render time, so the editor cannot know the answer — showing an eye here
   * would state one. What is knowable, and worth showing, is that this block's
   * presence is conditional at all.
   */
  readonly conditional: boolean;
  /**
   * The block is marked never to be quoted in search snippets, so its row
   * says so in words a screen reader reads.
   */
  readonly notQuoted?: boolean;
  /**
   * The block holds custom CSS of its own, so its row is marked for everyone.
   * Only that it does: the CSS itself is never part of the tree.
   */
  readonly customCss?: true;
  /**
   * The block is hidden at one or more breakpoints.
   *
   * Also not "hidden", for a different reason: visibility is per breakpoint, so
   * a block hidden on mobile is fully present on desktop. A single eye would
   * have to pick one of those to be true about.
   */
  readonly breakpointHidden: boolean;
  /**
   * The block is hidden on the device being edited, which is the device the
   * canvas shows: the row is drawn dimmed with a "Hidden" badge. Only known
   * when the tree was asked for a device.
   */
  readonly hiddenHere?: boolean;
  /**
   * The row name of the block hidden on the device being edited that this
   * one sits inside, when it is not hidden itself: a visitor on that device sees
   * none of what the block holds, so the row says it is hidden with it, and
   * where it is shown again.
   */
  readonly hiddenWith?: string;
  /** The region of its parent this block sits in. */
  readonly slot?: string;
  /**
   * The regions an author tells apart in this block, in order, each with
   * what it is called: a collection list's "Each entry" and "When empty".
   * Absent for a block whose children read as one run.
   */
  readonly slotRows?: readonly SlotRow[];
  readonly children: readonly LayerNode[];
}

/**
 * One region of a block, as Layers draws it between the block and its
 * children. `rowId` is the row's own identity in the tree, chosen so that no
 * block of the document has it: a stored id may be any non-empty string, so
 * no spelling alone could be kept apart from them.
 */
export interface SlotRow {
  readonly slot: string;
  readonly label: string;
  readonly rowId: string;
}

/** A collection list's regions, as Layers names them. */
const LIST_SLOT_ROWS = [
  { slot: "children", label: "Each entry" },
  { slot: "empty", label: "When empty" },
] as const;

/** Every block id in a document, so a region row can take an id none has. */
function documentIds(nodes: readonly BlockNode[]): Set<string> {
  const ids = new Set<string>();
  const stack = [...nodes];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    ids.add(node.id);
    for (const children of Object.values(node.slots ?? {})) {
      if (Array.isArray(children)) stack.push(...children);
    }
  }
  return ids;
}

/**
 * A list's region rows, each with an id no block and no other row has: the
 * readable spelling, counted on until it is free. `taken` holds the
 * document's ids and grows with each row's.
 */
function listSlotRows(parentId: string, taken: Set<string>): SlotRow[] {
  return LIST_SLOT_ROWS.map(row => {
    const spelled = `nx-slot:${row.slot}:${parentId}`;
    let rowId = spelled;
    for (let count = 1; taken.has(rowId); count += 1) {
      rowId = `${spelled}~${String(count)}`;
    }
    taken.add(rowId);
    return { ...row, rowId };
  });
}

/**
 * The device the tree is read for: the site's breakpoints and the one being
 * edited, which decides each row's {@link LayerNode.hiddenHere}.
 */
export interface LayersDevice {
  readonly breakpoints: BreakpointSet | undefined;
  readonly id: string;
}

/** Whether any breakpoint switches this node off. */
function hiddenAtSomeBreakpoint(node: BlockNode): boolean {
  const devices = node.visibility?.devices;
  if (devices === undefined) return false;
  return Object.values(devices).some(visible => visible === false);
}

/**
 * Whether the node's conditions decide who sees it, asked of the engine's
 * own gate, so Layers marks exactly the blocks the page judges: conditions it
 * can't read included, a group with no conditions (which lets everyone
 * through) not.
 */
function hasConditions(node: BlockNode): boolean {
  return gatedAsStored(node);
}

/**
 * The author's own name for a node, when they gave it a non-blank one.
 *
 * Trimmed and an empty result treated as absent: a name of spaces would read
 * as though the author had named the block while giving nothing that
 * distinguishes it from its neighbours.
 *
 * Exported so a second caller needing "does this node carry an authored
 * name" asks this rather than restating the trim-and-blank check — precisely
 * the two-implementations risk this module's own header warns about for the
 * tree it builds from the same field.
 */
export function authoredName(node: BlockNode): string | undefined {
  const named = node.name?.trim();
  return named !== undefined && named !== "" ? named : undefined;
}

/** A Menu's block type, whose row says how many links it holds. */
const MENU_BLOCK = "core/menu";

/**
 * A Menu's count of links, for the end of its row's name ("Menu · 5
 * links"): its top links, as the menu draws them in a row, a link holding a
 * dropdown counting once. Its links are the block's own, not blocks, so the
 * Menu is one row with nothing under it. `undefined` for any other block.
 */
function menuCountOf(node: BlockNode): string | undefined {
  if (node.type !== MENU_BLOCK) return undefined;
  return menuLinkCount(menuLinksOf(node.props?.links).length);
}

/**
 * {@link headingWordsOf}'s answers, by block: a block keeps its identity
 * across edits elsewhere in the page, and each row asks for its own and
 * every block above it asks again.
 */
const HEADING_WORDS = new WeakMap<BlockNode, string | null>();

/**
 * The words of the first heading a block holds, itself included, depth
 * first in the order the page draws them: what tells one band from the
 * next. Undefined when it holds none with words of its own: a heading whose
 * words come from a field draws the entry's, not the template's, and a
 * component placement's blocks are the component's, not the page's.
 */
function headingWordsOf(node: BlockNode): string | undefined {
  const kept = HEADING_WORDS.get(node);
  if (kept !== undefined) return kept ?? undefined;
  const words = readHeadingWords(node);
  HEADING_WORDS.set(node, words ?? null);
  return words;
}

/**
 * The words of the first heading a block draws by itself, not counting the
 * blocks it holds: a Heading's, or the first a Rich text passage writes.
 * Read through the page's outline, the one reading of which headings a
 * page draws, so a row and the outline never disagree about one. Not a
 * block whose words come from a field, which draws the entry's.
 */
function ownHeadingWords(node: BlockNode): string | undefined {
  // A Heading's words are its `text`, a passage's its `content`.
  if (
    node.bindings?.text !== undefined ||
    node.bindings?.content !== undefined
  ) {
    return undefined;
  }
  const [first] = pageOutline([
    { area: "content", nodes: [{ ...node, slots: {} }] },
  ]).headings;
  return first === undefined ? undefined : rowWordsOf(first.text);
}

function readHeadingWords(node: BlockNode): string | undefined {
  const own = ownHeadingWords(node);
  if (own !== undefined) return own;
  if (isComponentInstance(node)) return undefined;
  for (const children of Object.values(node.slots ?? {})) {
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      const words = headingWordsOf(child);
      if (words !== undefined) return words;
    }
  }
  return undefined;
}

/**
 * A block's label, its row's name, and the end of that name that stays in
 * view: a Menu's count of links, a copy's own text, or the heading the
 * block holds.
 *
 * A row of a block nobody named reads its type and its first heading
 * ("Section · How it works"), or, holding none, its type and its place
 * among the blocks of its type beside it ("Section 4"), so five bands are
 * five names. A name the author gave wins, and a component placement reads
 * its component, as {@link layerLabel} says; their rows read their labels.
 */
function rowNameOf(
  node: BlockNode,
  componentTitle: ComponentTitleOf | undefined,
  position: number
): { label: string; rowLabel: string; copyText: string | undefined } {
  const named = layerLabel(node, undefined, componentTitle);
  const count = menuCountOf(node);
  if (count !== undefined) {
    const label = `${named} · ${count}`;
    return { label, rowLabel: label, copyText: count };
  }
  if (authoredName(node) !== undefined || isComponentInstance(node)) {
    return {
      label: named,
      rowLabel: named,
      copyText: copyTextOf(node, named, componentTitle),
    };
  }
  const heading = headingWordsOf(node);
  return heading === undefined
    ? {
        label: named,
        rowLabel: `${named} ${String(position)}`,
        copyText: undefined,
      }
    : { label: named, rowLabel: `${named} · ${heading}`, copyText: heading };
}

/**
 * Each block's place among the blocks of its type in the same region of
 * the same parent, counted from one in the order they are stored.
 */
function positionsOf(
  nodes: readonly BlockNode[],
  slotOf: (child: BlockNode) => string | undefined
): (node: BlockNode) => number {
  const counted = new Map<string, number>();
  const positions = new Map<BlockNode, number>();
  for (const node of nodes) {
    // The region and the type, joined by a character no slot name holds.
    const key = `${slotOf(node) ?? ""}\u0000${node.type}`;
    const position = (counted.get(key) ?? 0) + 1;
    counted.set(key, position);
    positions.set(node, position);
  }
  return node => positions.get(node) ?? 1;
}

/**
 * The name an author reads for one block.
 *
 * An instance name wins, because it is the only part an author wrote. A
 * component placement is then named by its component's title: its type's
 * label, "Component instance", names the engine's mechanism rather than what
 * the author placed. With no title to read (none handed in, a component the
 * library no longer holds, a blank title) it is a "Component".
 */
export function layerLabel(
  node: BlockNode,
  lookup?: Parameters<typeof blockLabel>[1],
  componentTitle?: ComponentTitleOf
): string {
  const named = authoredName(node);
  if (named !== undefined) return named;
  if (isComponentInstance(node)) {
    const id = storedComponentId(node);
    const title = id === "" ? undefined : componentTitle?.(id, node)?.trim();
    return title === undefined || title === "" ? UNNAMED_COMPONENT : title;
  }
  // Forwarded as given, so an absent lookup keeps `blockLabel`'s own default
  // rather than a second statement of it here.
  return blockLabel(node.type, lookup);
}

/**
 * Every block's name in a document, by address, as Layers reads them, kept
 * per tree {@link layersOf} hands out: the canvas asks for a placement's name
 * each time it draws its frame, and a selection can hold many placements, so
 * the tree is read once rather than once per name. A tree built afresh (an
 * edit, another title lookup, a block registered) is read afresh.
 */
const BLOCK_NAMES = new WeakMap<readonly LayerNode[], Map<string, string>>();

/**
 * The name of the block at an address anywhere in the document, as its Layers
 * row reads (see {@link layerLabel}), or `undefined` where the document holds
 * no such block. The canvas tags a selected placement with it, so the page and
 * the tree call one block by one name.
 */
export function blockNameOf(
  document: BlockDocument,
  id: string,
  componentTitle?: ComponentTitleOf
): string | undefined {
  const tree = layersOf(document, componentTitle);
  let names = BLOCK_NAMES.get(tree);
  if (names === undefined) {
    const found = new Map<string, string>();
    const walk = (rows: readonly LayerNode[]): void => {
      for (const row of rows) {
        found.set(row.id, row.label);
        walk(row.children);
      }
    };
    walk(tree);
    names = found;
    BLOCK_NAMES.set(tree, names);
  }
  return names.get(id);
}

/** Which region of `node` each of its children sits in, by the child. */
function slotsOfChildren(
  node: BlockNode
): (child: BlockNode) => string | undefined {
  const by = new Map<BlockNode, string>();
  for (const [slot, children] of Object.entries(node.slots ?? {})) {
    if (!Array.isArray(children)) continue;
    for (const child of children) by.set(child, slot);
  }
  return child => by.get(child);
}

/**
 * The region rows a tree holds, by their row id: the block each stands for
 * and its region. Read from the rows themselves, so a block whose id is
 * spelled like a row's is never taken for one.
 */
export function slotRowsIn(
  tree: readonly LayerNode[]
): ReadonlyMap<string, { readonly parentId: string; readonly slot: string }> {
  const rows = new Map<string, { parentId: string; slot: string }>();
  const stack = [...tree];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    for (const row of node.slotRows ?? []) {
      rows.set(row.rowId, { parentId: node.id, slot: row.slot });
    }
    stack.push(...node.children);
  }
  return rows;
}

/**
 * The regions on the way to a node: each list above it, the region the path
 * goes through, and that region's row. What the panel opens with the
 * node's ancestors, and what a list shows on the canvas so the node is drawn.
 */
export function regionsTo(
  document: BlockDocument,
  id: string | null
): {
  readonly parentId: string;
  readonly slot: string;
  readonly rowId: string;
}[] {
  const path = pathTo(document, id);
  const regions: { parentId: string; slot: string; rowId: string }[] = [];
  for (let index = 1; index < path.length; index += 1) {
    const parent = path[index - 1];
    const slot = path[index]?.slot;
    const row = parent?.slotRows?.find(candidate => candidate.slot === slot);
    if (parent !== undefined && row !== undefined) {
      regions.push({ parentId: parent.id, slot: row.slot, rowId: row.rowId });
    }
  }
  return regions;
}

/**
 * A document's tree with no device, as last built for a title lookup and the
 * registry's definitions, which name its rows. Kept for the untitled tree and
 * for the last titled one, so a lookup made again on every render keeps one.
 */
interface KeptTree {
  readonly titles: ComponentTitleOf | undefined;
  readonly blocks: readonly AnyBlockDefinition[];
  readonly tree: LayerNode[];
}

const KEPT_TREES = new WeakMap<
  BlockDocument,
  { untitled?: KeptTree; titled?: KeptTree }
>();

/** Whether two lists hold the same definitions, in the same order. */
function sameDefinitions(
  one: readonly AnyBlockDefinition[],
  other: readonly AnyBlockDefinition[]
): boolean {
  return (
    one.length === other.length &&
    one.every((definition, index) => definition === other[index])
  );
}

/**
 * The document as a tree of rows.
 *
 * `componentTitle` names component placements; see {@link layerLabel}.
 *
 * Without a device, the tree is built once per document, title lookup and set
 * of registered definitions and handed out again after that: the breadcrumb
 * and the selected block's toolbar and keyboard verbs each ask for the path to
 * the selection on every click, and each path was a whole tree. An edit makes
 * a new document, and a block registered or replaced changes the definitions,
 * so either is built afresh. What is handed out is shared, so no caller may
 * change it.
 */
export function layersOf(
  document: BlockDocument,
  componentTitle?: ComponentTitleOf,
  device?: LayersDevice
): LayerNode[] {
  if (device !== undefined)
    return buildLayers(document, componentTitle, device);
  const blocks = allBlocks();
  const kept = KEPT_TREES.get(document) ?? {};
  const slot = componentTitle === undefined ? "untitled" : "titled";
  const found = kept[slot];
  if (
    found !== undefined &&
    found.titles === componentTitle &&
    sameDefinitions(found.blocks, blocks)
  ) {
    return found.tree;
  }
  const tree = buildLayers(document, componentTitle, undefined);
  KEPT_TREES.set(document, {
    ...kept,
    [slot]: { titles: componentTitle, blocks, tree },
  });
  return tree;
}

/** The tree {@link layersOf} answers with, built from the document. */
function buildLayers(
  document: BlockDocument,
  componentTitle: ComponentTitleOf | undefined,
  device: LayersDevice | undefined
): LayerNode[] {
  // `heldBy` is the nearest locked block above and `hiddenBy` the nearest
  // block hidden on the device, carried down the walk so the tree is read once
  // rather than climbed per row.
  // The ids a region row may not take: every block's, then every row's.
  const taken = documentIds(document.nodes);
  const walk = (
    nodes: readonly BlockNode[],
    heldBy: string | undefined,
    hiddenBy: string | undefined,
    slotOf: (child: BlockNode) => string | undefined = () => undefined
  ): LayerNode[] => {
    const positionOf = positionsOf(nodes, slotOf);
    return nodes.map(node => {
      const slot = slotOf(node);
      const { label, rowLabel, copyText } = rowNameOf(
        node,
        componentTitle,
        positionOf(node)
      );
      const locked = node.locked === true;
      const name = authoredName(node);
      // Asked of the engine's per-device reading, the cascade the published
      // stylesheet is compiled from, so a row says hidden exactly where a
      // visitor on that device sees nothing.
      const hiddenHere =
        device !== undefined &&
        hiddenOnDevice(node.visibility, device.breakpoints, device.id);
      return {
        id: node.id,
        type: node.type,
        label,
        rowLabel,
        ...(name === undefined ? {} : { name }),
        ...(copyText === undefined ? {} : { copyText }),
        component: isComponentInstance(node),
        locked,
        ...(locked || heldBy === undefined ? {} : { lockedBy: heldBy }),
        conditional: hasConditions(node),
        ...(node.nosnippet === true ? { notQuoted: true } : {}),
        // The one answer the inspector's Style line and dot read too.
        ...(holdsCustomCss(node) ? { customCss: true as const } : {}),
        breakpointHidden: hiddenAtSomeBreakpoint(node),
        ...(device === undefined ? {} : { hiddenHere }),
        // Kept on a row hidden itself as well: showing it here shows nothing
        // while the block around it is hidden, so the row offers no eye.
        ...(hiddenBy === undefined ? {} : { hiddenWith: hiddenBy }),
        ...(slot === undefined ? {} : { slot }),
        ...(node.type === COLLECTION_LIST_TYPE
          ? { slotRows: listSlotRows(node.id, taken) }
          : {}),
        // Declaration order across every slot the node holds. `Object.values`
        // preserves insertion order for string keys, which is the order the
        // document was written in — so the tree matches the document rather
        // than an alphabetical rearrangement of its regions. The nearest lock
        // is this block's own when it has one.
        children: walk(
          Object.values(node.slots ?? {}).flat(),
          locked ? rowLabel : heldBy,
          hiddenHere ? rowLabel : hiddenBy,
          slotsOfChildren(node)
        ),
      };
    });
  };

  return walk(document.nodes, undefined, undefined);
}

/**
 * The ancestors of a node, outermost first, ending with the node itself.
 *
 * Empty when nothing is selected or the id is not in the document — which the
 * breadcrumb draws as nothing rather than as a broken trail, and which happens
 * routinely: an undo can remove the selected node while the selection stands.
 */
export function pathTo(
  document: BlockDocument,
  id: string | null,
  componentTitle?: ComponentTitleOf
): LayerNode[] {
  if (id === null) return [];

  const find = (nodes: readonly LayerNode[]): LayerNode[] => {
    for (const node of nodes) {
      if (node.id === id) return [node];
      const below = find(node.children);
      if (below.length > 0) return [node, ...below];
    }
    return [];
  };

  return find(layersOf(document, componentTitle));
}

/**
 * Every ancestor id on the way to a node, excluding the node itself.
 *
 * What the panel must expand for a selection made elsewhere to be visible. A
 * block selected on the canvas inside three collapsed containers is otherwise
 * highlighted in a tree that shows none of it, which reads as the panel
 * ignoring the click.
 */
export function ancestorIds(
  document: BlockDocument,
  id: string | null
): string[] {
  return pathTo(document, id)
    .slice(0, -1)
    .map(node => node.id);
}

/** What a search left standing, and what has to open for it to be visible. */
export interface LayerSearch {
  readonly roots: readonly LayerNode[];
  /** Ids to expand so every match is on screen. */
  readonly expand: readonly string[];
}

/**
 * What a Layers row reads: its row name, or, for a row built without one
 * (a host's own), its label.
 */
export function rowNameShown(node: LayerNode): string {
  return node.rowLabel ?? node.label;
}

/** Whether a row itself answers the query. */
function matches(node: LayerNode, needle: string): boolean {
  // The type as well as the label, because an author who knows a block as
  // `core/heading` — from documentation, or from an agent's output — should not
  // have to guess what it is called in the panel; and the row's own name, the
  // heading it reads included.
  return (
    node.label.toLowerCase().includes(needle) ||
    rowNameShown(node).toLowerCase().includes(needle) ||
    node.type.toLowerCase().includes(needle)
  );
}

/**
 * Narrow the tree to what matches, keeping the ancestors of every match.
 *
 * A match's ancestors are KEPT even when they do not match themselves, because
 * a tree that dropped them would present matches as top-level blocks and lose
 * the one thing this panel exists to show. A matching node keeps its whole
 * subtree, so searching for a container still shows what is inside it.
 *
 * An empty or whitespace-only query returns the tree unchanged rather than
 * nothing — the panel renders with no query, and treating that as "match
 * nothing" would show an empty panel on open.
 */
export function filterLayers(
  roots: readonly LayerNode[],
  query: string
): LayerSearch {
  const needle = query.trim().toLowerCase();
  if (needle === "") return { roots, expand: [] };

  const expand: string[] = [];

  const prune = (nodes: readonly LayerNode[]): LayerNode[] =>
    nodes.flatMap(node => {
      if (matches(node, needle)) {
        // Kept whole. Its descendants are the contents of a thing the author
        // asked for, and hiding them would answer a narrower question than the
        // one they typed.
        return [node];
      }
      const children = prune(node.children);
      if (children.length === 0) return [];
      // Only a node kept BECAUSE of a descendant needs opening; a node that
      // matched is visible where it stands. So does each region the kept
      // children sit in, where the panel draws one.
      expand.push(node.id);
      for (const row of node.slotRows ?? []) {
        if (children.some(child => child.slot === row.slot)) {
          expand.push(row.rowId);
        }
      }
      return [{ ...node, children }];
    });

  return { roots: prune(roots), expand };
}
