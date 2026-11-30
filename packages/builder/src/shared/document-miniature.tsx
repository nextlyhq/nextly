"use client";

/**
 * A small picture of a document, wherever an author chooses one: a saved
 * section in the Add panel, a header & footer set in a menu.
 *
 * Drawn by the same `PageRenderer` as the canvas, at the desktop preview's
 * width, scaled to the picture's box and inert. A picture with its own drawing
 * path would be a second answer to "what does this look like", and the two
 * drift where nobody looks.
 *
 * **Generic.** It draws the documents it is handed, top to bottom with a thin
 * gap between them (a set's header above its footer), and knows nothing of
 * sets, sections or templates: the host decides what to draw and with what.
 *
 * **It never holds anything up.** Nothing is drawn until the picture's box is
 * on screen, so a panel or a menu opens at once and a long list draws only
 * the rows scrolled to. A document already seen in the host's session is
 * drawn straight away when its row comes back.
 *
 * **A plain icon in place of a broken picture.** With nothing to draw (an
 * empty set, "None") it shows the empty-frame icon. When the host says the
 * document can't be drawn, or when the renderer had to leave a placeholder
 * for any block in it (a type no block is registered for, a component that
 * could not be loaded, a block that threw: the renderer contains each of
 * those itself), it shows the item's own type icon.
 *
 * **Light or dark, as the canvas is previewed.** The mode is stated on the
 * drawn surface as the site's own theme marker, so a site's dark tokens apply
 * exactly as they do on the canvas, and the drawing is not redone for a switch.
 *
 * The picture is `aria-hidden`: it is the row's picture, and the row's own
 * name is what a screen reader reads.
 *
 * @module document-miniature
 */
import {
  DARK_MODE_ATTRIBUTE,
  type BlockDocument,
  type TokenMode,
} from "@nextlyhq/blocks-engine";
import { PageRenderer, type PageRendererProps } from "@nextlyhq/blocks-react";
import * as React from "react";
import { createPortal } from "react-dom";

import { BlockIconMark } from "../block-icon";
import { siteSurface } from "../canvas/canvas-site-surface";

import {
  MINIATURE_RENDER_WIDTH,
  MiniatureSurface,
  useFirstSeen,
  useWidthScale,
  type MiniatureSession,
} from "./miniature-surface";

/**
 * What a picture is drawn with: the renderer's inputs for this site, except
 * the document, its context and the editor-only switches, which the picture
 * decides itself.
 */
export type MiniatureRender = Omit<
  PageRendererProps,
  "document" | "context" | "nodeAttribute" | "keepAsyncOutputs" | "prepared"
>;

export interface DocumentMiniatureProps {
  /**
   * What to draw, top to bottom: one document, or a set's header above its
   * footer. None draws the empty-frame icon.
   */
  documents: readonly BlockDocument[];
  /** This site's rendering: its sheet, its blocks, its breakpoints. */
  render: MiniatureRender;
  /**
   * The mode the canvas is previewed in, when one is picked. Absent, the
   * document's own, as on the canvas.
   */
  mode?: TokenMode;
  /** The item's type icon, shown in place of a picture that can't be drawn. */
  icon?: string;
  /** The host already knows the documents can't be drawn. */
  failed?: boolean;
  /** What the host's pictures share for as long as it edits. */
  session: MiniatureSession;
  /** The width to compose at before scaling. The desktop preview's by default. */
  renderWidth?: number;
  /**
   * Draw the picture's links and controls as plain text. For a picture
   * placed inside a link or another control (a row that is itself a link),
   * where a real link in the drawing would nest one interactive element
   * inside another: invalid HTML, and a nesting error in React. The picture
   * looks the same. Off by default: a picture drawn anywhere else keeps the
   * renderer's own elements.
   */
  linksAsText?: boolean;
}

/** The gap between two documents drawn one above the other, in composed px. */
const STACK_GAP = 16;

/** An empty frame: a dashed box, for nothing to draw. */
function EmptyFrameIcon(): React.JSX.Element {
  return (
    <svg
      className="nx-picture__empty"
      width="24"
      height="16"
      viewBox="0 0 24 16"
      fill="none"
      aria-hidden="true"
    >
      <rect
        x="1"
        y="1"
        width="22"
        height="14"
        rx="2"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeDasharray="3 2"
      />
    </svg>
  );
}

/**
 * The marker the renderer leaves where a block could not be drawn: a type no
 * block is registered for, a component that could not be loaded, a block that
 * threw. A picture with one in it is a broken picture.
 */
const PLACEHOLDER_SELECTOR = "[data-nx-block-placeholder]";

/**
 * The height the documents were drawn at, in composed px, kept current as
 * what they draw settles (an image arriving moves everything below it), and
 * whether any block in them could not be drawn, asked at the same moments.
 */
function useDrawnLayout(
  scaled: React.RefObject<HTMLDivElement | null>,
  drawn: boolean,
  onBroken: () => void
): number {
  const [height, setHeight] = React.useState(0);
  React.useLayoutEffect(() => {
    const element = scaled.current;
    if (!drawn || !element) return;
    const measure = (): void => {
      if (element.querySelector(PLACEHOLDER_SELECTOR) !== null) onBroken();
      setHeight(element.offsetHeight);
    };
    measure();
    // A block that gives up after the drawing (an async block that rejects)
    // leaves a hidden placeholder that need not change the drawing's size,
    // so the drawing's content is watched as well as its size.
    const view = element.ownerDocument.defaultView;
    const changes =
      view?.MutationObserver === undefined
        ? null
        : new view.MutationObserver(measure);
    changes?.observe(element, { childList: true, subtree: true });
    const sizes =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    sizes?.observe(element);
    return () => {
      changes?.disconnect();
      sizes?.disconnect();
    };
  }, [scaled, drawn, onBroken]);
  return height;
}

/** What the picture shows: nothing to draw, the icon, or the documents. */
type PictureState = "empty" | "failed" | "drawn";

function stateOf(
  documents: readonly BlockDocument[],
  failed: boolean
): PictureState {
  // A document with no blocks draws nothing either: the empty frame says so.
  if (documents.every(document => document.nodes.length === 0)) return "empty";
  return failed ? "failed" : "drawn";
}

/**
 * The documents as first handed in, for as long as the host hands the same
 * ones: a host building `[document]` inline hands a new list on every render
 * of its own (each keystroke in a panel's search), and the drawing below is
 * memoised on the list.
 */
function useSameDocuments(
  documents: readonly BlockDocument[]
): readonly BlockDocument[] {
  const [held, setHeld] = React.useState(documents);
  if (held === documents) return held;
  const same =
    held.length === documents.length &&
    held.every((document, index) => document === documents[index]);
  if (same) return held;
  // Derived state, set while rendering as React allows for it: the next
  // render holds the new list.
  setHeld(documents);
  return documents;
}

/**
 * The device's colour scheme, for the ground of a picture with no previewed
 * mode: the canvas's frame follows the device then, and so does the site's
 * dark sheet, so a picture grounded in the admin's own scheme would put a
 * light page on a dark ground. Undefined until read after mount (a server
 * render has no device), or while a mode is previewed, when nothing listens.
 */
function useDeviceScheme(listen: boolean): TokenMode | undefined {
  const [scheme, setScheme] = React.useState<TokenMode | undefined>(undefined);
  React.useEffect(() => {
    // Asked by callability: jsdom has the property without the function.
    if (!listen || typeof globalThis.matchMedia !== "function") return;
    const query = globalThis.matchMedia("(prefers-color-scheme: dark)");
    const read = (): void => setScheme(query.matches ? "dark" : "light");
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, [listen]);
  return listen ? scheme : undefined;
}

/** The documents, one above the other, held apart from the scale. */
function useDrawnDocuments(
  documents: readonly BlockDocument[],
  render: MiniatureRender,
  session: MiniatureSession
): React.ReactNode {
  /*
   * Each drawn document compiles its stylesheet under a scope of its own:
   * block ids are unique within a document, not across them (an imported
   * section keeps its ids), and unscoped rules from one picture would match
   * every other picture's blocks in the same panel.
   */
  const scopeBase = `nx-picture-scope-${React.useId().replace(/[^\w-]/g, "")}`;
  /*
   * Held apart from the measured scale and the mode, which change without the
   * documents changing: rebuilt inline, every resize would rerun the whole
   * render beneath it.
   */
  return React.useMemo(
    () =>
      documents.map((document, index) => (
        <div
          // Position is identity here: the list is the host's fixed order
          // (a header, then a footer) and never reorders.
          key={index}
          style={index === 0 ? undefined : { marginTop: STACK_GAP }}
          className="nx-picture__document"
        >
          <PageRenderer
            {...render}
            // Without a style context the renderer compiles no page sheet,
            // so there is nothing to scope.
            styleContext={
              render.styleContext === undefined
                ? undefined
                : {
                    ...render.styleContext,
                    scope: `${scopeBase}-${String(index)}`,
                  }
            }
            document={document}
            context={session.context}
            // What async blocks drew is kept between pictures and openings,
            // as on the canvas, so an image does not blink.
            keepAsyncOutputs
          />
        </div>
      )),
    [documents, render, session, scopeBase]
  );
}

/**
 * Whether the drawing of `documents` with `render` found a placeholder, and
 * how the drawing says it did. Held for the inputs it was drawn with: new
 * documents or a new rendering (a component's definition read after the
 * panel opened) are drawn again rather than kept as the icon.
 */
function useBrokenDrawing(
  documents: readonly BlockDocument[],
  render: MiniatureRender
): { readonly broken: boolean; readonly broke: () => void } {
  const [brokenFor, setBrokenFor] = React.useState<{
    documents: readonly BlockDocument[];
    render: MiniatureRender;
  } | null>(null);
  const broke = React.useCallback(
    () => setBrokenFor({ documents, render }),
    [documents, render]
  );
  const broken =
    brokenFor !== null &&
    brokenFor.documents === documents &&
    brokenFor.render === render;
  return { broken, broke };
}

/**
 * Whether the picture has come on screen, or `first`, its first document,
 * was already seen in the editor's session, which is then told it was.
 */
function useSeenInSession(
  frame: React.RefObject<HTMLSpanElement | null>,
  first: BlockDocument | undefined,
  session: MiniatureSession
): boolean {
  const seen = useFirstSeen(
    frame,
    first !== undefined && session.seen.has(first)
  );
  React.useEffect(() => {
    if (seen && first !== undefined) session.seen.add(first);
  }, [seen, first, session]);
  return seen;
}

/**
 * Keeps a block that throws while React renders what it returned inside its
 * own picture: the renderer's boundary catches a block's render call, not a
 * component it returns, and an unrelated saved section must never take the
 * editor down. The picture shows its icon instead.
 */
class PictureBoundary extends React.Component<
  { readonly onError: () => void; readonly children: React.ReactNode },
  { readonly failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(): void {
    this.props.onError();
  }

  override render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

/** Pairs a picture drawn as a plain copy with its off-screen drawing. */
const PICTURE_ATTRIBUTE = "data-nx-picture";
const PICTURE_SOURCE_ATTRIBUTE = "data-nx-picture-source";

/** The element a drawing's documents sit in, on the site's surface. */
const PAGE_CLASS = "nx-picture__page";

/**
 * The elements that make a drawing interactive, as HTML names interactive
 * content: drawn as plain elements in a copy that sits inside a link.
 */
const CONTROL_SELECTOR =
  "a, area, button, input, select, textarea, label, summary, details, iframe, embed, object";

/** The attributes a plain stand-in keeps: how it looks, never what it does. */
function keepsAttribute(name: string): boolean {
  return (
    name === "class" ||
    name === "style" ||
    name.startsWith("data-") ||
    name === "aria-hidden"
  );
}

/** SVG's namespace, where a link is SVG's own element and a span draws nothing. */
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

/**
 * Controls whose box is their own rather than their content's (a field, a
 * frame, an embed): their contents are not drawn, and an inline one is
 * drawn as an inline block so the size it was drawn at holds.
 */
const SIZED_CONTROLS = new Set([
  "INPUT",
  "SELECT",
  "TEXTAREA",
  "IFRAME",
  "EMBED",
  "OBJECT",
]);

/** The admin's root, whose styles a picture is drawn under. */
const ADMIN_ROOT_SELECTOR = ".nextly-admin";

/**
 * Looks the hidden holder gives everything in it, which the copy, shown,
 * must not take: they differ by where the drawing is kept, not by how it
 * looks.
 */
const HOLDER_LOOKS = new Set(["visibility", "pointer-events"]);

/** The live state of a drawing's controls, as one string. */
function controlState(drawing: Element): string {
  return [...drawing.querySelectorAll("input, select, textarea")]
    .map(control => {
      if (control instanceof HTMLSelectElement) {
        return String(control.selectedIndex);
      }
      if (control instanceof HTMLInputElement) {
        return `${String(control.checked)}:${control.value}`;
      }
      return control instanceof HTMLTextAreaElement ? control.value : "";
    })
    .join("\u0000");
}

/** Set on the page's root by a check that reads the copies' timings. */
const TIMINGS_ATTRIBUTE = "data-nx-picture-timings";

/** The name of the page timing each plain copy records. */
const COPY_MEASURE = "nx-picture-copy";

/**
 * A `::before` or `::after` the original was drawn with and its copy lost
 * with its tag (a menu's caret drawn by `summary::after`), drawn as a real
 * span in the same place, with its look and, where it is one, its text.
 */
function drawPseudo(
  copied: Element & ElementCSSInlineStyle,
  original: Element,
  side: "before" | "after",
  view: Window
): void {
  const was = view.getComputedStyle(original, `::${side}`);
  if (
    was.content === "" ||
    was.content === "none" ||
    was.content === "normal"
  ) {
    return;
  }
  const is = view.getComputedStyle(copied, `::${side}`);
  if (is.content === was.content) return;
  const drawn = copied.ownerDocument.createElement("span");
  drawn.setAttribute("aria-hidden", "true");
  const quoted = /^"(.*)"$/su.exec(was.content);
  if (quoted?.[1] !== undefined) {
    drawn.textContent = quoted[1].replace(/\\(.)/gu, "$1");
  }
  if (side === "before") copied.prepend(drawn);
  else copied.append(drawn);
  const plain = view.getComputedStyle(drawn);
  const differing: [string, string][] = [];
  for (let index = 0; index < was.length; index += 1) {
    const property = was.item(index);
    if (property === "content" || HOLDER_LOOKS.has(property)) continue;
    const value = was.getPropertyValue(property);
    if (value !== plain.getPropertyValue(property)) {
      differing.push([property, value]);
    }
  }
  for (const [property, value] of differing) {
    drawn.style.setProperty(property, value);
  }
}

/** The current frame's time, or `null` where the page keeps no timeline. */
function frameTime(document: Document): CSSNumberish | null {
  const timeline = (document as { timeline?: AnimationTimeline }).timeline;
  return timeline?.currentTime ?? null;
}

/** Records a timing from `start` to `end`, or to now, where it can. */
function measured(
  view: Window,
  name: string,
  start: number | undefined,
  end: number | undefined
): void {
  // Recorded only where the page asks, so an editing session's timeline
  // does not grow with every picture copied.
  if (start === undefined) return;
  if (!view.document.documentElement.hasAttribute(TIMINGS_ATTRIBUTE)) return;
  try {
    view.performance.measure(name, {
      start,
      ...(end === undefined ? {} : { end }),
      // The frame it ran in, so copies made in one frame can be told apart,
      // where the page has an animation timeline to say so.
      detail: { frame: frameTime(view.document) },
    });
  } catch {
    // A platform that records no such timing draws the copy the same.
  }
}

/** Marks a checkbox's or a radio's stand-in, drawn as a box of its own. */
const TICK_ATTRIBUTE = "data-nx-picture-tick";

/**
 * What a control's stand-in shows: a list's displayed option only, a closed
 * disclosure's summary only, a box's tick when it is checked, and a field's
 * or a frame's nothing, as a picture of each shows them. Everything else
 * keeps its contents.
 */
function shownContents(
  control: Element,
  original: Element | undefined
): Node[] {
  const text = (value: string): Node[] => [
    control.ownerDocument.createTextNode(value),
  ];
  if (original instanceof HTMLSelectElement) {
    // By its index, which every engine keeps current as the choice changes.
    const chosen = original.options[original.selectedIndex];
    return text(chosen?.textContent ?? "");
  }
  if (original instanceof HTMLInputElement && isTick(original)) {
    return text(
      original.checked ? (original.type === "radio" ? "●" : "✓") : ""
    );
  }
  if (original instanceof HTMLInputElement) return text(inputText(original));
  // A text area's text is its value, which the person or the page may have
  // set apart from its children, else its placeholder.
  if (original instanceof HTMLTextAreaElement) {
    return text(original.value !== "" ? original.value : original.placeholder);
  }
  if (original instanceof HTMLDetailsElement && !original.open) {
    return [...control.children].filter(child => child.tagName === "SUMMARY");
  }
  // An embed's click-to-load poster is drawn again from what it says; any
  // other frame is a box of its size.
  if (original instanceof HTMLIFrameElement) {
    const poster = original.getAttribute("srcdoc");
    return poster === null ? [] : posterContents(control.ownerDocument, poster);
  }
  if (original !== undefined && SIZED_CONTROLS.has(original.tagName)) {
    return original.tagName === "TEXTAREA" ? [...control.childNodes] : [];
  }
  return [...control.childNodes];
}

/** What makes any element a link, a focus stop, editable or draggable. */
const SWEPT_ATTRIBUTES = new Set([
  "href",
  "xlink:href",
  "tabindex",
  "contenteditable",
  "draggable",
  "usemap",
  "controls",
  "autofocus",
]);

/** The play mark an embed's poster draws: a fixed shape, never read. */
const PLAY_PATH = "M8 5v14l11-7z";

/**
 * An image address a poster may show: one that resolves to http or https
 * from this page, never a script or data address.
 */
function posterImage(src: string | null, owner: Document): string | null {
  if (src === null || src === "") return null;
  try {
    const resolved = new URL(src, owner.baseURI);
    return resolved.protocol === "http:" || resolved.protocol === "https:"
      ? resolved.href
      : null;
  } catch {
    return null;
  }
}

/**
 * An embed's click-to-load poster, drawn as plain elements of this page.
 *
 * The poster is a small document an embed writes into its frame, where it is
 * isolated. Brought into the admin's own document, anything in it that runs
 * (an inline handler, a script) would run here, and an embed may show what
 * an author pasted. So nothing from it is ever inserted: it is parsed into a
 * detached document, where nothing runs or loads, and only the embed's own
 * poster is recognised (one link holding an optional image, the play mark and
 * the words), from which three values are read: the image's address, kept
 * only if it is http or https, the title and the provider, as text. The
 * elements drawn are made here, with the poster's look written on them. A
 * frame holding anything else is drawn as a box of its size.
 */
function posterContents(owner: Document, poster: string): Node[] {
  const read = embedPoster(poster);
  if (read === null) return [];
  const { title, provider } = read;
  const image = posterImage(read.image, owner);
  const made = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    look: Partial<CSSStyleDeclaration>
  ): HTMLElementTagNameMap[K] => {
    const element = owner.createElement(tag);
    Object.assign(element.style, look);
    return element;
  };
  const box = made("span", {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    padding: "16px",
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    color: "#fff",
    font: "500 16px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif",
  });
  if (image !== null) {
    const picture = made("img", {
      position: "absolute",
      inset: "0",
      width: "100%",
      height: "100%",
      objectFit: "cover",
    });
    picture.alt = "";
    picture.src = image;
    box.append(picture);
  }
  const play = made("span", {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "68px",
    height: "48px",
    borderRadius: "12px",
    background: "rgba(0, 0, 0, 0.8)",
  });
  const svg = owner.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "24");
  svg.setAttribute("height", "24");
  const path = owner.createElementNS(SVG_NAMESPACE, "path");
  path.setAttribute("d", PLAY_PATH);
  path.setAttribute("fill", "#fff");
  svg.append(path);
  play.append(svg);
  const said = made("span", {
    position: "relative",
    maxWidth: "100%",
    padding: "4px 12px",
    borderRadius: "8px",
    background: "rgba(0, 0, 0, 0.8)",
    textAlign: "center",
    overflowWrap: "anywhere",
  });
  said.textContent = title;
  const from = made("span", {
    display: "block",
    fontSize: "14px",
    fontWeight: "400",
  });
  from.textContent = provider;
  said.append(from);
  box.append(play, said);
  return [box];
}

/** What a core/embed poster says, read from its exact markup. */
interface EmbedPoster {
  readonly title: string;
  readonly provider: string;
  readonly image: string | null;
}

/** The first rule of the embed's poster sheet, which the poster begins with. */
const POSTER_SHEET_START =
  "html,body{margin:0;height:100%;background:transparent}";

/** The DOM's node kinds this reads by number, as a detached document has them. */
const TEXT_NODE = 3;
const ELEMENT_NODE = 1;

/** Whether a node is an element, of any document. */
function isElement(node: Node | undefined): node is Element {
  return node?.nodeType === ELEMENT_NODE;
}

/** Whether `element` carries exactly these attributes, and no other. */
function hasExactly(
  element: Element,
  attributes: Readonly<Record<string, string | true>>
): boolean {
  const names = Object.keys(attributes);
  if (element.attributes.length !== names.length) return false;
  return names.every(name => {
    const wanted = attributes[name];
    const value = element.getAttribute(name);
    return wanted === true ? value !== null : value === wanted;
  });
}

/**
 * The title, provider and image a core/embed click-to-load poster shows,
 * or `null` for any document that is not exactly that poster's markup: the
 * poster's three metas and its sheet in the head, and one link (its address
 * and a "Play: <title>" label, nothing else) holding an optional picture,
 * the play mark (its one fixed shape) and the words (the title, then the
 * provider). A plugin's frame with a similar look but any other markup is
 * not recognised.
 */
function embedPoster(poster: string): EmbedPoster | null {
  const parsed = new DOMParser().parseFromString(poster, "text/html");
  const root = parsed.documentElement;
  if (![...root.attributes].every(attribute => attribute.name === "lang")) {
    return null;
  }
  const head = [...parsed.head.children];
  const [charset, scheme, referrer, sheet] = head;
  if (
    head.length !== 4 ||
    charset === undefined ||
    !hasExactly(charset, { charset: "utf-8" }) ||
    scheme === undefined ||
    !hasExactly(scheme, { name: "color-scheme", content: "light dark" }) ||
    referrer === undefined ||
    !hasExactly(referrer, {
      name: "referrer",
      content: "strict-origin-when-cross-origin",
    }) ||
    sheet?.tagName !== "STYLE" ||
    !(sheet.textContent ?? "").startsWith(POSTER_SHEET_START)
  ) {
    return null;
  }
  const [link, ...others] = [...parsed.body.children];
  if (link?.tagName !== "A" || others.length > 0) return null;
  if (!hasExactly(link, { href: true, "aria-label": true })) return null;
  const parts = [...link.children];
  const picture = parts[0]?.tagName === "IMG" ? parts.shift() : undefined;
  if (picture !== undefined && !hasExactly(picture, { src: true, alt: "" })) {
    return null;
  }
  const [play, words, ...rest] = parts;
  if (
    rest.length > 0 ||
    play === undefined ||
    !hasExactly(play, { class: "play", "aria-hidden": "true" }) ||
    play.innerHTML !==
      `<svg viewBox="0 0 24 24"><path d="${PLAY_PATH}"></path></svg>` ||
    words === undefined ||
    !hasExactly(words, { class: "words", "aria-hidden": "true" })
  ) {
    return null;
  }
  const [said, from, ...after] = [...words.childNodes];
  if (
    after.length > 0 ||
    said === undefined ||
    said.nodeType !== TEXT_NODE ||
    !isElement(from) ||
    !hasExactly(from, { class: "provider" }) ||
    from.children.length > 0
  ) {
    return null;
  }
  const title = said.textContent ?? "";
  if (link.getAttribute("aria-label") !== `Play: ${title}`) return null;
  return {
    title,
    provider: from.textContent ?? "",
    image: picture?.getAttribute("src") ?? null,
  };
}

/** What the browser writes on a button-like field when it names none. */
const FIELD_LABELS: Readonly<Record<string, string>> = {
  submit: "Submit",
  reset: "Reset",
};

/**
 * The text a field shows: a button-like field's label, else its value, else
 * its placeholder; a hidden field, nothing.
 */
function inputText(field: HTMLInputElement): string {
  if (field.type === "hidden") return "";
  if (["submit", "reset", "button"].includes(field.type)) {
    return field.value || (FIELD_LABELS[field.type] ?? "");
  }
  return field.value !== "" ? field.value : field.placeholder;
}

/** Marks a field's stand-in that shows its placeholder, drawn in its colour. */
const PLACEHOLDER_ATTRIBUTE = "data-nx-picture-placeholder";

/** Whether a field is a checkbox or a radio, drawn by the browser itself. */
function isTick(field: HTMLInputElement): boolean {
  return field.type === "checkbox" || field.type === "radio";
}

/** `control`'s stand-in: a plain span holding what it shows. */
function standIn(control: Element, original: Element | undefined): Element {
  const plain = control.ownerDocument.createElement("span");
  for (const { name, value } of [...control.attributes]) {
    if (keepsAttribute(name)) plain.setAttribute(name, value);
  }
  if (original instanceof HTMLInputElement && isTick(original)) {
    plain.setAttribute(TICK_ATTRIBUTE, original.type);
  }
  const showsPlaceholder =
    (original instanceof HTMLInputElement &&
      !["submit", "reset", "button", "hidden"].includes(original.type)) ||
    original instanceof HTMLTextAreaElement;
  if (
    showsPlaceholder &&
    original.value === "" &&
    original.placeholder !== ""
  ) {
    plain.setAttribute(PLACEHOLDER_ATTRIBUTE, "");
  }
  plain.replaceChildren(...shownContents(control, original));
  return plain;
}

/**
 * A copy of a drawing, with what each changed element of it was drawn from:
 * the stand-ins and everything inside them, in document order, so their
 * looks can be matched once the copy is in place.
 */
interface PlainCopy {
  readonly node: Node;
  readonly drawnFrom: readonly (readonly [Element, Element])[];
}

/**
 * A copy of `drawn` with every link and control a plain `span`: its class,
 * style and data attributes kept, and nothing it does (its address, type,
 * focus or handlers). A video's or an image map's controls are dropped, and
 * nothing in the copy takes focus.
 */
function plainCopy(drawn: Element): PlainCopy {
  const copy = drawn.cloneNode(true) as Element;
  // A clone has the drawing's shape exactly, so its n-th element is the
  // drawing's n-th: each copied element is known by what it was drawn from.
  const originals = [...drawn.querySelectorAll("*")];
  const sourceOf = new Map<Element, Element>();
  [...copy.querySelectorAll("*")].forEach((element, index) => {
    const original = originals[index];
    if (original !== undefined) sourceOf.set(element, original);
  });
  const stands: Element[] = [];
  for (const control of [...copy.querySelectorAll(CONTROL_SELECTOR)]) {
    if (control.namespaceURI === SVG_NAMESPACE) {
      // An SVG link becomes the group it draws as: an HTML span inside an
      // SVG drawing would not be drawn at all.
      const group = control.ownerDocument.createElementNS(SVG_NAMESPACE, "g");
      for (const { name, value } of [...control.attributes]) {
        group.setAttribute(name, value);
      }
      group.replaceChildren(...control.childNodes);
      control.replaceWith(group);
      // Matched like any stand-in: a look written for the link's own tag.
      const drawnLink = sourceOf.get(control);
      if (drawnLink !== undefined) sourceOf.set(group, drawnLink);
      stands.push(group);
      continue;
    }
    const original = sourceOf.get(control);
    const plain = standIn(control, original);
    if (original !== undefined) sourceOf.set(plain, original);
    control.replaceWith(plain);
    stands.push(plain);
  }
  // The drawing's own sheets already apply, scoped by class, to the copy
  // as to the drawing: a second copy of each, added to the document, would
  // make the browser restyle the whole admin for every picture.
  for (const sheet of copy.querySelectorAll('style, link[rel="stylesheet"]')) {
    sheet.remove();
  }
  // A final sweep of everything left, whatever its tag: nothing in the copy
  // can be followed, focused, edited, dragged or handled (an image map's
  // area, an SVG link's address, a handler written on any element).
  for (const element of [copy, ...copy.querySelectorAll("*")]) {
    for (const { name } of [...element.attributes]) {
      if (SWEPT_ATTRIBUTES.has(name) || name.startsWith("on")) {
        element.removeAttribute(name);
      }
    }
    element.removeAttributeNS(XLINK_NAMESPACE, "href");
  }
  // A picture's media are a still: the copy's never play or load ahead,
  // so a muted autoplaying video does not run once per tile.
  for (const media of copy.querySelectorAll("video, audio")) {
    media.removeAttribute("autoplay");
    media.setAttribute("preload", "none");
  }
  // The drawing keeps the only element with each id: a page reading one
  // by its id finds the drawing's, never the copy's. An element that had
  // one has its looks matched, so a rule written for the id still shows.
  const named = [copy, ...copy.querySelectorAll("[id]")].filter(element =>
    element.hasAttribute("id")
  );
  for (const element of named) element.removeAttribute("id");
  // A stand-in, and everything inside one, may have been styled by its tag
  // (a page's `a {}`, the browser's own button, a disclosure's icon chosen
  // by `details > summary`): those are the elements whose looks are matched.
  const changed = new Set<Element>();
  for (const plain of stands) {
    // One dropped with a closed disclosure's body is not drawn at all.
    if (!copy.contains(plain)) continue;
    changed.add(plain);
    for (const inner of plain.querySelectorAll("*")) changed.add(inner);
  }
  for (const element of named) changed.add(element);
  const drawnFrom = [copy, ...copy.querySelectorAll("*")]
    .filter(element => changed.has(element))
    .flatMap(element => {
      const original = sourceOf.get(element);
      return original === undefined ? [] : [[element, original] as const];
    });
  return { node: copy, drawnFrom };
}

/**
 * Writes on each copied element, parents first, every look whose computed
 * value differs from what it was drawn from, so the copy, in place, looks
 * exactly as the drawing does whatever made it look so. A field or a frame
 * drawn inline is an inline block, so its size holds; a checkbox or a radio,
 * which the browser draws itself, is drawn as a box of its own.
 */
function matchLooks(
  drawnFrom: readonly (readonly [Element, Element])[],
  view: Window
): void {
  for (const [element, original] of drawnFrom) {
    // HTML and SVG elements alike carry an inline style to write on.
    if (!("style" in element)) continue;
    const copied = element as Element & ElementCSSInlineStyle;
    const was = view.getComputedStyle(original);
    const is = view.getComputedStyle(copied);
    // Every value read before any is written: a write between two reads
    // makes the browser restyle for each, which costs a picture whole
    // frames; read first, the element is restyled once.
    const differing: [string, string][] = [];
    for (let index = 0; index < was.length; index += 1) {
      const property = was.item(index);
      if (HOLDER_LOOKS.has(property)) continue;
      const value = was.getPropertyValue(property);
      if (value !== is.getPropertyValue(property)) {
        differing.push([property, value]);
      }
    }
    for (const [property, value] of differing) {
      copied.style.setProperty(property, value);
    }
    if (SIZED_CONTROLS.has(original.tagName) && was.display === "inline") {
      copied.style.setProperty("display", "inline-block");
    }
    if (was.display === "list-item") {
      // A summary's marker is a list item's; the stand-in draws none.
      copied.style.setProperty("display", "block");
    }
    // A field or box that is not drawn at all (a hidden field, or one the
    // site hides) keeps the `display: none` it was matched with.
    const shown = was.display !== "none";
    if (shown && original instanceof HTMLInputElement && !isTick(original)) {
      // A field's text sits on one line, in the middle of its box.
      Object.assign(copied.style, {
        display: "inline-flex",
        alignItems: "center",
        overflow: "hidden",
        whiteSpace: "nowrap",
      });
    }
    if (copied.hasAttribute(PLACEHOLDER_ATTRIBUTE)) {
      copied.style.color = view.getComputedStyle(
        original,
        "::placeholder"
      ).color;
    }
    for (const side of ["before", "after"] as const) {
      drawPseudo(copied, original, side, view);
    }
    const tick = copied.getAttribute(TICK_ATTRIBUTE);
    if (shown && tick !== null) {
      Object.assign(copied.style, {
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        boxSizing: "border-box",
        border: "1px solid currentColor",
        borderRadius: tick === "radio" ? "50%" : "3px",
        fontSize: "0.75em",
        lineHeight: "1",
      });
    }
  }
}

/**
 * The drawing made off screen and shown as a plain copy. `source` holds the
 * real drawing, and is placed in the admin's root, outside the row, before
 * anything is drawn in it: so the drawing is styled and measured as it would
 * be in place. `host` is given its copy at once, and again whenever the
 * drawing changes (an image arriving, an async block settling, the mode), at
 * most once a frame.
 *
 * @returns whether `source` is in the document, so the drawing may be made
 */
function usePlainCopy(
  source: HTMLDivElement | null,
  host: React.RefObject<HTMLDivElement | null>,
  frame: React.RefObject<HTMLSpanElement | null>,
  scheme: TokenMode | undefined,
  onBroken: () => void,
  renderWidth: number
): boolean {
  const [placed, setPlaced] = React.useState(false);
  React.useLayoutEffect(() => {
    if (source === null) return;
    const near = frame.current ?? source;
    const root = near.closest(ADMIN_ROOT_SELECTOR) ?? near.ownerDocument.body;
    root.append(source);
    setPlaced(true);
    return () => source.remove();
  }, [source, frame]);
  React.useLayoutEffect(() => {
    const into = host.current;
    if (!placed || source === null || into === null) return;
    const view = source.ownerDocument.defaultView;
    // The page inside the off-screen surface, whose children are the
    // drawing; `host` is the page inside the visible one. The picture's
    // scheme goes with it, so a colour the system names resolves alike.
    // The drawing's markup at the last copy: a change that leaves it as it
    // was (an image arriving, which the copy's own image loads too) is not
    // copied again.
    let copiedFrom: string | undefined;
    const copy = (): void => {
      // Timed from the very start, the markup's comparison included. The
      // page's pending style and layout are settled first and timed apart:
      // the first copy in a frame pays for the frame's own work there.
      const started = view?.performance.now();
      const drawn = source.querySelector(`.${PAGE_CLASS}`);
      // The markup and the controls' live state, which a property sets
      // without changing the markup: a list's choice, a box's tick, a
      // field's text.
      const drawing =
        drawn === null
          ? undefined
          : `${drawn.innerHTML}\u0000${controlState(drawn)}`;
      if (drawing !== undefined && drawing === copiedFrom) return;
      copiedFrom = drawing;
      void into.offsetHeight;
      const settled = view?.performance.now();
      // A block the renderer could not draw breaks the picture wherever it
      // is, a closed disclosure's hidden body included, which the copy
      // leaves out.
      if (source.querySelector(PLACEHOLDER_SELECTOR) !== null) onBroken();
      // The drawing's media stay still: the copy is what is shown.
      for (const media of source.querySelectorAll("video, audio")) {
        if (media instanceof HTMLMediaElement) media.pause();
      }
      // The scheme as handed in, not read back from the frame: a computed
      // style read here would force the page's whole pending restyle.
      source.style.colorScheme = scheme ?? "";
      const page = source.querySelector(`.${PAGE_CLASS}`);
      const copies = [...(page?.children ?? [])].map(plainCopy);
      const cloned = view?.performance.now();
      into.replaceChildren(...copies.map(copied => copied.node));
      // Laid out here, so the restyle the copy causes is counted as placing
      // it rather than in the matching's first read.
      void into.offsetHeight;
      const inserted = view?.performance.now();
      // Matched once the copy is in place, where it is styled as shown.
      if (view !== null) {
        for (const copied of copies) matchLooks(copied.drawnFrom, view);
      }
      // What a copy costs, step by step, for a check that reads the page's
      // timings.
      if (view !== null && started !== undefined) {
        measured(view, `${COPY_MEASURE}-settle`, started, settled);
        measured(view, `${COPY_MEASURE}-clone`, settled, cloned);
        measured(view, `${COPY_MEASURE}-insert`, cloned, inserted);
        measured(view, `${COPY_MEASURE}-match`, inserted, undefined);
        measured(view, COPY_MEASURE, started, undefined);
      }
    };
    copy();
    let pending = 0;
    const later = (): void => {
      if (pending !== 0 || view === null) return;
      pending = view.requestAnimationFrame(() => {
        pending = 0;
        copy();
      });
    };
    const changes =
      view?.MutationObserver === undefined
        ? null
        : new view.MutationObserver(later);
    changes?.observe(source, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    // An image the drawing loads changes no markup, only its size, and is
    // skipped; a stylesheet that loads changes looks the copy took, so it
    // is copied again whatever the markup.
    const loaded = (event: Event): void => {
      if (event.target instanceof HTMLLinkElement) copiedFrom = undefined;
      later();
    };
    // A drawing's media that start playing are stopped again.
    const played = (event: Event): void => {
      if (event.target instanceof HTMLMediaElement) event.target.pause();
    };
    source.addEventListener("load", loaded, true);
    source.addEventListener("play", played, true);
    // A control whose state changes without its markup says so by these.
    source.addEventListener("input", later, true);
    source.addEventListener("change", later, true);
    return () => {
      changes?.disconnect();
      source.removeEventListener("load", loaded, true);
      source.removeEventListener("play", played, true);
      source.removeEventListener("input", later, true);
      source.removeEventListener("change", later, true);
      if (pending !== 0) view?.cancelAnimationFrame(pending);
    };
    // The scheme is read when the copy is made: a new one (the device's,
    // read after mount or changed later) makes it again.
    // The width is read through the looks the copy took: a new one makes
    // the copy again, its markup unchanged or not.
  }, [placed, source, host, frame, scheme, onBroken, renderWidth]);
  return placed;
}

/**
 * The off-screen holder of a drawing shown as a plain copy: laid out at the
 * picture's width, so what the drawing measures is what it would measure in
 * place, but never seen, never focused and outside every link. Made once
 * for a picture's drawing; a picture that changes `linksAsText` draws anew.
 */
function useOffscreenSource(
  on: boolean,
  pictureId: string
): HTMLDivElement | null {
  const [source] = React.useState(() => {
    if (!on || typeof document === "undefined") return null;
    const holder = document.createElement("div");
    // The picture it is drawn for, which carries the same id: what a check
    // comparing the copy with its drawing pairs them by.
    holder.setAttribute(PICTURE_SOURCE_ATTRIBUTE, pictureId);
    holder.setAttribute("aria-hidden", "true");
    // As an attribute, which every engine reads, the property not always.
    holder.setAttribute("inert", "");
    holder.dataset.slot = "picture-source";
    Object.assign(holder.style, {
      position: "fixed",
      left: "-100000px",
      top: "0",
      visibility: "hidden",
      pointerEvents: "none",
    });
    return holder;
  });
  return source;
}

/**
 * The drawing itself, mounted only once the picture has come on screen and
 * has documents to draw: measured, scaled and composed here, so a tile not
 * yet drawn costs no observer and no render beneath it.
 */
function DrawnPicture({
  frame,
  documents,
  render,
  mode,
  session,
  renderWidth,
  linksAsText,
  pictureId,
  scheme,
  onBroken,
}: {
  frame: React.RefObject<HTMLSpanElement | null>;
  documents: readonly BlockDocument[];
  render: MiniatureRender;
  mode: DocumentMiniatureProps["mode"];
  session: MiniatureSession;
  renderWidth: number;
  linksAsText: boolean;
  pictureId: string;
  /** The picture's scheme, the previewed mode's or the device's. */
  scheme: TokenMode | undefined;
  onBroken: () => void;
}): React.JSX.Element {
  const scaled = React.useRef<HTMLDivElement>(null);
  const page = React.useRef<HTMLDivElement>(null);
  const scale = useWidthScale(frame, renderWidth, true);
  const source = useOffscreenSource(linksAsText, pictureId);
  // Before the layout is read: the copy is what is measured and searched
  // for a block that could not be drawn, so it must be in place first, and
  // the layout is read again once it is.
  const placed = usePlainCopy(
    source,
    page,
    frame,
    scheme,
    onBroken,
    renderWidth
  );
  const composed = useDrawnLayout(scaled, source === null || placed, onBroken);
  const pages = useDrawnDocuments(documents, render, session);
  // The site's body font and ink, named as the canvas root names them.
  const surface =
    typeof render.siteStyles === "object"
      ? siteSurface(render, render.siteStyles)?.style
      : undefined;
  const boxHeight = frame.current?.clientHeight ?? 0;
  // A document shorter than the box sits in its middle; a taller one is
  // shown from its top.
  const offsetTop = Math.max(0, (boxHeight - composed * scale) / 2);
  const pageProps = {
    className: PAGE_CLASS,
    style: surface,
    ...(mode === undefined ? {} : { [DARK_MODE_ATTRIBUTE]: mode }),
  };
  const drawing = <PictureBoundary onError={onBroken}>{pages}</PictureBoundary>;
  return (
    <>
      <MiniatureSurface
        scaledRef={scaled}
        renderWidth={renderWidth}
        scale={scale}
        previewContainer={render.styleContext?.previewContainer}
        offsetTop={offsetTop}
        slot="picture"
      >
        {/* With links as text, the page here holds the plain copy, which
            `usePlainCopy` writes; the real drawing is made off screen. */}
        <div ref={page} {...pageProps}>
          {source === null ? drawing : null}
        </div>
      </MiniatureSurface>
      {source === null || !placed
        ? null
        : createPortal(
            <MiniatureSurface
              renderWidth={renderWidth}
              scale={1}
              previewContainer={render.styleContext?.previewContainer}
              slot="picture-source"
            >
              <div {...pageProps}>{drawing}</div>
            </MiniatureSurface>,
            source
          )}
    </>
  );
}

export function DocumentMiniature({
  documents,
  render,
  mode,
  icon,
  failed = false,
  session,
  renderWidth = MINIATURE_RENDER_WIDTH,
  linksAsText = false,
}: DocumentMiniatureProps): React.JSX.Element {
  const frame = React.useRef<HTMLSpanElement>(null);
  /*
   * The box as state as well as a ref: a picture drawn at once (seen before
   * in the session) mounts its drawing in the same render as the box, and a
   * child's layout effect runs before the parent's ref is set, so the drawing
   * measures the box only once this says it exists.
   */
  const [box, setBox] = React.useState<HTMLSpanElement | null>(null);
  const boxRef = React.useMemo(() => ({ current: box }), [box]);
  const attach = React.useCallback((node: HTMLSpanElement | null) => {
    frame.current = node;
    setBox(node);
  }, []);
  const drawnDocuments = useSameDocuments(documents);
  const { broken, broke } = useBrokenDrawing(drawnDocuments, render);
  const state = stateOf(drawnDocuments, failed || broken);
  const seen = useSeenInSession(frame, drawnDocuments[0], session);
  const drawn = seen && state === "drawn";
  const device = useDeviceScheme(mode === undefined);
  const scheme = mode ?? device;
  const pictureId = React.useId();

  return (
    <span
      ref={attach}
      className="nx-picture"
      data-state={state}
      data-drawn={drawn ? "true" : undefined}
      // The previewed scheme for the whole box, else the device's, so the
      // ground around a short document is the page's own and not the admin's.
      style={scheme === undefined ? undefined : { colorScheme: scheme }}
      aria-hidden="true"
      {...(linksAsText ? { [PICTURE_ATTRIBUTE]: pictureId } : {})}
    >
      {state === "empty" ? <EmptyFrameIcon /> : null}
      {state === "failed" ? <BlockIconMark icon={icon} size={20} /> : null}
      {drawn && box !== null ? (
        <DrawnPicture
          // Drawn anew when the input changes: the off-screen drawing is
          // made for one way of drawing links and kept for the picture.
          key={linksAsText ? "links-as-text" : "links"}
          frame={boxRef}
          documents={drawnDocuments}
          render={render}
          mode={mode}
          session={session}
          renderWidth={renderWidth}
          linksAsText={linksAsText}
          pictureId={pictureId}
          scheme={scheme}
          onBroken={broke}
        />
      ) : null}
    </span>
  );
}
