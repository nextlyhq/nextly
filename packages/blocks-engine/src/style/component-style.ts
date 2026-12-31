/**
 * A component's block style property: which block styles a block of one type
 * may wear, what a stored value comes to, and the block's classes once a
 * value is worn.
 *
 * A block style is a shared style bound to one block type
 * (`NamedClass.blockType`), worn as a class id in the block's `classes`
 * beside at most one shared style any block may wear. Only the site's style
 * library says which of a block's class ids is its block style, so every
 * answer here is read against it. Composing a page, checking a save and the
 * editor's style tiles all ask this one module, so a copy draws, saves and
 * shows the same style.
 *
 * @module component-style
 * @experimental Settles with the component style property.
 */

import { MAX_CLASSES_PER_NODE } from "../document";
import { isPlainRecord } from "../plain-record";

import {
  isDefaultLook,
  isLook,
  namedClassesRead,
  usableNamedClasses,
  type NamedClass,
} from "./named-class";

/**
 * The value a style property stores for the block's own look: no block style
 * of its type, its shared style kept.
 *
 * @experimental Settles with the component style property.
 */
export const OWN_BLOCK_STYLE = "";

/**
 * The prop path a `style` property stores. A block style is worn in the
 * node's classes, not in one of its props, and the resolver reads only the
 * type of such a property; the envelope still requires a path in the binding
 * grammar, so it holds this one.
 *
 * @experimental Settles with the component style property.
 */
export const STYLE_PROP_PATH = "blockStyle";

/**
 * What a stored style value comes to for a block of one type:
 * - `own`: the block's own look;
 * - `style`: one of the type's block styles, worn by its id;
 * - `missing`: a style the site no longer has (deleted, or never made);
 * - `other-block`: a style the site has, but not one of this type's block
 *   styles (another type's, or a shared style);
 * - `not-a-style`: a value that names no style at all.
 *
 * @experimental Settles with the component style property.
 */
export type StyleValueState =
  | { readonly kind: "own" }
  | { readonly kind: "style"; readonly id: string }
  | { readonly kind: "missing"; readonly id: string }
  | { readonly kind: "other-block"; readonly id: string }
  | { readonly kind: "not-a-style" };

/**
 * What swapping a block's block style does to its classes: nothing, when
 * they would stay as they are; a refusal, when the new list would pass the
 * classes the engine reads per node, so one it wears now would stop being
 * drawn; else the classes to wear. Every block style of its type comes off,
 * then the chosen one goes first (none for the block's own look); its shared
 * style, and anything else it lists, are kept as they are.
 *
 * The one answer the editor's style tiles and a component's style property
 * both give.
 *
 * @experimental Settles with the component style property.
 */
export type BlockStyleSwap =
  | { readonly kind: "unchanged" }
  | { readonly kind: "full" }
  | { readonly kind: "apply"; readonly classes: string[] };

/**
 * {@link BlockStyleSwap} for a block's classes, the ids its type's block
 * styles take, and the chosen style (`null` for the block's own look).
 *
 * @experimental Settles with the component style property.
 */
export function blockStyleSwap(
  classes: readonly string[] | undefined,
  bound: Iterable<string>,
  chosen: string | null
): BlockStyleSwap {
  const current = classes ?? [];
  const off = new Set(bound);
  const kept = current.filter(each => !off.has(each));
  const next = chosen === null ? kept : [chosen, ...kept];
  if (
    next.length === current.length &&
    next.every((each, index) => each === current[index])
  ) {
    return { kind: "unchanged" };
  }
  if (next.length > MAX_CLASSES_PER_NODE) return { kind: "full" };
  return { kind: "apply", classes: next };
}

/**
 * The site's block styles, read once per question: those a compile writes,
 * by type, and every style bound to a type that wearing another takes off.
 *
 * @experimental Settles with the component style property.
 */
export interface BlockStyleIndex {
  /** The block styles a block of the type may wear, in library order. */
  offered(blockType: string): readonly NamedClass[];
  /**
   * Every block style bound to the type, offered or not, in library order:
   * what wearing another takes off, so one a site's style hides now can't
   * come back beside it.
   */
  bound(blockType: string): readonly NamedClass[];
  /** What a stored value comes to for a block of this type. */
  state(blockType: string, value: unknown): StyleValueState;
  /**
   * A block's classes wearing a stored value ({@link blockStyleSwap}).
   * `undefined` when the value doesn't qualify, or when wearing it would
   * pass the classes a node is read for, so the block keeps what it wears.
   */
  wear(
    classes: readonly string[] | undefined,
    blockType: string,
    value: unknown
  ): string[] | undefined;
  /** The block style a block of this type wears among its classes, or `null`. */
  worn(
    classes: readonly string[] | undefined,
    blockType: string
  ): string | null;
  /**
   * Every decision this index makes, as one string: each type's offered and
   * bound styles, and which ids are usable at all. Two libraries with the
   * same signature wear every stored value alike, so a composition made under
   * one holds under the other.
   */
  readonly signature: string;
}

/**
 * The index for one library. A value that is not an array is a site with no
 * styles: every stored id is then `missing`.
 *
 * @experimental Settles with the component style property.
 */
export function blockStyleIndex(library: unknown): BlockStyleIndex {
  const entries: readonly NamedClass[] = Array.isArray(library)
    ? (library as readonly NamedClass[])
    : [];
  const usable = usableNamedClasses(namedClassesRead(entries));
  const offeredByType = new Map<string, NamedClass[]>();
  const usableIds = new Set<string>();
  const shared = new Set<string>();
  for (const cls of usable) {
    usableIds.add(cls.id);
    if (!isLook(cls)) {
      shared.add(cls.id);
      continue;
    }
    const type = cls.blockType as string;
    const list = offeredByType.get(type) ?? [];
    list.push(cls);
    offeredByType.set(type, list);
  }
  // Every look bound to a type, written or not, is what choosing another
  // takes off, so one a site's style hides now can't come back beside it. An
  // id a rendering shared style holds is that style's, never taken off.
  const boundByType = new Map<string, NamedClass[]>();
  for (const entry of entries) {
    if (!isPlainRecord(entry) || !isLook(entry) || isDefaultLook(entry)) {
      continue;
    }
    if (typeof entry.id !== "string" || shared.has(entry.id)) continue;
    const type = entry.blockType as string;
    const list = boundByType.get(type) ?? [];
    list.push(entry);
    boundByType.set(type, list);
  }
  const bound = (blockType: string): readonly NamedClass[] =>
    boundByType.get(blockType) ?? [];

  const offered = (blockType: string): readonly NamedClass[] =>
    offeredByType.get(blockType) ?? [];

  const state = (blockType: string, value: unknown): StyleValueState => {
    if (value === OWN_BLOCK_STYLE) return { kind: "own" };
    if (typeof value !== "string") return { kind: "not-a-style" };
    if (offered(blockType).some(cls => cls.id === value)) {
      return { kind: "style", id: value };
    }
    return usableIds.has(value)
      ? { kind: "other-block", id: value }
      : { kind: "missing", id: value };
  };

  const wear = (
    classes: readonly string[] | undefined,
    blockType: string,
    value: unknown
  ): string[] | undefined => {
    const chosen = state(blockType, value);
    if (chosen.kind !== "own" && chosen.kind !== "style") return undefined;
    const swap = blockStyleSwap(
      classes,
      bound(blockType).map(cls => cls.id),
      chosen.kind === "own" ? null : chosen.id
    );
    // Past the classes a node is read for, one it wears now would stop
    // being drawn: the block keeps the component's style instead.
    if (swap.kind === "full") return undefined;
    return swap.kind === "apply" ? swap.classes : [...(classes ?? [])];
  };

  const worn = (
    classes: readonly string[] | undefined,
    blockType: string
  ): string | null => {
    // Only the references the engine reads: past the per-node cap, a style
    // is listed but never applied. Several listed: the last in library order
    // shows, as the canvas draws it.
    const listed = new Set((classes ?? []).slice(0, MAX_CLASSES_PER_NODE));
    return offered(blockType).findLast(cls => listed.has(cls.id))?.id ?? null;
  };

  const signature = JSON.stringify([
    [...offeredByType].map(([type, list]) => [type, list.map(cls => cls.id)]),
    [...boundByType].map(([type, list]) => [type, list.map(cls => cls.id)]),
    [...usableIds],
  ]);

  return { offered, bound, state, wear, worn, signature };
}

/**
 * Why a write of a stored style value is refused, as a sentence starting
 * with the property's label, or `undefined` for a value a block of the type
 * may wear. One sentence for a placement's value and a variant's, so a page
 * and a component refuse the same value the same way.
 *
 * @experimental Settles with the component style property.
 */
export function styleValueRefusal(
  state: StyleValueState,
  label: string
): string | undefined {
  switch (state.kind) {
    case "own":
    case "style":
      return undefined;
    case "missing":
      return `${label} names a block style this site no longer has. Choose one of the block's styles.`;
    case "other-block":
      return `${label} names a style that isn't one of this block's styles. Choose one of the block's styles.`;
    case "not-a-style":
      return `${label} needs one of its block's styles.`;
  }
}
