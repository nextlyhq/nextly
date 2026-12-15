/**
 * What a block starts as when it is placed: the props the Add panel places it
 * with, under its own name and under each of its insert presets. The one
 * answer for the inserter that places a block, for anything that must tell an
 * author's own values from a block's starting ones, and for the server that
 * judges what placing a block changes.
 *
 * @module block-insertion
 */
import type { AnyBlockDefinition } from "./block";
import { isInlineItemsProp } from "./inline-items";

/**
 * What placing a block reads of its definition: its defaults, its example,
 * its insert presets and its props' declarations. Each optional, so a reader
 * handed only part of a definition (a slot-defaults view) is answered from
 * what it has.
 */
export interface PlacedBlockDefinition {
  readonly defaultProps?: object;
  readonly example?: { readonly props?: object };
  readonly editor?: AnyBlockDefinition["editor"];
  readonly props?: AnyBlockDefinition["props"];
}

/**
 * The props a block is placed with: its defaults, overlaid by its example,
 * except a prop that names a placeholder, which starts empty.
 *
 * The one answer for "what a block starts as", for the inserter that places
 * it and for anything that must tell an author's own values from a block's
 * starting ones (Getting started's "Write something"). Spread, so the caller
 * owns its copy and cannot reach back into the definition.
 */
export function insertionProps(
  definition: PlacedBlockDefinition
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    ...(definition.defaultProps ?? {}),
  };
  const placed: Record<string, unknown> = {
    ...defaults,
    ...(definition.example?.props ?? {}),
  };
  // A prop that names a placeholder starts empty, its placeholder drawn in
  // its place on the canvas: the example's words for it would otherwise be
  // saved as the author's own. A list of words starts with one empty item,
  // so there is a line to type into.
  for (const [name, schema] of Object.entries(definition.props ?? {})) {
    if (typeof schema?.placeholder !== "string") continue;
    if (isInlineItemsProp(schema)) placed[name] = [""];
    else if (Object.hasOwn(defaults, name)) placed[name] = defaults[name];
    else delete placed[name];
  }
  return placed;
}

/**
 * A block's insert presets: its variations that are neither a look (one with
 * styles, picked for a block already on the page) nor the block's own named
 * look (`isDefault`). The one reading both the Add panel and the props a block
 * could have been placed with take, so the two can't disagree.
 */
export function insertVariations(
  editor: AnyBlockDefinition["editor"]
): NonNullable<NonNullable<AnyBlockDefinition["editor"]>["variations"]> {
  return (editor?.variations ?? []).filter(
    variation => variation.styles === undefined && variation.isDefault !== true
  );
}

/** The props a block is placed with under one of its variations. */
export function variationProps(
  base: Record<string, unknown>,
  variation: { readonly props?: object }
): Record<string, unknown> {
  return { ...base, ...(variation.props ?? {}) };
}

/**
 * Every set of props a block can be placed with: its own, then each
 * variation's. The candidates the inserter offers, for anything that must
 * tell an author's values from ones a block was placed with.
 */
export function insertionPropSets(
  definition: PlacedBlockDefinition
): Record<string, unknown>[] {
  const base = insertionProps(definition);
  return [
    base,
    ...insertVariations(definition.editor).map(variation =>
      variationProps(base, variation)
    ),
  ];
}
