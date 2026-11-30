/**
 * What a style's sample draws: one block of the style's block type per
 * state, each wearing the style.
 *
 * The blocks wear the style's WORKING values, the edits not stored yet
 * included, under a class only the sample uses. The canvas's sheet, copied
 * into the sample's frame for the site's fonts, variables and block
 * defaults, also holds the stored style's rules; under its own name, none
 * of those reach a tile, so a value just reset is gone from the sample at
 * once rather than once the store answers.
 *
 * @module specimen/sample-document
 */

import {
  getBlock,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
  type StyleState,
} from "@nextlyhq/blocks-engine";

/**
 * The id and class name of the style a sample wears: one no site's style is
 * given, since the builder names a site's styles after their labels and
 * never with this prefix.
 */
export const SAMPLE_STYLE_ID = "nx-builder-sample";

/** The id of the block drawn for one state. */
export function sampleNodeId(state: StyleState): string {
  return `${SAMPLE_STYLE_ID}-${state}`;
}

/**
 * The style the sample's blocks wear: the working values, as a look of the
 * block type so it sits where a block style does in the cascade (above the
 * type's defaults, below a shared style). Only what the compile reads is
 * carried: a stored style's star, lock or hidden mark says nothing here.
 */
export function sampleStyle(blockType: string, styles: NodeStyles): NamedClass {
  return {
    id: SAMPLE_STYLE_ID,
    slug: SAMPLE_STYLE_ID,
    orderIndex: 0,
    blockType,
    styles,
  };
}

/**
 * The props a sample block starts with: the type's own example, the one its
 * definition gives for previews, over the props a new block starts with.
 */
function sampleProps(blockType: string): Record<string, unknown> {
  const definition = getBlock(blockType);
  return {
    ...(definition?.defaultProps as Record<string, unknown> | undefined),
    ...(definition?.example.props as Record<string, unknown> | undefined),
  };
}

/**
 * A stand-in block of a type, drawn where no block of the page is behind a
 * preview: the type at its current version, so its props are read as the
 * type now writes them, started from the type's own example.
 *
 * @experimental Settles with the style editors' samples.
 */
export function standInBlock(blockType: string, id: string): BlockNode {
  return {
    id,
    type: blockType,
    version: getBlock(blockType)?.version ?? 1,
    props: sampleProps(blockType),
  };
}

/** One block of the type per state, in the order given. */
export function sampleDocument(
  blockType: string,
  states: readonly StyleState[]
): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: states.map(state => ({
      ...standInBlock(blockType, sampleNodeId(state)),
      classes: [SAMPLE_STYLE_ID],
    })),
  };
}
