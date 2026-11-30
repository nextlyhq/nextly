/**
 * What a sample's frame takes from the canvas so a sample is drawn as the
 * canvas draws its page: the canvas frame's stylesheets (the site's sheet,
 * fonts, variables, block defaults and the site's own CSS), the light or
 * dark mode it shows, and the width of the device it is laid out at.
 *
 * Read from the canvas frame's own document, never compiled a second time,
 * so the two can't disagree about what the site looks like. The sheets are
 * read once and again only when a mutation in that document touches one,
 * not on every render of the canvas.
 *
 * @module specimen/canvas-mirror
 */

import { DARK_MODE_ATTRIBUTE } from "@nextlyhq/blocks-engine";
import * as React from "react";

/**
 * One stylesheet of the canvas's document, as the sample's frame repeats it,
 * with its place among them: the cascade's order, and what it is known by.
 */
export type CanvasSheet = { readonly at: number } & (
  | { readonly kind: "style"; readonly css: string }
  | { readonly kind: "link"; readonly href: string }
);

/** The elements a document's stylesheets come from. */
const SHEET_SELECTOR = 'style, link[rel~="stylesheet"]';

/** Whether a node is one of a document's stylesheets. */
function isSheetElement(node: Node): node is Element {
  if (node.nodeType !== 1) return false;
  const tag = (node as Element).tagName;
  return (
    tag === "STYLE" ||
    (tag === "LINK" &&
      ((node as Element).getAttribute("rel") ?? "")
        .split(/\s+/)
        .includes("stylesheet"))
  );
}

/**
 * Every stylesheet of a document, in document order, which is the cascade's
 * order. A link is carried by its resolved address, so it loads the same
 * file from the sample's frame.
 */
function canvasSheetsOf(doc: Document): CanvasSheet[] {
  return Array.from(doc.querySelectorAll(SHEET_SELECTOR)).map(
    (element, at): CanvasSheet =>
      element.tagName === "LINK"
        ? { at, kind: "link", href: (element as HTMLLinkElement).href }
        : { at, kind: "style", css: element.textContent ?? "" }
  );
}

/** Whether a node added or removed holds a stylesheet. */
function holdsSheet(node: Node): boolean {
  return (
    isSheetElement(node) ||
    (node.nodeType === 1 &&
      (node as Element).querySelector(SHEET_SELECTOR) !== null)
  );
}

/**
 * Whether a batch of mutations changed a stylesheet: a sheet's text, or a
 * sheet added or removed. Anything else the canvas changes (a block's text,
 * its selection marks) leaves the copied sheets as they are.
 */
function touchesSheets(records: readonly MutationRecord[]): boolean {
  return records.some(record => {
    const target =
      record.target.nodeType === 1
        ? (record.target as Element)
        : record.target.parentElement;
    if (target !== null && isSheetElement(target)) return true;
    return (
      Array.from(record.addedNodes).some(holdsSheet) ||
      Array.from(record.removedNodes).some(holdsSheet)
    );
  });
}

/**
 * The canvas's document when the canvas is drawn in a frame of its own,
 * where its sheets are the site's alone. A canvas drawn in the editor's own
 * document has the editor's sheets around it, which no sample may copy.
 */
function canvasDocumentOf(
  canvasRoot: HTMLElement | null | undefined
): Document | undefined {
  const doc = canvasRoot?.ownerDocument;
  if (doc === undefined) return undefined;
  return doc.defaultView?.frameElement == null ? undefined : doc;
}

/** One key for a list of sheets, so an unchanged read renders nothing. */
function sheetsKey(sheets: readonly CanvasSheet[]): string {
  return JSON.stringify(sheets);
}

/** The canvas frame's stylesheets, kept current as they change. */
export function useCanvasSheets(
  canvasRoot: HTMLElement | null | undefined
): readonly CanvasSheet[] {
  const doc = canvasDocumentOf(canvasRoot);
  const [sheets, setSheets] = React.useState<readonly CanvasSheet[]>([]);
  React.useEffect(() => {
    if (doc === undefined) {
      setSheets([]);
      return;
    }
    let seen = "";
    const read = (): void => {
      const next = canvasSheetsOf(doc);
      const key = sheetsKey(next);
      if (key === seen) return;
      seen = key;
      setSheets(next);
    };
    read();
    const observer = new MutationObserver(records => {
      if (touchesSheets(records)) read();
    });
    observer.observe(doc.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    return () => observer.disconnect();
  }, [doc]);
  return sheets;
}

/** The page's mode on the canvas, as a sample states it. */
export interface CanvasMode {
  /**
   * The mode marker over the canvas root (`light`, `dark` or a site's own),
   * absent where none is stated and the device decides.
   */
  readonly marker: string | undefined;
  /** Whether the canvas shows the page dark. */
  readonly dark: boolean;
}

/** The mode the canvas shows, from its nearest marker or its device. */
function canvasModeOf(canvasRoot: HTMLElement): CanvasMode {
  const marked = canvasRoot
    .closest(`[${DARK_MODE_ATTRIBUTE}]`)
    ?.getAttribute(DARK_MODE_ATTRIBUTE);
  const marker = marked === null || marked === "" ? undefined : marked;
  if (marker === "dark" || marker === "light") {
    return { marker, dark: marker === "dark" };
  }
  const view = canvasRoot.ownerDocument.defaultView;
  const dark =
    view?.matchMedia?.("(prefers-color-scheme: dark)").matches === true;
  return { marker, dark };
}

/** The canvas's mode, kept current as the author switches it. */
export function useCanvasMode(
  canvasRoot: HTMLElement | null | undefined
): CanvasMode {
  const [mode, setMode] = React.useState<CanvasMode>({
    marker: undefined,
    dark: false,
  });
  React.useEffect(() => {
    if (canvasRoot === null || canvasRoot === undefined) return;
    const read = (): void => {
      const next = canvasModeOf(canvasRoot);
      setMode(current =>
        current.marker === next.marker && current.dark === next.dark
          ? current
          : next
      );
    };
    read();
    // The marker moves on the canvas's own document, and a device's scheme
    // reaches the frame through the frame element's colour scheme.
    const observer = new MutationObserver(read);
    observer.observe(canvasRoot.ownerDocument.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: [DARK_MODE_ATTRIBUTE],
    });
    const scheme = canvasRoot.ownerDocument.defaultView?.matchMedia?.(
      "(prefers-color-scheme: dark)"
    );
    scheme?.addEventListener("change", read);
    return () => {
      observer.disconnect();
      scheme?.removeEventListener("change", read);
    };
  }, [canvasRoot]);
  return mode;
}

/**
 * The width the canvas lays its page out at, the device being edited, or
 * undefined where the canvas isn't drawn in a frame of its own.
 */
export function useCanvasWidth(
  canvasRoot: HTMLElement | null | undefined
): number | undefined {
  const view = canvasDocumentOf(canvasRoot)?.defaultView ?? undefined;
  const [width, setWidth] = React.useState<number | undefined>(undefined);
  React.useEffect(() => {
    if (view === undefined) {
      setWidth(undefined);
      return;
    }
    const read = (): void => setWidth(view.innerWidth);
    read();
    view.addEventListener("resize", read);
    return () => view.removeEventListener("resize", read);
  }, [view]);
  return width;
}
