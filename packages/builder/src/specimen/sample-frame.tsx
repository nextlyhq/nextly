"use client";

/**
 * The frame a style's sample is drawn in: a page of its own, as the canvas
 * has, so the site's sheets reach the sample and nothing of the editor's
 * does, and the page's mode and the device's width answer as they do on
 * the canvas.
 *
 * - **The canvas's sheets, repeated.** Every stylesheet of the canvas
 *   frame's document follows the sample, in its order, so the site's fonts,
 *   variables, block defaults and own CSS draw the sample as they draw the
 *   page. They come after the sample's own sheet, so the site's variables
 *   win over the defaults the sample's compile writes.
 * - **The device's width.** The frame is laid out at the canvas frame's
 *   width, so the site's `@media` tiers and `vw` answer for the device being
 *   edited, and clipped to the panel: the sample sits in the frame's first
 *   panel-wide strip.
 * - **The page's mode.** The canvas's nearest mode marker is stated on the
 *   frame's root, and its scheme on the frame element.
 *
 * Nothing in it takes the pointer or a key: the blocks are looked at, never
 * used, and the frame is left out of the tab order.
 *
 * @module specimen/sample-frame
 */

import {
  DARK_MODE_ATTRIBUTE,
  resolveTokenPrefix,
  tokenCustomProperty,
} from "@nextlyhq/blocks-engine";
import { useIsomorphicLayoutEffect } from "@nextlyhq/ui";
import * as React from "react";
import { createPortal } from "react-dom";

import { SRCDOC_FRAME_SOURCE } from "../canvas/canvas-frame";

import {
  useCanvasSheets,
  useCanvasWidth,
  type CanvasMode,
  type CanvasSheet,
} from "./canvas-mirror";

/**
 * The sample's own rules inside its frame: the tiles side by side, on the
 * site's ground in the site's ink (the variables the canvas's page surface
 * reads, under the site's prefix), each with its state's name, and the tile
 * being edited outlined in the editor's accent, which the host hands in as
 * a property because the editor's tokens don't reach the frame.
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
  min-height: 84px; padding: 14px 6px 8px; box-sizing: border-box;
  overflow: hidden; pointer-events: none;
  background: ${ground}; color: ${ink};
}
.nx-sample-tile__block { display: flex; justify-content: center; max-width: 100%; }
.nx-sample-tile__state { font: 500 10.5px/1.2 system-ui, sans-serif; opacity: 0.7; }
.nx-sample-tile[aria-current="true"] { box-shadow: inset 0 0 0 2px var(--nx-sample-accent, Highlight); }
.nx-sample-tile[aria-current="true"] .nx-sample-tile__state {
  color: var(--nx-sample-accent, Highlight); font-weight: 600; opacity: 1;
}
`;
}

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
    const read = (): void => setHeight(content.offsetHeight);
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

/** The canvas's mode marker, stated on the frame's root while it is shown. */
function useModeMarker(body: HTMLElement | null, marker: string | undefined) {
  useIsomorphicLayoutEffect(() => {
    const root = body?.ownerDocument.documentElement;
    if (root === undefined) return;
    if (marker === undefined) root.removeAttribute(DARK_MODE_ATTRIBUTE);
    else root.setAttribute(DARK_MODE_ATTRIBUTE, marker);
  }, [body, marker]);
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
          <link key={sheet.at} rel="stylesheet" href={sheet.href} />
        ) : (
          <style key={sheet.at}>{sheet.css}</style>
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
  /** What the frame draws: the tiles. */
  readonly children: React.ReactNode;
}

/** The frame element's size and scheme: the device's width, the content's height. */
function frameStyle(
  deviceWidth: number | undefined,
  height: number | undefined,
  dark: boolean
): React.CSSProperties {
  return {
    width: deviceWidth === undefined ? "100%" : `${deviceWidth}px`,
    ...(height === undefined ? {} : { height: `${height}px` }),
    colorScheme: dark ? "dark" : "light",
  };
}

/** The strip the tiles fill: the panel's width, in the editor's accent. */
function contentStyle(
  panelWidth: number | undefined,
  accent: string | undefined
): React.CSSProperties {
  return {
    ...(panelWidth === undefined ? {} : { width: `${panelWidth}px` }),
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
  children,
}: SampleFrameProps): React.JSX.Element {
  const [frame, setFrame] = React.useState<HTMLIFrameElement | null>(null);
  const [view, setView] = React.useState<HTMLDivElement | null>(null);
  const [content, setContent] = React.useState<HTMLDivElement | null>(null);
  const body = useFrameBody(frame);
  const sheets = useCanvasSheets(canvasRoot);
  const deviceWidth = useCanvasWidth(canvasRoot);
  const panelWidth = usePanelWidth(view);
  const height = useContentHeight(content);
  useModeMarker(body, mode.marker);
  // The sample's own sheet first, the tiles, then the canvas's sheets, so
  // the site's variables win over the defaults the sample's compile writes.
  const page = (
    <>
      <style>{sampleFrameSheet(tokenPrefix)}</style>
      <div
        ref={setContent}
        className="nx-sample-content"
        style={contentStyle(panelWidth, accent)}
      >
        {children}
      </div>
      <CopiedSheets sheets={sheets} />
    </>
  );
  return (
    <div className="nx-style-sample__view" ref={setView}>
      <iframe
        ref={setFrame}
        className="nx-style-sample__frame"
        title={title}
        srcDoc={SRCDOC_FRAME_SOURCE.srcDoc}
        tabIndex={-1}
        style={frameStyle(deviceWidth, height, mode.dark)}
      />
      {body === null ? null : createPortal(page, body)}
    </div>
  );
}
