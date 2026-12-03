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
 * The sample is compiled from the canvas's own render inputs (the site's
 * sheet, its style context, the host's policy) with the style's working
 * values in place of its stored ones, so it is the block the canvas would
 * draw, and it changes as a value is typed, before the store answers. The
 * tile of the state being edited is outlined and marked current.
 *
 * @module specimen/style-sample
 */

import {
  BASE_BREAKPOINT,
  type BreakpointId,
  type BreakpointSet,
  previewStateClass,
  statePropagatesToAncestors,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import {
  createStandaloneContext,
  NODE_ID_ATTRIBUTE,
  PageRenderer,
  type PageContext,
} from "@nextlyhq/blocks-react";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";

import { STYLE_SAMPLE_WORDS } from "../glossary/editor-words";
import { stateLabel } from "../inspector/style-inspector/state-switcher";
import { deviceOptions, tierIcon } from "../shell/breakpoint-switcher";

import { useCanvasMode } from "./canvas-mirror";
import {
  sampleDocument,
  sampleInputs,
  sampleNodeId,
  type SampleEdit,
  type SampleRender,
} from "./sample-document";
import { SampleFrame } from "./sample-frame";
import { sampleStates } from "./sample-states";

export interface StyleSampleProps {
  /** The style's name: "Outline". */
  readonly name: string;
  /** The style, by id and type, with the values being edited. */
  readonly edit: SampleEdit;
  /** The state the State menu is editing, whose tile is outlined. */
  readonly state: StyleState;
  /** The device being edited. */
  readonly breakpoint: BreakpointId | undefined;
  /** The device's name, as the top bar's switcher names it. */
  readonly device: string;
  /** The canvas's render inputs, which the sample compiles from. */
  readonly inputs: SampleRender;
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
 *
 * @experimental Shared by the style editor's sample and the style guide.
 */
export function useAccent(element: HTMLElement | null): string | undefined {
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

/**
 * The canvas's page context with the diagnostics on, one value per context
 * the host hands over, so a block's output the renderer keeps per context
 * is kept between renders of the sample, as on the canvas.
 */
const SAMPLE_CONTEXTS = new WeakMap<PageContext, PageContext>();

export function sampleContext(context: PageContext | undefined): PageContext {
  if (context === undefined) return SAMPLE_CONTEXT;
  const kept = SAMPLE_CONTEXTS.get(context);
  if (kept !== undefined) return kept;
  const made = { ...context, diagnostics: true };
  SAMPLE_CONTEXTS.set(context, made);
  return made;
}

/**
 * One state's tile: the block in that state, and the state's name. Drawn
 * inside a {@link SampleFrame}, whose sheet lays it out.
 *
 * @experimental Shared by the style editor's sample and the style guide.
 */
export function SampleTile({
  name,
  edit,
  state,
  current,
  inputs,
}: {
  readonly name: string;
  readonly edit: SampleEdit;
  readonly state: StyleState;
  readonly current: boolean;
  readonly inputs: SampleRender;
}): React.JSX.Element {
  const [tile, setTile] = React.useState<HTMLDivElement | null>(null);
  useForcedState(tile, state);
  const { id, blockType, own } = edit;
  const document = React.useMemo(
    () => sampleDocument({ id, blockType, own }, [state]),
    [id, blockType, own, state]
  );
  const context = inputs.render?.context;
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
          {...inputs.render}
          document={document}
          siteStyles={inputs.siteStyles}
          context={sampleContext(context)}
          nodeAttribute
        />
      </div>
      <span className="nx-sample-tile__state" aria-hidden="true">
        {stateLabel(state)}
      </span>
    </div>
  );
}

/** The prefix the site's variables are written under, as its sheet says. */
function tokenPrefixOf(inputs: SampleRender): string | undefined {
  const { siteStyles } = inputs;
  if (siteStyles === false) return undefined;
  return siteStyles.tokens?.prefix ?? siteStyles.tokenPrefix;
}

export function StyleSample({
  name,
  edit,
  state,
  breakpoint,
  device,
  inputs,
  canvasRoot,
}: StyleSampleProps): React.JSX.Element {
  const [head, setHead] = React.useState<HTMLDivElement | null>(null);
  const accent = useAccent(head);
  const mode = useCanvasMode(canvasRoot);
  // The style context's, else the site sheet's, for a host passing no
  // render inputs beside the sheet.
  const breakpoints =
    inputs.render?.styleContext?.breakpoints ??
    (inputs.siteStyles === false ? undefined : inputs.siteStyles.breakpoints);
  const states = sampleStates({
    blockType: edit.blockType,
    styles: edit.styles,
    editing: state,
    breakpoints,
  });
  // The canvas's inputs with the working values, compiled once per change.
  const { siteStyles, render } = inputs;
  const working = React.useMemo(
    () => sampleInputs({ siteStyles, render }, edit),
    [siteStyles, render, edit]
  );
  const tokenPrefix = tokenPrefixOf(inputs);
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
              edit={edit}
              state={shown}
              current={shown === state}
              inputs={working}
            />
          ))}
        </div>
      </SampleFrame>
    </section>
  );
}
