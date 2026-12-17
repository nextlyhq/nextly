"use client";

/**
 * The style guide: the site's whole kit on the canvas, read-only. A header
 * in the editor's own look (its name, what it is, the sections to jump to,
 * Close), then the kit in a frame of its own, drawn as the canvas draws the
 * page: the site's sheets, its fonts, its light or dark mode as the page is
 * previewed. Escape or Close brings the canvas back.
 *
 * It is a view of the editor, never a document: it has no address, no page
 * row, nothing stored and nothing published.
 *
 * @module style-guide/style-guide-view
 */

import { useShortcuts } from "@nextlyhq/ui";
import { X } from "lucide-react";
import * as React from "react";

import { useCanvasInputs } from "../canvas/canvas-inputs";
import { isHTMLElement } from "../canvas/dom-kind";
import { STYLE_GUIDE_WORDS } from "../glossary/editor-words";
import { HiddenColours } from "../panels/design/built-in-colours";
import { ChromeTooltip } from "../shared/chrome-tooltip";
import { useCanvasMode } from "../specimen/canvas-mirror";
import { SampleFrame } from "../specimen/sample-frame";
import { useAccent } from "../specimen/style-sample";

import { GUIDE_SECTIONS, StyleGuideBody } from "./style-guide-body";
import { guideKit } from "./style-guide-kit";
import { styleGuideSheet } from "./style-guide-sheet";
import { useStyleGuide } from "./style-guide-state";

/** The frame's accessible name: what it holds. */
const FRAME_TITLE = STYLE_GUIDE_WORDS.title;

/** Scrolls the guide to a section drawn inside its frame. */
function jumpTo(scroller: HTMLElement | null, id: string): void {
  const frame = scroller?.querySelector("iframe");
  // Scrolled into view across the frame, as far as the guide's own scroller.
  const section = frame?.contentDocument?.getElementById(id);
  section?.scrollIntoView({ block: "start" });
  // Focus moves with the view, so the next Tab starts at that section.
  section?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true });
}

/**
 * A popup, menu or dialog open over the editor, which Escape closes first:
 * open ones only, as the editor's own Escape reads a modal, since a closed
 * one may stay in the page.
 */
const LAYER = [
  '[role="dialog"][data-state="open"]',
  '[role="alertdialog"][data-state="open"]',
  '[role="menu"][data-state="open"]',
  '[role="listbox"][data-state="open"]',
].join(", ");

/** Whether a popup, menu or dialog is open over the editor. */
function layerOpen(): boolean {
  return document.querySelector(LAYER) !== null;
}

/** The editor's keys that act on the selected block, held while it's hidden. */
const HELD_KEYS = [
  // Opens the selected block's text for typing.
  "Enter",
  "Delete",
  "Backspace",
  "mod+d",
  "mod+a",
  "alt+F10",
  "/",
  "alt+ArrowUp",
  "alt+ArrowDown",
  "alt+ArrowLeft",
  "alt+ArrowRight",
] as const;

/**
 * The guide's keys, above the editor's own: Escape closes it wherever focus
 * is in the editor, as its Close button says, once nothing over it is open
 * (an editor or a menu opened from the guide takes the first Escape); and
 * the keys that act on the selected block do nothing while the canvas has
 * given way, so the hidden page is never changed from the guide.
 */
function useGuideKeys(close: () => void): void {
  const latest = React.useRef(close);
  latest.current = close;
  const bindings = React.useMemo(
    () => [
      {
        keys: "Escape",
        description: STYLE_GUIDE_WORDS.closeHint,
        run: () => latest.current(),
        when: () => !layerOpen(),
      },
      ...HELD_KEYS.map(keys => ({
        keys,
        description: STYLE_GUIDE_WORDS.title,
        run: () => undefined,
        // The key still does what it does where focus is: a button's Enter,
        // a field's Backspace.
        preventDefault: false,
      })),
    ],
    []
  );
  // Above the editor's own Escape (priority 1), which would send focus to
  // the hidden canvas; a popup over the guide still takes the key first,
  // through `when`.
  useShortcuts(bindings, { name: "builder-style-guide", priority: 2 });
}

/**
 * Where focus goes when the guide closes: back to what opened it, else to
 * Design's "Style guide", so it never falls to the page's body.
 */
function useFocusReturned(): void {
  React.useEffect(() => {
    const opener = document.activeElement;
    return () => {
      if (
        isHTMLElement(opener) &&
        opener.isConnected &&
        opener !== document.body
      ) {
        opener.focus();
        return;
      }
      document.querySelector<HTMLElement>("[data-style-guide-toggle]")?.focus();
    };
  }, []);
}

export function StyleGuideView(): React.JSX.Element {
  const { setOpen } = useStyleGuide();
  const inputs = useCanvasInputs();
  const canvasRoot = inputs?.canvasRoot;
  const mode = useCanvasMode(canvasRoot);
  const [head, setHead] = React.useState<HTMLElement | null>(null);
  const accent = useAccent(head);
  const scroller = React.useRef<HTMLDivElement>(null);
  const heading = React.useRef<HTMLHeadingElement>(null);
  const siteStyles = inputs?.siteStyles;
  const sheet = siteStyles === false ? undefined : siteStyles;
  // The built-in colors Design leaves out, left out here too.
  const hidden = React.useContext(HiddenColours);
  const kit = React.useMemo(
    () =>
      guideKit(
        sheet?.tokens,
        sheet?.classes,
        mode.dark ? "dark" : "light",
        hidden
      ),
    [sheet, mode.dark, hidden]
  );
  const tokenPrefix = sheet?.tokens?.prefix ?? sheet?.tokenPrefix;
  const close = React.useCallback(() => setOpen(false), [setOpen]);
  useGuideKeys(close);
  // What had focus is noted first; then focus lands on the guide's name, so
  // a keyboard author starts at its top.
  useFocusReturned();
  React.useEffect(() => heading.current?.focus(), []);
  return (
    <section
      className="nx-style-guide absolute inset-0 z-[1] flex flex-col bg-[color:var(--nx-builder-well)]"
      aria-labelledby="nx-style-guide-title"
      data-style-guide=""
      // Escape pressed in the guide, its frame included, closes it here,
      // whatever answered the key on its way (a tooltip closing on it).
      onKeyDown={event => {
        if (event.key !== "Escape" || layerOpen()) return;
        event.preventDefault();
        close();
      }}
    >
      <header
        ref={setHead}
        className="sticky top-0 flex flex-nowrap items-center gap-2.5 border-b border-[color:var(--nx-builder-divider)] bg-[color:var(--nx-builder-panel)] px-4 py-2.5"
      >
        <h2
          ref={heading}
          id="nx-style-guide-title"
          tabIndex={-1}
          className="m-0 shrink-0 text-sm font-semibold text-[color:var(--nx-builder-text)] focus:outline-none"
        >
          {STYLE_GUIDE_WORDS.title}
        </h2>
        {/* One line at every width the editor has: the sentence gives way,
            cut short with its whole text on hover, before anything wraps. */}
        <p
          className="m-0 min-w-0 flex-1 truncate text-xs text-[color:var(--nx-builder-text-muted)]"
          title={STYLE_GUIDE_WORDS.line}
        >
          {STYLE_GUIDE_WORDS.line}
        </p>
        <nav
          aria-label={STYLE_GUIDE_WORDS.sections}
          className="flex shrink-0 gap-0.5"
        >
          {GUIDE_SECTIONS.map(section => (
            <button
              key={section.id}
              type="button"
              className="rounded-md px-2 py-1 text-xs font-medium text-[color:var(--nx-builder-text-muted)] hover:bg-[color-mix(in_oklch,var(--nx-builder-text)_8%,transparent)] hover:text-[color:var(--nx-builder-text)] focus-visible:ring-2 focus-visible:ring-[color:var(--nx-builder-accent)] focus-visible:outline-none"
              onClick={() => jumpTo(scroller.current, section.id)}
            >
              {section.label}
            </button>
          ))}
        </nav>
        <ChromeTooltip content={STYLE_GUIDE_WORDS.closeHint}>
          <button
            type="button"
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-[color:var(--nx-builder-border)] px-2 text-xs font-medium text-[color:var(--nx-builder-text)] hover:bg-[color-mix(in_oklch,var(--nx-builder-text)_8%,transparent)] focus-visible:ring-2 focus-visible:ring-[color:var(--nx-builder-accent)] focus-visible:outline-none"
            onClick={close}
            aria-keyshortcuts="Escape"
          >
            <X aria-hidden="true" size={14} />
            {STYLE_GUIDE_WORDS.close}
          </button>
        </ChromeTooltip>
      </header>
      {/* Reached by key, so the kit scrolls by key as well as by its items. */}
      <div
        ref={scroller}
        tabIndex={0}
        aria-labelledby="nx-style-guide-title"
        role="group"
        className="min-h-0 flex-1 overflow-auto focus-visible:outline-2 focus-visible:outline-[color:var(--nx-builder-accent)]"
      >
        {inputs === undefined ? (
          <p className="p-4 text-xs text-[color:var(--nx-builder-text-muted)]">
            {STYLE_GUIDE_WORDS.loading}
          </p>
        ) : (
          <SampleFrame
            title={FRAME_TITLE}
            canvasRoot={canvasRoot}
            mode={mode}
            accent={accent}
            tokenPrefix={tokenPrefix}
            focusable
          >
            <style>{styleGuideSheet(tokenPrefix)}</style>
            <StyleGuideBody
              kit={kit}
              inputs={inputs}
              tokenPrefix={tokenPrefix}
            />
          </SampleFrame>
        )}
      </div>
    </section>
  );
}
