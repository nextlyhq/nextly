/**
 * A Section's stored padding preset, as the Padding rows read it: the
 * preset is one of the block's own settings (`paddingPreset`), so a side it
 * pads is a value set on the block, with a dot and Reset like any other.
 *
 * What a stored preset means does not change here: the page compile pads
 * the block from the preset's pair of the site's spacing variables, as it
 * always has, and a side the author sets wins over it. Normal is the
 * setting left out, so a Section that never picked one stores nothing.
 *
 * @module section-padding
 */
import {
  BASE_BREAKPOINT,
  PADDING_PRESET_PROP,
  PADDING_PRESETS,
  type BlockNode,
  type PaddingPreset,
  type StyleValue,
} from "@nextlyhq/blocks-engine";

import { chainedStyleOp } from "../../canvas/columns-layout";
import type { BuilderOp } from "../../op-vocabulary";

/** The preset a node stores, or `undefined` for none (Normal). */
export function storedPreset(node: BlockNode): PaddingPreset | undefined {
  const stored = node.props[PADDING_PRESET_PROP];
  return stored === "compact" || stored === "roomy" ? stored : undefined;
}

/** The variable a preset pads one side from: above and below, or beside. */
export function presetToken(
  preset: PaddingPreset,
  blockSide: boolean
): StyleValue {
  return { $token: PADDING_PRESETS[preset][blockSide ? "blocks" : "sides"] };
}

/**
 * The one op a Reset of sides the preset pads makes: the preset taken out,
 * and each side it still pads elsewhere (`kept`, outside the row being
 * reset) given the preset's variable as its own, so those sides draw as
 * they did. One op, so one undo brings the preset back whole. `null` for a
 * node that stores no preset.
 */
export function planPresetReset(
  node: BlockNode,
  kept: readonly (readonly string[])[]
): BuilderOp | null {
  const preset = storedPreset(node);
  if (preset === undefined) return null;
  const { [PADDING_PRESET_PROP]: _preset, ...props } = node.props;
  const styled = chainedStyleOp(
    node,
    kept.map(path => ({
      address: {
        state: "base",
        breakpoint: BASE_BREAKPOINT,
        property: "padding",
        path,
      },
      value: presetToken(preset, (path[0] ?? "").startsWith("block")),
    }))
  );
  if (styled?.kind === "update" && styled.patch !== undefined) {
    return {
      ...styled,
      patch: { ...styled.patch, props },
    };
  }
  return { kind: "update", id: node.id, patch: { props } };
}
