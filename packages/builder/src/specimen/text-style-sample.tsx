"use client";

/**
 * A text style drawn at one device's width: a Text block wearing the style,
 * through the renderer a page is drawn with, in a sample frame laid out at
 * that device's width, so the site's rules for that device (a size of the
 * device's own, a fluid size at that width) apply as they do on the page.
 *
 * Compiled from the canvas's own render inputs with the style's WORKING
 * values in place of its stored ones (`sampleInputs`), so it changes as a
 * value is typed, before the store answers. One per device: a text style's
 * editor draws Desktop, Tablet and Mobile with it, and the style guide its
 * columns.
 *
 * @module specimen/text-style-sample
 */

import {
  resolveTokenPrefix,
  toOneParagraph,
  tokenCustomProperty,
  type BlockDocument,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { PageRenderer } from "@nextlyhq/blocks-react";
import * as React from "react";

import { useCanvasMode } from "./canvas-mirror";
import {
  sampleInputs,
  standInBlock,
  type SampleEdit,
  type SampleRender,
} from "./sample-document";
import { SampleFrame } from "./sample-frame";
import { sampleContext } from "./style-sample";

/** The block a text style is drawn on. */
const TEXT_BLOCK = "core/text";

/** The words a text style's sample shows, as Design's text style rows do. */
export const TEXT_STYLE_SAMPLE_TEXT = "The quick survey";

export interface TextStyleSampleProps {
  /** The frame's accessible name: "Eyebrow on Mobile". */
  readonly name: string;
  /** The text style's id in the site's library. */
  readonly id: string;
  /** Its values, the edits not stored yet included. */
  readonly styles: NodeStyles;
  /** The device's width, in px; absent, the canvas frame's. */
  readonly width: number | undefined;
  /** The canvas's render inputs, which the sample compiles from. */
  readonly inputs: SampleRender;
  /** The canvas root, whose frame the sample is drawn like. */
  readonly canvasRoot?: HTMLElement | null | undefined;
}

/** The id of the block the sample draws. */
const SAMPLE_NODE = "nx-builder-text-sample";

/** One Text block wearing the style, holding the sample's words. */
function textSampleDocument(id: string): BlockDocument {
  const block = standInBlock(TEXT_BLOCK, SAMPLE_NODE);
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        ...block,
        props: {
          ...block.props,
          text: toOneParagraph(TEXT_STYLE_SAMPLE_TEXT).value,
        },
        classes: [id],
      },
    ],
  };
}

/**
 * The sample's own rules inside its frame: the line on the site's ground in
 * the site's ink (the variables the canvas's page surface reads), kept to
 * one line and cut at the panel's edge rather than wrapped, so each
 * device's line is as tall as its text.
 */
function textSampleSheet(tokenPrefix: string | undefined): string {
  const { prefix } = resolveTokenPrefix(tokenPrefix);
  const ground = `var(${tokenCustomProperty("color.background", prefix)}, Canvas)`;
  const ink = `var(${tokenCustomProperty("color.text", prefix)}, CanvasText)`;
  return `
.nx-text-sample {
  padding: 6px 8px; box-sizing: border-box; overflow: hidden;
  white-space: nowrap; pointer-events: none;
  background: ${ground}; color: ${ink};
}
`;
}

/** The prefix the site's variables are written under, as its sheet says. */
function tokenPrefixOf(inputs: SampleRender): string | undefined {
  const { siteStyles } = inputs;
  if (siteStyles === false) return undefined;
  return siteStyles.tokens?.prefix ?? siteStyles.tokenPrefix;
}

export function TextStyleSample({
  name,
  id,
  styles,
  width,
  inputs,
  canvasRoot,
}: TextStyleSampleProps): React.JSX.Element {
  const mode = useCanvasMode(canvasRoot);
  const { siteStyles, render } = inputs;
  // The canvas's inputs with the working values, compiled once per change.
  const working = React.useMemo(() => {
    const edit: SampleEdit = { id, blockType: TEXT_BLOCK, own: false, styles };
    return sampleInputs({ siteStyles, render }, edit);
  }, [siteStyles, render, id, styles]);
  const document = React.useMemo(() => textSampleDocument(id), [id]);
  const tokenPrefix = tokenPrefixOf(inputs);
  return (
    <SampleFrame
      title={name}
      canvasRoot={canvasRoot}
      mode={mode}
      accent={undefined}
      tokenPrefix={tokenPrefix}
      viewportWidth={width}
    >
      <style>{textSampleSheet(tokenPrefix)}</style>
      {/* Looked at, never used: no pointer, key or reader reaches it. */}
      <div className="nx-text-sample" inert>
        <PageRenderer
          {...working.render}
          document={document}
          siteStyles={working.siteStyles}
          context={sampleContext(render?.context)}
          nodeAttribute
        />
      </div>
    </SampleFrame>
  );
}
