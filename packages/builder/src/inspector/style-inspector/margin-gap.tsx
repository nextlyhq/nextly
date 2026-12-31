/**
 * A block's Margin against the gap of the container holding it, for the line
 * under its Margin rows and the number a top margin starts from.
 *
 * In block flow a container spaces its blocks with a top margin on each after
 * the first, so a margin of the block's own OVERRIDES the gap rather than
 * adding to it, as the editor's docs say and the container's gap names the
 * block for ("Heading has its own margin, which overrides this gap"). The
 * block's Margin says the same from its side, naming the gap and its size,
 * and a block the gap reaches offers the gap's size as the number a top
 * margin starts from.
 *
 * Read from the canvas as it is drawn, through the one reading of whose space
 * a block's margin is (`gapReadingOf`), the reading behind the container's
 * line and the canvas's "Gap · from Section" label, so all three answer by
 * one rule.
 *
 * @module margin-gap
 */
import { findNode } from "@nextlyhq/blocks-engine";
import * as React from "react";

import { nodeElement } from "../../canvas/canvas-addressing";
import { gapReadingOf } from "../../canvas/spacing-gap";
import { marginOverridesGapFrom } from "../../glossary/words";
import { layerLabel } from "../../panels/layers/layers";

import { useCanvasReading } from "./gap-overrides";
import { lengthWords } from "./spacing-box";
import type { StyleFieldSurroundings } from "./style-field-surroundings";

/**
 * The gap a block meets: `own` where its own margin overrides it, `gap` where
 * the gap is the block's top margin. `size` is the gap's computed length
 * ("16px"), `undefined` where the canvas shows none to read; `container` is
 * the container's name in the Layers panel.
 */
export interface MarginGap {
  readonly kind: "gap" | "own";
  readonly size: string | undefined;
  readonly container: string;
}

/** Whether two readings say the same thing. */
function sameGap(a: MarginGap | undefined, b: MarginGap | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.kind === b.kind &&
      a.size === b.size &&
      a.container === b.container)
  );
}

/**
 * The gap the edited block meets as the canvas draws it now, or `undefined`
 * where none reaches it: the first block, a container spacing nothing, or
 * one laid out flex or grid, where a margin adds to the gap.
 */
export function useMarginGap(
  surroundings: StyleFieldSurroundings,
  asked: boolean
): MarginGap | undefined {
  const { nodeId, editor } = surroundings;
  return useCanvasReading<MarginGap | undefined>({
    surroundings,
    asked,
    empty: undefined,
    read: root => {
      const element = nodeElement(root, nodeId);
      if (element === null) return undefined;
      const reading = gapReadingOf(element);
      if (reading.kind === "none") return undefined;
      const container = findNode(editor.document.nodes, reading.ownerId);
      if (container === undefined) return undefined;
      return {
        kind: reading.kind,
        size: reading.size,
        container: layerLabel(container),
      };
    },
    // The block's container, whose blocks and marker decide the reading.
    watched: root => nodeElement(root, nodeId)?.parentElement ?? null,
    same: sameGap,
  });
}

/**
 * A computed length as the panel says it: "16 px", rounded to a tenth, as a
 * fluid gap computes to a length no author typed ("23.9937px").
 */
function gapSizeWords(size: string | undefined): string | undefined {
  if (size === undefined) return undefined;
  const match = /^(-?[\d.]+)([a-z%]*)$/i.exec(size.trim());
  if (match === null) return size.trim();
  const rounded = String(Math.round(Number(match[1]) * 10) / 10);
  return lengthWords(`${rounded}${match[2] ?? ""}`);
}

/**
 * The number "Custom…" starts from on a Margin row: on a row writing the
 * block's top where the gap is the block's top margin, the gap's size, as the
 * block sits apart by it; else `inForce`, the value in force the row reads.
 *
 * The gap first: the cascade the panel reads gives a heading's top margin a
 * value in force of its own ("None · H3 defaults"), which the gap outranks on
 * the page, so a top margin started from it would start from a space the
 * block does not have.
 */
export function marginStartingNumber(
  gap: MarginGap | undefined,
  writesTop: boolean,
  inForce: string | undefined
): string | undefined {
  if (!writesTop || gap?.kind !== "gap") return inForce;
  // Said without the space the panel's words put before a unit, as typed.
  return gapSizeWords(gap.size)?.replace(" ", "");
}

/** The line under a block's Margin where its own margin overrides the gap. */
export function MarginGapLine({
  gap,
}: {
  gap: MarginGap | undefined;
}): React.JSX.Element | null {
  if (gap?.kind !== "own") return null;
  return (
    <p className="nx-spacing-group__growth" data-control="margin-gap">
      {marginOverridesGapFrom(gapSizeWords(gap.size), gap.container)}
    </p>
  );
}
