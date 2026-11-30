/**
 * Which states a style's sample draws side by side.
 *
 * A block visitors press (a Button) is drawn in every state the State menu
 * offers, since how it answers a pointer, a key and a press is the point of
 * its style. Any other block's style is drawn in Normal, in each state the
 * style sets something for, and in the state being edited, so a Box style
 * shows no row of identical tiles and an author choosing Hover sees the
 * tile their next edit changes.
 *
 * @module specimen/sample-states
 */

import {
  type BreakpointSet,
  getBlock,
  type NodeStyles,
  STYLE_STATES,
  type StyleState,
} from "@nextlyhq/blocks-engine";

import { stateHasOwnValues } from "../styles/style-values";

/**
 * The states the State menu offers for a style: the same list the menu
 * draws its items from, so the sample can never offer a state the menu
 * doesn't, or miss one it does.
 */
function offeredStates(): readonly StyleState[] {
  return STYLE_STATES;
}

/**
 * Whether a block type is one visitors press or use: its definition says
 * its element, at the props a new block starts with, is interactive content
 * (a Button's `<button>`), as the HTML content model calls it.
 */
export function showsEveryState(blockType: string | undefined): boolean {
  if (blockType === undefined) return false;
  const definition = getBlock(blockType);
  const model = definition?.contentModel?.(definition.defaultProps ?? {});
  return model?.is.includes("interactive") === true;
}

export interface SampleStatesInput {
  /** The block type the style is drawn on, absent for a shared style. */
  readonly blockType: string | undefined;
  /** The style's values, including the edits not stored yet. */
  readonly styles: NodeStyles | undefined;
  /** The state the State menu is editing. */
  readonly editing: StyleState;
  /** The site's breakpoints, so a value counts only on a tier it has. */
  readonly breakpoints: BreakpointSet | undefined;
}

/** The states the sample draws, in the State menu's order. */
export function sampleStates({
  blockType,
  styles,
  editing,
  breakpoints,
}: SampleStatesInput): readonly StyleState[] {
  const offered = offeredStates();
  if (showsEveryState(blockType)) return offered;
  return offered.filter(
    state =>
      state === "base" ||
      state === editing ||
      stateHasOwnValues(styles, state, breakpoints)
  );
}
