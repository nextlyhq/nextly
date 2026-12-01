"use client";

/**
 * The frame a style's sample is drawn in: a page of its own, as the canvas
 * has, so the site's sheets reach the sample and nothing of the editor's
 * does, and the page's mode and the device's width answer as they do on
 * the canvas.
 *
 * - **The canvas frame's own sheets, repeated.** The sheets of the canvas
 *   frame's document outside the canvas root (the frame's sheet, and on a
 *   page the site serves, its layout's sheets and fonts) come first, in
 *   their order; the tiles' renderer compiles the page's own sheet from the
 *   canvas's inputs, after them, as a page's sheet follows its layout's.
 * - **The device's width.** The frame is laid out at the canvas frame's
 *   width, or at the one device's width a sample asks for, so the site's
 *   `@media` tiers and `vw` answer for that device, and clipped to the panel: the sample sits in the frame's first
 *   panel-wide strip, on its physical left edge whichever way the site runs,
 *   since the clip keeps the frame's left.
 * - **The page's mode.** The canvas's nearest mode marker is stated on the
 *   frame's root, and its scheme on the frame element.
 *
 * Nothing in it takes the pointer or a key: the blocks are looked at, never
 * used, and the frame is left out of the tab order, unless a host asks for
 * it to be focusable for things of its own an author reaches by key.
 *
 * @module specimen/sample-frame
 */

import {
  DARK_MODE_ATTRIBUTE,
  resolveTokenPrefix,
  tokenCustomProperty,
} from "@nextlyhq/blocks-engine";
import {
  BlockEnvironmentProvider,
  type BlockEnvironment,
} from "@nextlyhq/blocks-react/environment";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";
import { createPortal } from "react-dom";

import { SRCDOC_FRAME_SOURCE } from "../canvas/canvas-frame";
import { boxInFrameViewport } from "../canvas/geometry-dom";

import {
  useCanvasSheets,
  useCanvasViewport,
  type CanvasViewport,
  type CanvasMode,
  type CanvasSheet,
} from "./canvas-mirror";

/** The sample's frame, by its class: what a style's editor reads its sizes from. */
export const SAMPLE_FRAME_CLASS = "nx-style-sample__frame";

/**
 * The sample's own rules inside its frame: the tiles side by side, on the
 * site's ground in the site's ink (the variables the canvas's page surface
 * reads, under the site's prefix), each with its state's name in that ink,
 * which reads on that ground, and the tile being edited outlined in the
 * editor's accent, which the host hands in as a property because the
 * editor's tokens don't reach the frame. Its name is bold, not tinted: the
 * accent on the site's ground may not be readable as text.
 *
 * The page's face is set apart, in {@link SAMPLE_FALLBACK_SHEET}. A tile's block is capped in height with room around it,
 * so a shadow or an outline paints inside the cap rather than being cut at
 * the block's edge.
 */
function sampleFrameSheet(tokenPrefix: string | undefined): string {
  const { prefix } = resolveTokenPrefix(tokenPrefix);
  const ground = `var(${tokenCustomProperty("color.background", prefix)}, Canvas)`;
  const ink = `var(${tokenCustomProperty("color.text", prefix)}, CanvasText)`;
  return `
html, body { margin: 0; background: transparent; }
.nx-sample-tiles {
  display: grid; grid-template-columns: 1fr 1fr; gap: 1px;
  background: color-mix(in srgb, ${ink} 14%, ${ground});
}
.nx-sample-tile {
  position: relative; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 8px;
  min-height: 84px; padding: 2px 0 8px; box-sizing: border-box;
  overflow: hidden; pointer-events: none;
  background: ${ground}; color: ${ink};
}
.nx-sample-tile__block {
  display: flex; justify-content: center; max-width: 100%;
  box-sizing: border-box; max-height: 184px; padding: 12px;
  overflow: hidden;
}
.nx-sample-tile__state { font: 500 10.5px/1.2 system-ui, sans-serif; }
.nx-sample-tile[aria-current="true"] { box-shadow: inset 0 0 0 2px var(--nx-sample-accent, Highlight); }
.nx-sample-tile[aria-current="true"] .nx-sample-tile__state { font-weight: 700; }
`;
}

/**
 * The sample frame's document and window, held behind getters for the
 * reason the canvas holds its own so: React's development build walks a
 * changed prop's own keys, and a window's own keys lead into its frames.
 */
class SampleEnvironment implements BlockEnvironment {
  readonly #document: Document;

  constructor(document: Document) {
    this.#document = document;
  }

  get document(): Document {
    return this.#document;
  }

  get window(): Window {
    const view = this.#document.defaultView;
    if (view === null) throw new Error("The sample frame has no window.");
    return view;
  }
}

/** What the sample's blocks measure and listen in: the frame's own page. */
function frameEnvironment(document: Document): BlockEnvironment {
  return new SampleEnvironment(document);
}

/**
 * The face the canvas's blank page draws a site with no Body font in, given
 * the sample's page in the first cascade layer it declares, the weakest, so
 * any face a site's own sheet gives the page wins, whether it is in a layer
 * of its own (a framework's base styles) or none.
 */
export const SAMPLE_FALLBACK_SHEET =
  "@layer nx-sample-fallback { :where(html) { font-family: system-ui, sans-serif; } }";

/** The page's body, once the frame's own page has loaded. */
function useFrameBody(frame: HTMLIFrameElement | null): HTMLElement | null {
  const [body, setBody] = React.useState<HTMLElement | null>(null);
  useIsomorphicLayoutEffect(() => {
    if (frame === null) return;
    const settle = (): void => {
      const doc = frame.contentDocument;
      setBody(
        doc !== null && SRCDOC_FRAME_SOURCE.ready(doc)
          ? SRCDOC_FRAME_SOURCE.mountPoint(doc)
          : null
      );
    };
    settle();
    frame.addEventListener("load", settle);
    return () => frame.removeEventListener("load", settle);
  }, [frame]);
  return body;
}

/** The height of what the frame holds, kept as it changes. */
function useContentHeight(content: HTMLElement | null): number | undefined {
  const [height, setHeight] = React.useState<number | undefined>(undefined);
  useIsomorphicLayoutEffect(() => {
    if (content === null) return;
    // Rounded up, so a part of a pixel never scrolls the frame.
    const read = (): void =>
      setHeight(Math.ceil(boxInFrameViewport(content).height));
    read();
    const view = content.ownerDocument.defaultView;
    if (view?.ResizeObserver === undefined) return;
    const observer = new view.ResizeObserver(read);
    observer.observe(content);
    return () => observer.disconnect();
  }, [content]);
  return height;
}

/** The width of the panel the frame is shown in, kept as it changes. */
function usePanelWidth(view: HTMLElement | null): number | undefined {
  const [width, setWidth] = React.useState<number | undefined>(undefined);
  useIsomorphicLayoutEffect(() => {
    if (view === null) return;
    // A panel not laid out yet (width 0) leaves the strip to the frame.
    const read = (): void =>
      setWidth(view.clientWidth > 0 ? view.clientWidth : undefined);
    read();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(read);
    observer.observe(view);
    return () => observer.disconnect();
  }, [view]);
  return width;
}

/** An attribute of the frame's root, stated or removed. */
function stateOn(root: HTMLElement, name: string, value: string | undefined) {
  if (value === undefined || value === "") root.removeAttribute(name);
  else root.setAttribute(name, value);
}

/**
 * The canvas's mode marker, direction and language, stated on the frame's
 * root, so the sample answers the site's dark rules, its right-to-left
 * sides and its language rules as the canvas's page does.
 */
function usePageMarks(body: HTMLElement | null, mode: CanvasMode): void {
  const { marker, dir, lang } = mode;
  useIsomorphicLayoutEffect(() => {
    const root = body?.ownerDocument.documentElement;
    if (root === undefined) return;
    stateOn(root, DARK_MODE_ATTRIBUTE, marker);
    stateOn(root, "dir", dir);
    stateOn(root, "lang", lang);
  }, [body, marker, dir, lang]);
}

/** The canvas's sheets, as elements of the sample's frame. */
function CopiedSheets({
  sheets,
}: {
  readonly sheets: readonly CanvasSheet[];
}): React.JSX.Element {
  return (
    <>
      {/* The order is the cascade's, so a sheet is known by its place. */}
      {sheets.map(sheet =>
        sheet.kind === "link" ? (
          <link
            key={sheet.at}
            rel="stylesheet"
            href={sheet.href}
            media={sheet.media}
          />
        ) : (
          <style key={sheet.at} media={sheet.media}>
            {sheet.css}
          </style>
        )
      )}
    </>
  );
}

export interface SampleFrameProps {
  /** The frame's accessible name. */
  readonly title: string;
  /** The canvas root, whose frame the sample takes its sheets, mode and width from. */
  readonly canvasRoot: HTMLElement | null | undefined;
  /** The mode the canvas shows the page in, read by the host once for both. */
  readonly mode: CanvasMode;
  /** The editor's accent, for the outline of the tile being edited. */
  readonly accent: string | undefined;
  /** The prefix the site's variables are written under. */
  readonly tokenPrefix: string | undefined;
  /**
   * The width to lay the frame out at, in px, in place of the canvas
   * frame's: one device's, so the site's `@media` tiers answer for that
   * device whichever one the canvas shows (a text style drawn at Desktop,
   * Tablet and Mobile at once). Absent, the canvas frame's.
   */
  readonly viewportWidth?: number | undefined;
  /** What the frame draws: the tiles. */
  readonly children: React.ReactNode;
  /**
   * In the tab order, for a frame holding things an author reaches by key
   * (the style guide's items). Left out by default: a style editor's sample
   * is only looked at.
   */
  readonly focusable?: boolean;
}

/**
 * The viewport the frame is laid out in: the canvas's, or a device's width
 * asked for, at the canvas window's height (none without a canvas, so the
 * frame is then the tiles' height).
 */
function viewportOf(
  canvas: CanvasViewport | undefined,
  width: number | undefined
): CanvasViewport | undefined {
  if (width === undefined) return canvas;
  return { width, height: canvas?.height ?? 0 };
}

/**
 * The viewport the frame is laid out in: the canvas's, or a device's width
 * asked for, at the canvas window's height (none without a canvas, so the
 * frame is then the tiles' height).
 */
function viewportOf(
  canvas: CanvasViewport | undefined,
  width: number | undefined
): CanvasViewport | undefined {
  if (width === undefined) return canvas;
  return { width, height: canvas?.height ?? 0 };
}

/**
 * The frame element's size and scheme: laid out in the canvas's viewport
 * (the device's width and the canvas window's height), so `vw` and `vh`
 * answer as they do on the canvas and never follow the sample's own
 * height, and never shorter than the tiles, so every tile shows; without
 * a canvas frame, the panel's width and the tiles' height. A tile's block
 * is capped, so the tiles' height can't follow a block sized in `vh`.
 */
function frameStyle(
  viewport: CanvasViewport | undefined,
  contentHeight: number | undefined,
  dark: boolean
): React.CSSProperties {
  const height =
    viewport === undefined
      ? contentHeight
      : Math.max(viewport.height, contentHeight ?? 0);
  return {
    width: viewport === undefined ? "100%" : `${viewport.width}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
    colorScheme: dark ? "dark" : "light",
  };
}

/**
 * The strip the tiles fill: the panel's width, or the device's where the
 * device is narrower, so no tile is cut off; in the editor's accent.
 */
function contentStyle(
  panelWidth: number | undefined,
  deviceWidth: number | undefined,
  accent: string | undefined
): React.CSSProperties {
  const width =
    panelWidth === undefined || deviceWidth === undefined
      ? panelWidth
      : Math.min(panelWidth, deviceWidth);
  return {
    ...(width === undefined ? {} : { width: `${width}px` }),
    // On the left the clip keeps, also on a right-to-left page, where a
    // block of its width would otherwise sit at the right of the frame.
    marginLeft: 0,
    marginRight: "auto",
    ...(accent === undefined
      ? {}
      : ({ "--nx-sample-accent": accent } as React.CSSProperties)),
  };
}

export function SampleFrame({
  title,
  canvasRoot,
  mode,
  accent,
  tokenPrefix,
  viewportWidth,
  children,
  focusable = false,
}: SampleFrameProps): React.JSX.Element {
  const [frame, setFrame] = React.useState<HTMLIFrameElement | null>(null);
  const [view, setView] = React.useState<HTMLDivElement | null>(null);
  const [content, setContent] = React.useState<HTMLDivElement | null>(null);
  const body = useFrameBody(frame);
  const environment = React.useMemo(
    () => (body === null ? undefined : frameEnvironment(body.ownerDocument)),
    [body]
  );
  const sheets = useCanvasSheets(canvasRoot);
  const viewport = viewportOf(useCanvasViewport(canvasRoot), viewportWidth);
  const deviceWidth = viewport?.width;
  const panelWidth = usePanelWidth(view);
  const height = useContentHeight(content);
  usePageMarks(body, mode);
  // The frame's own sheets first, as a page's layout sheets come before the
  // page, then the tiles, each with the sheet the renderer compiles for it.
  const page = (
    <>
      {/* First, so its layer is the first the page declares. */}
      <style>{SAMPLE_FALLBACK_SHEET}</style>
      <CopiedSheets sheets={sheets} />
      <style>{sampleFrameSheet(tokenPrefix)}</style>
      <div
        ref={setContent}
        className="nx-sample-content"
        style={contentStyle(panelWidth, deviceWidth, accent)}
      >
        {/* The blocks measure and listen in this frame, as the canvas's
            blocks do in its own. */}
        <BlockEnvironmentProvider value={environment}>
          {children}
        </BlockEnvironmentProvider>
      </div>
    </>
  );
  return (
    // Clipped to the tiles' height: the frame below it is the canvas
    // window's height, so a block sized in `vh` is as tall as on the canvas.
    <div
      className="nx-style-sample__view"
      ref={setView}
      style={height === undefined ? undefined : { height: `${height}px` }}
    >
      <iframe
        ref={setFrame}
        className={SAMPLE_FRAME_CLASS}
        title={title}
        srcDoc={SRCDOC_FRAME_SOURCE.srcDoc}
        tabIndex={focusable ? undefined : -1}
        style={frameStyle(viewport, height, mode.dark)}
      />
      {body === null ? null : createPortal(page, body)}
    </div>
  );
}
