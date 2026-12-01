"use client";

/**
 * A style editor's sample: the style drawn on a real block, through the
 * renderer a page is drawn with, once per state side by side, under a
 * header naming the device and the page's mode it is drawn at.
 *
 * A pointer, a key or a press can't be forced on a block, so each tile's
 * block carries the class the builder's sheets give every state rule beside
 * its pseudo-class (`previewStateClass`), as the canvas does for the block
 * being edited. The canvas's sheet and the sample's are both compiled with
 * those classes, and neither reaches a published page.
 *
 * The sample wears the style's working values, so it changes as a value is
 * typed, before the store answers. The tile of the state being edited is
 * outlined and marked current.
 *
 * @module specimen/style-sample
 */

import {
  BASE_BREAKPOINT,
  type BreakpointId,
  type BreakpointSet,
  type NodeStyles,
  previewStateClass,
  statePropagatesToAncestors,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import {
  createStandaloneContext,
  NODE_ID_ATTRIBUTE,
  PageRenderer,
} from "@nextlyhq/blocks-react";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import { STYLE_SAMPLE_WORDS } from "../editor-words";
import { stateLabel } from "../inspector/style-inspector/state-switcher";
import { deviceOptions, tierIcon } from "../shell/breakpoint-switcher";

import { useCanvasMode } from "./canvas-mirror";
import { sampleDocument, sampleNodeId, sampleStyle } from "./sample-document";
import { SampleFrame } from "./sample-frame";
import { sampleStates } from "./sample-states";

export interface StyleSampleProps {
  /** The style's name: "Outline". */
  readonly name: string;
  /** The block type the style is drawn on. */
  readonly blockType: string;
  /** The style's values, the edits not stored yet included. */
  readonly styles: NodeStyles;
  /** The state the State menu is editing, whose tile is outlined. */
  readonly state: StyleState;
  /** The site's breakpoints, which the sample compiles under. */
  readonly breakpoints: BreakpointSet | undefined;
  /** The device being edited. */
  readonly breakpoint: BreakpointId | undefined;
  /** The device's name, as the top bar's switcher names it. */
  readonly device: string;
  /** The prefix the site's variables are written under. */
  readonly tokenPrefix?: string | undefined;
  /** The canvas root, whose frame the sample is drawn like. */
  readonly canvasRoot?: HTMLElement | null | undefined;
}

/** The sample's accessible name. */
function sampleName(name: string): string {
  return `Sample of ${name} in each state`;
}

/** The glyph for the device being edited, as the top bar draws it. */
function deviceIcon(
  breakpoints: BreakpointSet | undefined,
  breakpoint: BreakpointId | undefined
): React.ComponentType<{ className?: string }> {
  const id = breakpoint ?? BASE_BREAKPOINT;
  const bound =
    id === BASE_BREAKPOINT
      ? undefined
      : deviceOptions(breakpoints).find(option => option.id === id)?.preview;
  return tierIcon(bound);
}

/**
 * The editor's accent, read off the element the sample is drawn under, for
 * the tile outline inside the frame, where the editor's tokens don't reach.
 * Read once, and again when the editor's theme changes, which the editor
 * states on its root's class.
 */
function useAccent(element: HTMLElement | null): string | undefined {
  const [accent, setAccent] = React.useState<string | undefined>(undefined);
  useIsomorphicLayoutEffect(() => {
    if (element === null) return;
    const view = element.ownerDocument.defaultView;
    const read = (): void => {
      const value = view
        ?.getComputedStyle(element)
        .getPropertyValue("--nx-builder-accent")
        .trim();
      setAccent(value === undefined || value === "" ? undefined : value);
    };
    read();
    if (view?.MutationObserver === undefined) return;
    const observer = new view.MutationObserver(read);
    observer.observe(element.ownerDocument.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => observer.disconnect();
  }, [element]);
  return accent;
}

/**
 * Puts the state's class on the tile's block, and on the elements between
 * it and the tile where the state reaches an ancestor (as `:hover` does),
 * again whenever the renderer redraws the block.
 */
function useForcedState(tile: HTMLElement | null, state: StyleState): void {
  useIsomorphicLayoutEffect(() => {
    if (tile === null || state === "base") return;
    const marker = previewStateClass(state);
    const mark = (): void => {
      const block = tile.querySelector(
        `[${NODE_ID_ATTRIBUTE}="${sampleNodeId(state)}"]`
      );
      if (block === null) return;
      for (
        let element: Element | null = block;
        element !== null && element !== tile;
        element = element.parentElement
      ) {
        if (!element.classList.contains(marker)) element.classList.add(marker);
        if (!statePropagatesToAncestors(state)) break;
      }
    };
    mark();
    const view = tile.ownerDocument.defaultView;
    if (view?.MutationObserver === undefined) return;
    const observer = new view.MutationObserver(mark);
    observer.observe(tile, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, [tile, state]);
}

/**
 * What the sample's blocks are drawn with: the editor's diagnostics on, as
 * on the canvas, so a block with nothing to show yet (an Image with no
 * picture) draws the box the canvas draws for it rather than nothing.
 */
const SAMPLE_CONTEXT = createStandaloneContext({ diagnostics: true });

/** One state's tile: the block in that state, and the state's name. */
function SampleTile({
  name,
  blockType,
  state,
  current,
  siteStyles,
}: {
  readonly name: string;
  readonly blockType: string;
  readonly state: StyleState;
  readonly current: boolean;
  readonly siteStyles: React.ComponentProps<typeof PageRenderer>["siteStyles"];
}): React.JSX.Element {
  const [tile, setTile] = React.useState<HTMLDivElement | null>(null);
  useForcedState(tile, state);
  const document = React.useMemo(
    () => sampleDocument(blockType, [state]),
    [blockType, state]
  );
  return (
    <div
      ref={setTile}
      className="nx-sample-tile"
      role="img"
      aria-label={`${name}, ${stateLabel(state)}`}
      aria-current={current ? "true" : undefined}
      data-sample-state={state}
    >
      {/* Looked at, never used: no pointer, key or reader reaches it. */}
      <div className="nx-sample-tile__block" inert>
        <PageRenderer
          document={document}
          siteStyles={siteStyles}
          context={SAMPLE_CONTEXT}
          nodeAttribute
        />
      </div>
      <span className="nx-sample-tile__state" aria-hidden="true">
        {stateLabel(state)}
      </span>
    </div>
  );
}

export function StyleSample({
  name,
  blockType,
  styles,
  state,
  breakpoints,
  breakpoint,
  device,
  tokenPrefix,
  canvasRoot,
}: StyleSampleProps): React.JSX.Element {
  const [head, setHead] = React.useState<HTMLDivElement | null>(null);
  const accent = useAccent(head);
  const mode = useCanvasMode(canvasRoot);
  const states = sampleStates({
    blockType,
    styles,
    editing: state,
    breakpoints,
  });
  // The sample's own sheet: the style's working values, under the sample's
  // class, with every state forceable, compiled once per change of value.
  const siteStyles = React.useMemo(
    () => ({
      classes: [sampleStyle(blockType, styles)],
      breakpoints: breakpoints ?? { viewport: [], container: [] },
      previewStates: true,
      ...(tokenPrefix === undefined ? {} : { tokenPrefix }),
    }),
    [blockType, styles, breakpoints, tokenPrefix]
  );
  const Icon = deviceIcon(breakpoints, breakpoint);
  const modeWord = mode.dark
    ? STYLE_SAMPLE_WORDS.dark
    : STYLE_SAMPLE_WORDS.light;
  return (
    <section
      className="nx-style-sample"
      aria-label={sampleName(name)}
      data-style-sample=""
    >
      <div className="nx-style-sample__head" ref={setHead}>
        <span className="nx-style-sample__title">
          {STYLE_SAMPLE_WORDS.title}
        </span>
        <span
          className="nx-style-sample__place"
          title={STYLE_SAMPLE_WORDS.placeHint}
          data-sample-place=""
        >
          <Icon className="nx-style-sample__icon" aria-hidden="true" />
          {`${device} · ${modeWord}`}
        </span>
      </div>
      <SampleFrame
        title={sampleName(name)}
        canvasRoot={canvasRoot}
        mode={mode}
        accent={accent}
        tokenPrefix={tokenPrefix}
      >
        <div className="nx-sample-tiles">
          {states.map(shown => (
            <SampleTile
              key={shown}
              name={name}
              blockType={blockType}
              state={shown}
              current={shown === state}
              siteStyles={siteStyles}
            />
          ))}
        </div>
      </SampleFrame>
    </section>
  );
}
