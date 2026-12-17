"use client";

/**
 * The fields a block adds to its own Style sections: its shortcuts, and the
 * presets drawn over a section.
 *
 * @module style-block-shortcuts
 */
import { findNode, type StyleValue } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { useCanvasTokenMode } from "../../canvas/prefers-dark";
import {
  planSpacerHeight,
  reachingBeneath,
  SPACER_BLOCK,
} from "../../styles/block-shortcuts";
import type { StyleControl } from "../../styles/style-controls";
import { FieldRow } from "../field-row";
import { SegmentChoices } from "../segment-choices";

import {
  BlockShortcutsControl,
  FullScreenToggle,
} from "./block-shortcuts-field";
import {
  identityOfKey,
  NONE,
  offeredPreset,
  presetKey,
  presetLabels,
  spacingPresets,
} from "./spacing-presets";
import {
  StyleTargetContext,
  TokenPrefixContext,
  type StyleFieldSurroundings,
} from "./style-field-surroundings";

/**
 * A Button's Size and Full width, and an Icon's Size, at the top of its Size
 * section. Only for the block itself: a shared style's values are not the
 * block's to size.
 */
export function BlockShortcutsFields({
  surroundings,
}: {
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element | null {
  const target = React.useContext(StyleTargetContext);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  if (target.kind !== "block") return null;
  return (
    <BlockShortcutsControl
      {...shortcutWhere(surroundings, tokenPrefix)}
      surroundings={surroundings}
    />
  );
}

/** A Section's Full screen, over the Min height field it presets. */
export function BlockPresetsOver({
  surroundings,
}: {
  surroundings: StyleFieldSurroundings;
}): React.JSX.Element | null {
  const target = React.useContext(StyleTargetContext);
  const tokenPrefix = React.useContext(TokenPrefixContext);
  if (target.kind !== "block") return null;
  return <FullScreenToggle {...shortcutWhere(surroundings, tokenPrefix)} />;
}

/**
 * Where a shortcut writes, and what reaches it from elsewhere: the value the
 * panel's own provenance reports as inherited, the one ranking of the trace.
 */
function shortcutWhere(
  surroundings: StyleFieldSurroundings,
  tokenPrefix: string
) {
  return {
    editor: surroundings.editor,
    nodeId: surroundings.nodeId,
    state: surroundings.state,
    breakpoint: surroundings.breakpoint,
    tokenPrefix,
    reaching: reachingBeneath(cssProperty =>
      surroundings.provenanceOf({
        kind: "cssValue",
        cssProperty,
        tokenKinds: [],
      })
    ),
  };
}

/**
 * A Spacer's Height presets, over its Height field: the site's spacing
 * variables, smallest first, as a spacing side's popover offers them, so a
 * space between blocks is chosen from the same scale as a padding or a gap.
 * Only for the block itself. Held, as the section's other fields are, by the
 * fieldset a locked block's section is drawn in.
 */
export function SpacerHeightPresets({
  surroundings,
  control,
  stored,
}: {
  surroundings: StyleFieldSurroundings;
  /** The Height field's control, whose variables the presets are. */
  control: StyleControl | undefined;
  /** The height stored at the edited state and device. */
  stored: StyleValue | undefined;
}): React.JSX.Element | null {
  const target = React.useContext(StyleTargetContext);
  const mode = useCanvasTokenMode();
  const id = React.useId();
  const { editor, nodeId, state, breakpoint, tokens } = surroundings;
  const node = findNode(editor.document.nodes, nodeId);
  if (target.kind !== "block" || node?.type !== SPACER_BLOCK) return null;
  if (control === undefined) return null;
  const presets = spacingPresets(control, tokens, mode);
  if (presets.length === 0) return null;
  const at = { state, breakpoint };
  const held = offeredPreset(stored, presets);
  return (
    // Labelled above: the site's spacing as chips that wrap across the row.
    <FieldRow
      type="above"
      className="nx-block-shortcuts nx-spacer-presets"
      data-control="spacer-height"
      label="Presets"
      labelId={`${id}-presets`}
    >
      <SegmentChoices
        options={presets.map(preset => presetKey(preset.identity))}
        // A zero height is no preset here (there is no None to mark), so
        // it marks none and the first preset keeps the group's Tab stop.
        on={held === NONE ? undefined : held}
        labels={presetLabels(presets)}
        labelId={`${id}-presets`}
        onChoose={choice => {
          const identity = identityOfKey(choice);
          if (identity === undefined) return;
          const op = planSpacerHeight(node, identity, at);
          if (op !== null) editor.apply(op);
        }}
      />
    </FieldRow>
  );
}
