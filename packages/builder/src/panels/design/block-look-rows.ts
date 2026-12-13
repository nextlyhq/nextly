/**
 * The site's looks as the Design panel lists them: one group per block type,
 * the block's own look first, then the looks its blocks can wear.
 *
 * Read from the same views the compiler reads, so a row is listed exactly
 * when its look takes effect: an own look as the engine reads it for its
 * type's base (`ownLooksRead`), and a worn look as the library renders it
 * (`sharedStyleRows`, which reads `usableSiteClasses`).
 *
 * @module block-look-rows
 * @experimental Settles with the Design panel's Block looks group.
 */

import {
  blockDefaultsOf,
  getBlock,
  overlaidStyles,
  ownLooksRead,
  starredLooksOf,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";

import {
  BLOCK_STYLE_WORDS,
  ownStyleUseWords,
} from "../../styles/block-style-actions";
import { usableSiteClasses } from "../../styles/class-library";
import {
  sharedStyleName,
  sharedStyleReachSentence,
  sharedStyleRows,
  type BlocksOnThisPage,
  type SharedStyleReach,
  type SharedStyleRow,
} from "../../styles/shared-style-library";

/**
 * Which look is meant: its id and its block type together. Two block types'
 * own looks may share an id, since an own look claims none, so the type is
 * what tells them apart.
 */
export interface LookKey {
  readonly id: string;
  readonly blockType: string;
}

/**
 * The block type a key names for a shared style, which no block type owns:
 * opened from Design's Shared styles, it is edited as a look is.
 *
 * @experimental Settles with the style editors' samples.
 */
export const SHARED_LOOK_TYPE = "";

/** Whether a look, or a key, names a shared style rather than a block style. */
export function isSharedLook(look: Pick<LookKey, "blockType">): boolean {
  return look.blockType === SHARED_LOOK_TYPE;
}

/** Whether a row is the look a key names. */
export function sameLook(
  row: LookKey,
  key: LookKey | null | undefined
): boolean {
  return (
    key !== null &&
    key !== undefined &&
    row.id === key.id &&
    row.blockType === key.blockType
  );
}

/**
 * A look's key as one string, for a map keyed by look: its block type and id
 * together, as {@link sameLook} compares them. JSON, since an id is any
 * string and no separator could be told apart from one.
 */
export function lookKeyOf(look: LookKey): string {
  return JSON.stringify([look.blockType, look.id]);
}

/** One look as the Design panel lists it. */
export interface BlockLookRow extends SharedStyleRow {
  /** The block type the look belongs to. */
  readonly blockType: string;
  /**
   * The block's own look: its styles are the site's edits to the type's
   * base, it is never a class, so its class name is empty and it has no
   * usage count of its own.
   */
  readonly own: boolean;
  /**
   * Another entry in the library carries the own look's id, whether another
   * type's own look, a worn look or a shared style, so a write by id would
   * reach both: the look is shown, and held from editing. Always false for a
   * worn look.
   */
  readonly sharedId: boolean;
  /**
   * The look carries ★: the one a block of its type has until another is
   * picked. The worn look the compiler reads as starred, or the block's own
   * look while no worn look of its type is.
   */
  readonly starred: boolean;
  /** Hidden from the block panel's tiles; a block already wearing it keeps it. */
  readonly hidden: boolean;
}

/** One block type's looks, its own look first. */
export interface BlockLookGroup {
  readonly blockType: string;
  readonly rows: readonly BlockLookRow[];
}

/**
 * Every block type's looks, in the order their first look sits in the
 * library, each type's own look first and then its worn looks in the order
 * that decides precedence. A type with only an own look is still listed,
 * since its own look is still the site's to edit.
 */
export function blockLookGroups(
  library: readonly NamedClass[],
  suppliedIds: ReadonlySet<string>
): BlockLookGroup[] {
  const ownRead = ownLooksRead(library);
  const shared = idsHeldTwice(library);
  // Which look of each type carries ★, as the compiler reads it.
  const starred = starredLooksOf(usableSiteClasses(library));
  const own = new Map(
    ownRead.map(entry => [
      entry.blockType as string,
      ownRow(entry, suppliedIds, {
        sharedId: shared.has(entry.id),
        starred: !starred.has(entry.blockType as string),
      }),
    ])
  );
  // The entries the rows are read from, as the compiler keeps them: the
  // first usable one of an id, so a row's type and marks are its own.
  const entryOf = new Map<string, NamedClass>();
  for (const entry of usableSiteClasses(library)) {
    if (!entryOf.has(entry.id)) entryOf.set(entry.id, entry);
  }
  const worn = new Map<string, BlockLookRow[]>();
  for (const row of sharedStyleRows(library, suppliedIds)) {
    const entry = entryOf.get(row.id);
    const blockType = entry?.blockType;
    if (row.look !== true || blockType === undefined) continue;
    worn.set(blockType, [
      ...(worn.get(blockType) ?? []),
      {
        ...row,
        blockType,
        own: false,
        sharedId: false,
        starred: starred.get(blockType)?.id === row.id,
        hidden: entry?.hidden === true,
      },
    ]);
  }
  const types: string[] = [];
  for (const entry of library) {
    const type = (entry as { blockType?: unknown } | null)?.blockType;
    if (typeof type !== "string" || types.includes(type)) continue;
    if (own.has(type) || worn.has(type)) types.push(type);
  }
  return types.map(blockType => {
    const first = own.get(blockType);
    return {
      blockType,
      rows: [
        ...(first === undefined ? [] : [first]),
        ...(worn.get(blockType) ?? []),
      ],
    };
  });
}

/**
 * The ids more than one library entry carries, whatever each entry is: a
 * write to the site's classes by id would reach every one of them.
 */
function idsHeldTwice(library: readonly NamedClass[]): Set<string> {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const entry of library) {
    // Stored data: an entry may be malformed, and one with no id shares none.
    const id = (entry as { id?: unknown } | null)?.id;
    if (typeof id !== "string") continue;
    if (seen.has(id)) twice.add(id);
    seen.add(id);
  }
  return twice;
}

/** An own look as a row: no class selects it, so its class name is empty. */
function ownRow(
  entry: NamedClass,
  suppliedIds: ReadonlySet<string>,
  marks: { readonly sharedId: boolean; readonly starred: boolean }
): BlockLookRow {
  return {
    id: entry.id,
    name: sharedStyleName(entry),
    slug: entry.slug,
    className: "",
    locked: entry.locked === true,
    inCode: suppliedIds.has(entry.id),
    look: true,
    styles: entry.styles,
    blockType: entry.blockType as string,
    own: true,
    sharedId: marks.sharedId,
    starred: marks.starred,
    // Never hidden: it is what a block of its type is with no look picked.
    hidden: false,
  };
}

/**
 * A block type's base as the site draws it: the block's own base styles with
 * the site's edits to its own look laid over. Every look's specimen of that
 * type is drawn on it, as the canvas draws the blocks.
 */
export function siteBaseOf(
  library: readonly NamedClass[] | undefined,
  blockType: string
): NodeStyles | undefined {
  const base = getBlock(blockType)?.baseStyles;
  const edit = blockDefaultsOf(library ?? [])[blockType];
  return edit === undefined ? base : overlaidStyles(base, edit);
}

/** Who an edit to a look reaches, in the words the editing bar shows. */
export function lookReachWords(
  row: Pick<BlockLookRow, "own">,
  blockTitle: string
): string {
  // A block's own look is the base every other look of the type is laid on,
  // so an edit to it reaches every block of the type.
  return row.own ? `every ${blockTitle}` : `every ${blockTitle} that wears it`;
}

/**
 * What the shared styles' reach sentence says when nothing is found: on a
 * site counted in full, and on one not counted yet. A block style's card
 * says these in shorter words; its test pins them to the sentence's own.
 */
const NONE_FOUND = "Not used anywhere";
const NONE_COUNTED = "No uses counted yet";

/**
 * How widely a block style is used, in one line, as its card's tooltip and
 * the top of its ⋯ menu say it: "Used on 6 blocks on 2 pages", "Not used"
 * or "Not counted yet". Read from the shared styles' reach sentence, so a
 * card and a shared style count the same blocks. A block's own style is
 * worn by no class, so no count holds it: it says what it reaches instead.
 */
export function blockStyleUseLine(
  row: Pick<BlockLookRow, "own">,
  blocks: BlocksOnThisPage | undefined,
  reach: SharedStyleReach | undefined,
  blockTitle: string
): string {
  if (row.own) return ownStyleUseWords(blockTitle);
  // Before the site has answered, the sentence is empty or still counting.
  if (reach === undefined) return BLOCK_STYLE_WORDS.notCounted;
  const sentence = sharedStyleReachSentence(blocks, reach);
  if (sentence === NONE_FOUND) return BLOCK_STYLE_WORDS.notUsed;
  if (sentence === NONE_COUNTED) return BLOCK_STYLE_WORDS.notCounted;
  return sentence;
}
