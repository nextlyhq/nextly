/**
 * A Section's padding steps: None, Compact, Normal and Roomy, each a pair of
 * the site's section spacing variables, one for above and below the content
 * and one for beside it. Picked in a Padding row, a step is written to the
 * row's sides as its variable, as any spacing value set from a variable is.
 *
 * A Section may also store a step as its own setting (`paddingPreset`),
 * which the page compile draws as a default of that one block. Nothing here
 * writes the setting; a stored one reads as set on the block, and Reset
 * releases it in one op.
 *
 * @module section-padding
 */
import {
  PADDING_PRESET_PROP,
  PADDING_PRESETS,
  type BlockNode,
} from "@nextlyhq/blocks-engine";

import { SPACING_ROW_WORDS } from "../../glossary/editor-words";
import type { BuilderOp } from "../../op-vocabulary";
import type { LogicalSide } from "../../styles/style-sides";

/** Which of a Section's variable pairs a side reads: above and below, or beside. */
export type SectionAxis = keyof (typeof PADDING_PRESETS)["compact"];

/** One of a Section's named padding steps. */
export interface SectionStep {
  readonly key: "none" | "compact" | "normal" | "roomy";
  readonly label: string;
  /** The variable each axis reads, or none for None, which writes a zero. */
  readonly tokens: Readonly<Record<SectionAxis, string>> | undefined;
}

/**
 * The steps, in the order they are listed. Normal's pair is the Section's own
 * default padding, which every Section reads while nothing is set.
 */
export const SECTION_STEPS: readonly SectionStep[] = [
  { key: "none", label: SPACING_ROW_WORDS.none, tokens: undefined },
  {
    key: "compact",
    label: SPACING_ROW_WORDS.compact,
    tokens: PADDING_PRESETS.compact,
  },
  {
    key: "normal",
    label: SPACING_ROW_WORDS.normal,
    tokens: { blocks: "space.section-y", sides: "space.gutter" },
  },
  {
    key: "roomy",
    label: SPACING_ROW_WORDS.roomy,
    tokens: PADDING_PRESETS.roomy,
  },
];

/** The axis a logical side reads its Section variable on. */
export function sectionAxisOf(side: LogicalSide): SectionAxis {
  return side.startsWith("block") ? "blocks" : "sides";
}

/** The step a Section variable stands for on an axis, if it is one. */
export function sectionStepOf(
  identity: string,
  axis: SectionAxis
): SectionStep | undefined {
  return SECTION_STEPS.find(step => step.tokens?.[axis] === identity);
}

/** The step a Section stores as its own setting: Compact or Roomy, else none. */
export function heldPreset(
  node: BlockNode
): keyof typeof PADDING_PRESETS | undefined {
  const stored = node.props[PADDING_PRESET_PROP];
  return stored === "compact" || stored === "roomy" ? stored : undefined;
}

/**
 * The one op that releases a Section's stored step: the setting taken out,
 * so its padding is the site's default again on every device, the sides
 * the block or a style sets for itself untouched. One setting for both
 * rows, so both read the site's default after. `null` where the Section
 * stores no step.
 */
export function planPresetRelease(node: BlockNode): BuilderOp | null {
  if (heldPreset(node) === undefined) return null;
  const { [PADDING_PRESET_PROP]: _released, ...props } = node.props;
  return { kind: "update", id: node.id, patch: { props } };
}
