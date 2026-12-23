/**
 * The stylesheet the canvas frame carries inside it.
 *
 * The editor's own sheet, `builder-chrome.css`, is imported by the host app
 * and applies to the editor's document only: nothing in it reaches a page
 * rendered inside the frame. So the few rules the page needs from the editor
 * travel with the frame instead, as a string `CanvasFrame` renders into the
 * frame's document beside the page.
 *
 * Deliberately few. Everything the editor DRAWS over the page — outlines, the
 * toolbar, the drop line, the spacing bands, notices — is drawn in the editor's
 * document over the frame, where the site's CSS cannot reach it. What is left
 * here is what has to be IN the page because it changes layout or input: the
 * base reset, the canvas surface, a placeholder giving an empty container an
 * area, text selection and the caret while editing, the cursor, and the dimmed
 * block in a drag.
 *
 * No admin tokens: they are custom properties of the editor's document and
 * resolve to nothing in here. Colours come from the site's own tokens where
 * the canvas names them, the browser's system colours where it does not, and
 * the page's own text colour for the placeholder, so it reads on any section.
 *
 * @module canvas-frame-sheet
 */

import {
  APPEAR_LOAD_GATE,
  APPEAR_SCROLL_GATE,
  DEFAULT_TOKEN_PREFIX,
  blockTypeClassName,
  tokenCustomProperty,
} from "@nextlyhq/blocks-engine";
import {
  ENTRY_CONTENT_ACTION_ATTRIBUTE,
  ENTRY_CONTENT_DRAWN_ATTRIBUTE,
  ENTRY_CONTENT_NOTE_ATTRIBUTE,
} from "@nextlyhq/blocks-react";

import { GALLERY_BLOCK } from "../inspector/content/gallery-pictures";
import { CANVAS_ROOT_CLASS } from "../shell-state";

import {
  QUESTION_ROOM_ATTRIBUTE,
  QUESTION_ROOM_PROPERTY,
} from "./accordion-questions";
import { APPEAR_REPLAY_RULES } from "./appear-replay";
import { DEVICE_HIDDEN_ATTRIBUTE } from "./canvas-device-hidden";
import {
  EMPTY_CONTAINER_MIN_WIDTH,
  EMPTY_CONTAINER_SELECTOR,
  EMPTY_DISCLOSURE_SELECTOR,
  EMPTY_TEXT_SELECTOR,
} from "./empty-slot";
import { PAGE_PLACEHOLDER_ATTRIBUTE } from "./page-placeholder";
import { JUST_ADDED_ATTRIBUTE, JUST_ADDED_MS } from "./reveal-node";

const ROOT = `.${CANVAS_ROOT_CLASS}`;

/**
 * Weight that puts a canvas rule past every rule the page compiles for a
 * block, whatever its classes: an id that no element has, inside `:not()`,
 * so it matches every element and counts as an id. The page's rules are
 * written after this sheet, and a block's can carry as many classes as the
 * canvas's own selectors (`.nx-pb-page.nx-pb-page.nx-pb-part-page .nx-pb-…`),
 * so equal weight is not enough. Used where the editor must draw a value
 * differently from the page, in place of an important declaration, which
 * this package keeps to a reviewed few.
 */
const OUTWEIGHS_PAGE = ":not(#nx-canvas-no-such-element)";

/** A site token as the page's sheet names it, with what stands in without it. */
function siteToken(name: string, fallback: string): string {
  return `var(${tokenCustomProperty(name, DEFAULT_TOKEN_PREFIX)}, ${fallback})`;
}

/** The class every Gallery's root wears, its block type's. */
const EMPTY_GALLERY_CLASS = blockTypeClassName(GALLERY_BLOCK);

/**
 * The attribute a Collection list puts on each sample item it draws for an
 * author, spelled as the block spells it; the sheet's test draws the block
 * to find it, so the two cannot drift apart unseen.
 */
const LIST_SAMPLE_ATTRIBUTE = "data-nx-list-sample";

/** A collection list drawing its empty state while that state holds nothing. */
const EMPTY_LIST = `${EMPTY_CONTAINER_SELECTOR}[data-nx-list-shows]`;

/**
 * The attribute on the root element of the editor's blank page, which a page
 * the site serves never carries.
 *
 * @internal
 */
export const BLANK_PAGE_ATTRIBUTE = "data-nx-canvas-frame";

/**
 * Scopes a rule to the editor's blank page.
 *
 * The blank page has no site around the canvas, so some rules here stand in
 * for one: a base reset, a light ground, the site's ink and body font drawn on
 * the canvas root. On a page the site serves, its own layout and stylesheets
 * already decide each of those, exactly as they do for the published page, and
 * a stand-in would override them.
 */
// In \`:where()\`, so scoping a rule adds nothing to its specificity: on the
// blank page each wins or loses exactly as it did before it was scoped.
const BLANK = `:where(:root[${BLANK_PAGE_ATTRIBUTE}])`;

/**
 * Marks the site's own elements around the point the canvas is mounted at,
 * on a page the site serves: its header, footer and whatever else its layout
 * draws, inert and quietened.
 *
 * @internal
 */
export const SITE_CHROME_ATTRIBUTE = "data-nx-site-chrome";

/**
 * Boxes size as border-box: the default most site resets set (Tailwind's
 * preflight, modern-normalize), so a padded block at full width is as wide
 * on the canvas as on most published pages.
 *
 * It stands in, on the blank page only, for the site's own stylesheets, which
 * decide on a page the site serves. So it sits in a cascade layer of its own, declared before
 * anything else in the frame: the lowest layer, which any site rule loaded
 * later wins over, whether that rule is in a layer of the site's or in none.
 * The rest of this sheet is not layered, and states what the editor needs
 * whatever the site does.
 *
 * @internal
 */
export const CANVAS_FRAME_DEFAULTS =
  "@layer nx-canvas-defaults { *, ::before, ::after { box-sizing: border-box; } }";

/**
 * The rules, in the order they cascade.
 *
 * @internal
 */
export const CANVAS_FRAME_SHEET: string = `
/* A plain base, on the blank page: the user agent's body margin never shows,
   so a bare page in the frame lines up with the same page published. A page
   the site serves keeps the site's own base. */
${BLANK}, ${BLANK} body { margin: 0; padding: 0; }

/* The blank page is light unless the site says otherwise: the frame's document
   is its own, so the admin's dark scheme is never inherited, and the ground
   under the page is the browser's default canvas. */
${BLANK} { color-scheme: light; background-color: Canvas; }

/* The blank page fills the frame's viewport, so the end of a short page still
   has pixels to drop a block on. Grown as a flex item of the body rather than
   given a minimum height of its own: with a minimum height on the canvas root,
   Chromium's End and Home keys stop moving the caret in text being edited
   below the first block. On a page the site serves, the site's layout decides
   how tall the canvas is, as it does for the published page. */
${BLANK} body { min-height: 100vh; display: flex; flex-direction: column; }

${ROOT} {
  position: relative;
  box-sizing: border-box;
  /* A press on a block is a grab, not a text selection: the browser would
     otherwise start selecting words before the drag reaches its activation
     distance. */
  user-select: none;
  -webkit-user-select: none;
}

/* The page's own surface on the blank page, in the SITE's colours and type.
   Nothing of the admin's theme is inherited in the frame; what the canvas does
   not name falls back to the browser's defaults, which is what a published
   page shows where nothing paints. On a page the site serves, the canvas
   paints none of these and inherits the site's, as the published page does. */
${BLANK} ${ROOT} {
  /* Fills the viewport: see the body above. */
  flex: 1 0 auto;
  /* The site's background and text, which the canvas root names under the
     site's token prefix (see \`canvas.tsx\`); they follow the site's dark
     values by themselves. The face is a plain base, not a site variable: the
     site's Body font is the page sheet's rule on the page root, the same rule
     a published page and a page the site serves carry. */
  color-scheme: light;
  background-color: var(--nx-canvas-site-ground, Canvas);
  color: var(--nx-canvas-site-ink, CanvasText);
  font-family: system-ui, sans-serif;
}

/* The site's own dark mode, the one thing that darkens the blank page. The
   canvas root carries the dark-ground marker only when the site's dark values
   include a dark ground, and states the nearest theme marker above it as
   data-nx-site-theme; with none stated, the device decides, as it does for
   the token values. The admin's theme reaches nothing in this document. */
${BLANK} ${ROOT}[data-nx-site-dark-ground][data-nx-site-theme="dark"] {
  color-scheme: dark;
}
@media (prefers-color-scheme: dark) {
  ${BLANK} ${ROOT}[data-nx-site-dark-ground]:not([data-nx-site-theme]) {
    color-scheme: dark;
  }
}

/* On the blank page, the page is one stacking context, so a blend mode inside
   it starts from the page's own background, and it repeats the site's ground
   where that ground is opaque, so a blended block mixes with it as on the
   published page. The ground at no weight, so a background the page gives its
   own root wins. On a page the site serves, a blend mixes with the site's own
   ground, as it does published. The page is the root's child, or its page
   part's where the canvas draws regions around it. */
${BLANK} ${ROOT} > .nx-pb-page {
  isolation: isolate;
}
:where(${BLANK} ${ROOT}[data-nx-site-ground-opaque] > .nx-pb-page) {
  background-color: var(--nx-canvas-site-ground, Canvas);
}
${BLANK} ${ROOT} > .nx-canvas-page-part > .nx-pb-page {
  isolation: isolate;
}
:where(${BLANK} ${ROOT}[data-nx-site-ground-opaque] > .nx-canvas-page-part > .nx-pb-page) {
  background-color: var(--nx-canvas-site-ground, Canvas);
}

/* Every block in its final state: an animation set to play when it appears
   never plays here by itself, whichever start it has, so nothing on the
   canvas waits hidden for a scroll or a load while it is being edited. Both
   of the page's gates closed, on every page root in the frame. */
${ROOT} .nx-pb-page {
  ${APPEAR_SCROLL_GATE}: none;
  ${APPEAR_LOAD_GATE}: none;
}

/* Except the one block played, once, when its animation changes or Play is
   pressed: see \`appear-replay.ts\`. */
${APPEAR_REPLAY_RULES}

/* The site's own layout around the canvas, on a page the site serves: there
   to show where the page sits, quietened as a Layout region's content is, and
   inert, so its links and forms neither work nor navigate the frame. */
[${SITE_CHROME_ATTRIBUTE}] {
  opacity: var(--nx-builder-region-opacity, 0.6);
}

/* Text being edited is text again. */
${ROOT} [contenteditable="true"],
${ROOT} [contenteditable="true"] * {
  user-select: text;
  -webkit-user-select: text;
}

/* A block that draws nothing still has height enough to be selected: at no
   specificity, so a min height the block sets (a Section at Full screen)
   wins over it while it is selected, as it does on the page. */
:where(${ROOT} [data-nx-selected]:empty) { min-height: 2px; }

/* A text block emptied of its words keeps a line, so it can still be clicked:
   see EMPTY_TEXT_SELECTOR. */
${EMPTY_TEXT_SELECTOR} { min-height: 1lh; }

/* An empty container always has an area to aim at, since without one it has
   no height and cannot be clicked. Its height is held apart, at no
   specificity, so a min height the block sets (a Section at Full screen) wins
   over it, as it does on the page.
   It is marked by a dashed OUTLINE drawn just inside its edges, square and
   unfilled: an outline takes no room and paints over no property the author
   styles, so the block's own background, border and corners show exactly as
   they are set, edge to edge. In the page's own text colour, so it reads on
   a light page and a dark section alike.
   It has a width to aim at as well: a container whose width is its content's
   (a Box in a Row, a Fit box in a centred Stack or a Grid) is otherwise 0px
   wide with nothing in it, its outline and "+" squeezed to a sliver. The
   width is enough for the outline and "+ Add a block", never wider than what
   holds it; a box already wider (a block filling its line) is unchanged.
   Unlike the height, it overrides the block's own minimum (the rule after
   the outline, weighted past the page's own rules by OUTWEIGHS_PAGE): a Box
   that Fills a Row stores a minimum of 0, and beside text wider than the
   row it would get no width at all. An empty block's own minimum width is the one value
   the editor draws differently, and only while it is empty; the published
   page draws no width here. */
:where(${EMPTY_CONTAINER_SELECTOR}) { min-height: 2.75rem; }
/* An empty Gallery is the room its "Add images" plate is drawn in, its two
   buttons and its drop hint with it (\`image-states.tsx\`): a third of its
   width tall, as a row of pictures would be, so the plate keeps its words
   on a zoomed-out canvas, and never less than a small picture. At no
   specificity, as the height above. */
:where(${EMPTY_CONTAINER_SELECTOR}.${EMPTY_GALLERY_CLASS}) {
  min-height: 12rem;
  aspect-ratio: 3 / 1;
}
${EMPTY_CONTAINER_SELECTOR} {
  display: block;
  outline: 1px dashed color-mix(in srgb, currentColor 45%, transparent);
  outline-offset: -1px;
}
/* Id weight, so it outweighs the page's own class rules without an important declaration. */
${EMPTY_CONTAINER_SELECTOR}${OUTWEIGHS_PAGE} {
  min-width: min(100%, ${EMPTY_CONTAINER_MIN_WIDTH});
}
/* An open Question emptied of its answer has the same start under its
   title: the box an empty container draws, after the summary, where the
   answer's blocks go. Drawn by the editor only (see
   EMPTY_DISCLOSURE_SELECTOR); the published page draws nothing there. */
/* The selected Accordion's row of room after its last question, where
   "+ Add a question" sits (accordion-add-question.tsx): inside its own box,
   so its margins and the blocks around it stay as set. The button's height
   at the canvas's zoom. Marked by the canvas only; a published page never has it. */
${ROOT} [${QUESTION_ROOM_ATTRIBUTE}]::after {
  content: "";
  display: block;
  min-height: var(${QUESTION_ROOM_PROPERTY}, 2.75rem);
}
${EMPTY_DISCLOSURE_SELECTOR}::after {
  content: "";
  display: block;
  min-height: 2.75rem;
  margin-block-start: 0.5rem;
  outline: 1px dashed color-mix(in srgb, currentColor 45%, transparent);
  outline-offset: -1px;
}

/* An empty page's body, held open in the editor for its start area: the
   overlay sets the area's height on the root while the page holds no blocks,
   in the page's own pixels, and it is added above the Layout's footer, or
   below the header where there is no footer. Unset, it adds nothing, and a
   published page never has it. */
${ROOT} > [data-nx-region="footer"] { margin-block-start: var(--nx-canvas-start-room, 0px); }
${ROOT}:not(:has(> [data-nx-region="footer"])) { padding-block-end: var(--nx-canvas-start-room, 0px); }

/* Where a page goes, for a document with no page of its own: a grey box
   between the header and the footer, roomy enough to read as a page's body,
   in the page's own ink so it reads on a light site and a dark one alike.
   At the admin's size whatever the zoom. A visitor's page never has it. */
${ROOT} [${PAGE_PLACEHOLDER_ATTRIBUTE}] {
  display: grid;
  place-items: center;
  min-block-size: 18rem;
  margin: 1.5rem;
  border: 1.5px dashed color-mix(in srgb, currentColor 30%, transparent);
  border-radius: var(--radius-md, 0.5rem);
  background: color-mix(in srgb, currentColor 6%, transparent);
  font-family: var(--font-sans, system-ui), sans-serif;
  font-size: calc(0.875rem / var(--nx-canvas-zoom, 1));
  line-height: 1.4;
  cursor: default;
}

${ROOT} [${PAGE_PLACEHOLDER_ATTRIBUTE}] > span {
  color: color-mix(in srgb, currentColor 70%, transparent);
}

/* The cursor says what a press does: grab a block, place a caret in text being
   edited, and while dragging, whether the block can land. */
${ROOT} [data-nx-node] { cursor: grab; }
${ROOT} [data-nx-node][data-nx-locked] { cursor: default; }
${ROOT} [data-nx-node][data-nx-editing],
${ROOT} [data-nx-node][contenteditable="true"],
${ROOT} [data-nx-node][contenteditable="plaintext-only"] { cursor: text; }
${ROOT}[data-nx-dragging],
${ROOT}[data-nx-dragging] [data-nx-node] { cursor: grabbing; }
${ROOT}[data-nx-dragging="refused"],
${ROOT}[data-nx-dragging="refused"] [data-nx-node] { cursor: no-drop; }

/* A passage being edited is drawn by the shared rich-text editor, which puts
   a word format on an element whose tag may say another: words bold and
   italic are one <strong>, words underlined a <span>. Each carries a class
   naming its format (the editor's inline theme), drawn here as the page
   draws its <em>, <u> and <s>, so the words look the same while edited as
   published. A site's own rule for <em>, <u> or <s> reaches only the page,
   which has those tags. The item holding a nested list draws no marker, as
   the page draws it. */
${ROOT} .nx-rich-text-italic { font-style: italic; }
${ROOT} .nx-rich-text-underline { text-decoration-line: underline; }
${ROOT} .nx-rich-text-strikethrough { text-decoration-line: line-through; }
${ROOT} .nx-rich-text-underline.nx-rich-text-strikethrough { text-decoration-line: underline line-through; }
${ROOT} .nx-rich-text-nested-item { list-style-type: none; }

/* What is being held, dimmed where it sits. */
${ROOT} [data-nx-drag-source] { opacity: 0.4; }

/* A block just added from Add, outlined for a moment where the canvas
   scrolled it into view. Inside its own edge, so a box around it that clips
   what overflows cannot cut the ring off, and outweighing the page's own
   outline. The ring holds, then fades; for a reader who asked for less
   motion it holds still until it is taken off (\`reveal-node.ts\`). In
   the editor's selection colour, which the frame hands the marked block.
   Scrolled to with room around it, the admin's 4rem at any zoom, so the
   block toolbar above it and the canvas's edge below leave it in sight. */
${ROOT} [${JUST_ADDED_ATTRIBUTE}]${OUTWEIGHS_PAGE} {
  outline: 2px solid var(--nx-builder-select, Highlight);
  outline-offset: -2px;
  scroll-margin-block: calc(4rem / var(--nx-canvas-zoom, 1));
}
${ROOT} [${JUST_ADDED_ATTRIBUTE}="fade"]${OUTWEIGHS_PAGE} {
  animation: nx-just-added ${String(JUST_ADDED_MS / 2)}ms ease-out
    ${String(JUST_ADDED_MS / 2)}ms forwards;
}
@keyframes nx-just-added {
  to { outline-color: transparent; }
}

/* Text being edited keeps the platform's long-press callout. */
${ROOT} [contenteditable] { -webkit-touch-callout: default; }
${ROOT} [contenteditable="false"] { -webkit-touch-callout: none; }

/* A collection list's note to its author: why its sort fell back (amber) or
   its read failed (red). Drawn in the page, where the list draws it, in the
   admin's scheme and face, which the frame hands these notes as values. A
   visitor's page never carries one. */
[data-nx-list-diagnostic] {
  /* The whole row of a list laid out as a grid or a wrapping row, so it
     reads as a note about the list rather than one of its entries. */
  grid-column: 1 / -1;
  flex-basis: 100%;
  /* Its words, and the one action a fallen-back sort offers, on one row. */
  display: flex;
  align-items: flex-start;
  color-scheme: var(--nx-builder-scheme, light);
  border: 1px solid;
  border-radius: var(--radius-sm, 0.25rem);
  color: var(--nx-builder-text, CanvasText);
  font-family: var(--font-sans, system-ui), sans-serif;
  /* The admin's size whatever the zoom, so the author can read it on a
     page drawn small; its spacing is in its own text's units, so it keeps
     its shape at every zoom. */
  font-size: calc(0.8125rem / var(--nx-canvas-zoom, 1));
  line-height: 1.5;
  gap: 0.9em;
  margin-block-end: 0.6em;
  padding: 0.6em 0.9em;
}

/* A block its conditions hide while they are applied, drawn as one line in
   its place: its words kept readable however small the canvas paints the
   page, never under 11px on screen, and at its own 13px from full size up.
   In pixels, not rems, so a site whose root font size is not 16px moves
   neither. Its spacing is in its own text's units, so it keeps its shape at
   every zoom. Written under the root, so it outweighs the marker's own
   defaults in the page's sheet. One row, its icon centred before its words,
   here too: a marker a list's entry draws is made as the page is drawn, so
   the page's sheet holds no defaults for it, and a site's own sheet may set
   an icon on a line of its own. */
${ROOT} .nx-condition-hidden {
  display: flex;
  align-items: center;
  font-size: max(13px, calc(11px / var(--nx-canvas-zoom, 1)));
  gap: 0.6em;
  padding: 0.45em 0.75em;
}

${ROOT} .nx-condition-hidden > svg {
  display: inline-block;
  flex: none;
}

/* The marker's look, in the site's own tokens, for a marker the page's sheet
   holds no defaults for: one a list's entry draws, made as the page is
   drawn. At no specificity, so a page marker's compiled defaults, the same
   tokens, still win; each token stands in for itself in the page's own ink
   where the site names its tokens otherwise. */
:where(${ROOT} .nx-condition-hidden) {
  border: 1px dashed ${siteToken("color.border-strong", "color-mix(in srgb, currentColor 35%, transparent)")};
  border-radius: 2px;
  background-color: ${siteToken("color.surface", "color-mix(in srgb, currentColor 6%, transparent)")};
  color: ${siteToken("color.muted", "color-mix(in srgb, currentColor 70%, transparent)")};
  line-height: 1.35;
}

/* A block the page hides on the device shown, drawn anyway so it can be found
   and edited: edged here, in the page's own Canvas and CanvasText so the edge
   holds 3:1 against the page's ground in the light or the dark scheme it is
   drawn in. Its stripes and its tag ("Hidden on Mobile · still here in the
   builder") are the editor's marks over the canvas (canvas-marks.tsx), never
   a box of the page's own: an overlay inside the block would need the block
   to hold it, which moves what its fixed or absolutely placed blocks are laid
   out against. An outline moves nothing. Only the editor's canvas carries the
   mark; the site sheet never does. */
${ROOT} [${DEVICE_HIDDEN_ATTRIBUTE}] {
  --nx-canvas-hidden-edge: color-mix(in srgb, CanvasText 55%, Canvas);
  outline: 1px dashed var(--nx-canvas-hidden-edge);
  outline-offset: -1px;
}

[data-nx-list-diagnostic="sort-fallback"] {
  border-color: color-mix(in srgb, var(--nx-builder-warning, Mark) 55%, transparent);
  background: color-mix(
    in srgb,
    var(--nx-builder-warning, Mark) 12%,
    var(--nx-builder-surface-raised, Canvas)
  );
}

/* The note's one action: an outlined button in the note's own ink, at the
   row's end. Pressing it is the editor's (see the canvas's click). */
[data-nx-list-diagnostic] > [data-nx-list-action] {
  flex: none;
  margin-inline-start: auto;
  padding: 0.15em 0.6em;
  border: 1px solid currentColor;
  border-radius: var(--radius-sm, 0.25rem);
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 0.92em;
  font-weight: 500;
  cursor: pointer;
}

[data-nx-list-diagnostic] > [data-nx-list-action]:focus-visible {
  outline: 2px solid var(--nx-builder-select, Highlight);
  outline-offset: 2px;
}

/* A named query that ran, but reads what visitors can't: amber, as a sort
   that fell back is, since the page still draws. */
[data-nx-list-diagnostic="query-caution"] {
  border-color: color-mix(in srgb, var(--nx-builder-warning, Mark) 55%, transparent);
  background: color-mix(
    in srgb,
    var(--nx-builder-warning, Mark) 12%,
    var(--nx-builder-surface-raised, Canvas)
  );
}

/* The log reference a failed run names: the exact text to quote, set as
   code and selectable whole, though the canvas selects blocks on a press. */
[data-nx-list-diagnostic] [data-nx-list-ref] {
  font-family: var(--font-mono, ui-monospace), monospace;
  font-size: 0.95em;
  user-select: all;
  -webkit-user-select: all;
}

/* Copy ref: its one word, and "Copied" for a moment once pressed. */
[data-nx-list-diagnostic] [data-nx-list-copy="done"],
[data-nx-list-diagnostic] [data-nx-list-copied] > [data-nx-list-copy="ready"] {
  display: none;
}

[data-nx-list-diagnostic] [data-nx-list-copied] > [data-nx-list-copy="done"] {
  display: inline;
}

[data-nx-list-diagnostic="query-failed"] {
  border-color: color-mix(in srgb, var(--nx-builder-danger, CanvasText) 55%, transparent);
  background: color-mix(
    in srgb,
    var(--nx-builder-danger, CanvasText) 8%,
    var(--nx-builder-surface-raised, Canvas)
  );
}

/* A list drawing its empty state is tagged, in the editing colour, with why:
   the author chose to see it, nothing matched, or its read failed. The tag
   is the first thing in the list's own flow, so it covers nothing: lifted
   above the list's top edge it lay over whatever the page draws there, and
   a page with no gap above the list lost that line. It spans a grid's row
   from its start, sits first in a flex row, and is as wide as its words.
   On the canvas only. */
${ROOT} [data-nx-list-shows]::before {
  display: block;
  grid-column: 1 / -1;
  justify-self: start;
  align-self: start;
  flex: none;
  inline-size: max-content;
  max-inline-size: 100%;
  margin-block-end: 0.375rem;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.1875rem;
  background: var(--nx-builder-select, Highlight);
  color: var(--nx-builder-select-text, HighlightText);
  font-family: system-ui, sans-serif;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

/* A list whose empty state holds nothing yet: a roomy area, at the admin's
   size whatever the zoom, so the "+" drawn over its centre, the line below
   it and the spacing badges on its edges never meet. The tag sits at the
   inside of its top edge, clear of the centred words. Written on the empty
   container's own selector, so it outweighs that rule's smaller box. */
${EMPTY_LIST} {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: calc(7.5rem / var(--nx-canvas-zoom, 1));
}

${EMPTY_LIST}::before {
  position: absolute;
  inset-block-start: 0;
  inset-inline-start: 0;
  margin: 0;
  border-radius: 0 0 0.1875rem 0;
}

/* What the area is for, under the "+" and its words, faint in the page's
   own ink so it reads on any section. */
${EMPTY_LIST}::after {
  content: "Visitors see this when no entry matches. Left empty, the list shows nothing.";
  max-inline-size: 100%;
  margin-block-start: 2.5rem;
  padding-inline: 0.75rem;
  color: color-mix(in srgb, currentColor 65%, transparent);
  font-family: system-ui, sans-serif;
  font-size: 0.75rem;
  line-height: 1.4;
  text-align: center;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

${ROOT} [data-nx-list-empty-because="chosen"]::before {
  content: "When empty";
}

/* A sample item a list draws while its collection shows nothing: greyed, so
   it reads as a stand-in, and tagged "Sample" at its corner in the list's
   own tag colours. Never on a page a visitor is served, which draws none. */
${ROOT} [${LIST_SAMPLE_ATTRIBUTE}] {
  position: relative;
}

${ROOT} [${LIST_SAMPLE_ATTRIBUTE}] > * {
  opacity: 0.55;
}

${ROOT} [${LIST_SAMPLE_ATTRIBUTE}]::before {
  content: "Sample";
  position: absolute;
  inset-block-start: 0;
  inset-inline-end: 0;
  z-index: 1;
  padding: 0.0625rem 0.375rem;
  border-radius: 0 0 0 0.1875rem;
  background: var(--nx-builder-select, Highlight);
  color: var(--nx-builder-select-text, HighlightText);
  font-family: system-ui, sans-serif;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.4;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

${ROOT} [data-nx-list-empty-because="none"]::before {
  content: "No entries match · showing When empty";
}

${ROOT} [data-nx-list-empty-because="failed"]::before {
  content: "Showing When empty";
}

/* An Entry content block drawing the entry's own blocks: they are the
   entry's, edited on the entry, so the pointer passes through them to the
   block, which a click selects. Nothing inside is pressed, hovered or
   followed, and no caret lands in it. */
${ROOT} [${ENTRY_CONTENT_DRAWN_ATTRIBUTE}] * {
  pointer-events: none;
  cursor: inherit;
}

/* An Entry content block's note to its author, where it has none of the
   entry's content to draw: the canvas's muted note, drawn as an empty
   container is, in the page's own ink so it reads on any section, its words
   faint and the entry's title in full ink; red for a field the collection
   no longer has. At the admin's size whatever the zoom. A visitor's page
   never carries one. */
[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] {
  display: flex;
  align-items: center;
  gap: 0.6em;
  margin: 0;
  padding: 0.6em 0.9em;
  border: 1px dashed color-mix(in srgb, currentColor 35%, transparent);
  border-radius: var(--radius-sm, 0.25rem);
  background: color-mix(in srgb, currentColor 6%, transparent);
  font-family: var(--font-sans, system-ui), sans-serif;
  font-size: calc(0.75rem / var(--nx-canvas-zoom, 1));
  font-weight: 400;
  line-height: 1.4;
  text-align: start;
}

[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] span > span {
  color: color-mix(in srgb, currentColor 65%, transparent);
}

[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] b {
  font-weight: 500;
}

/* The red note, drawn on the page as the muted one is: its tint over the
   page itself and its words mixed with the page's own ink, so it reads on a
   light page and a dark section alike, whatever the admin's theme. The red
   is the admin's danger hue, the one value taken from the editor. */
[${ENTRY_CONTENT_NOTE_ATTRIBUTE}="failed"] {
  border-style: solid;
  border-color: color-mix(in srgb, var(--nx-builder-danger, currentColor) 55%, transparent);
  background: color-mix(in srgb, var(--nx-builder-danger, currentColor) 8%, transparent);
  color: color-mix(in oklab, var(--nx-builder-danger, currentColor) 70%, currentColor);
}

[${ENTRY_CONTENT_NOTE_ATTRIBUTE}="failed"] span > span {
  color: inherit;
}

[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] > svg {
  flex: none;
  inline-size: 1.15em;
  block-size: 1.15em;
}

/* The note's one action ("Replace with Rich text connected to …"): an
   outlined button in the note's own ink at the row's end, as a list note's
   is. Pressing it is the editor's (see the canvas's click). */
[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] > [${ENTRY_CONTENT_ACTION_ATTRIBUTE}] {
  flex: none;
  margin-inline-start: auto;
  padding: 0.15em 0.6em;
  border: 1px solid currentColor;
  border-radius: var(--radius-sm, 0.25rem);
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}

/* Its focus ring in the note's own ink too: the note is drawn on the page,
   which reads no admin token, so it stays legible on any section. */
[${ENTRY_CONTENT_NOTE_ATTRIBUTE}] > [${ENTRY_CONTENT_ACTION_ATTRIBUTE}]:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}

/* A list whose new source waits for an input wears what it still draws
   ("Still showing Events"), in the same tag, first in its flow. Written
   after the empty state's, so the wait is what it says while both hold. */
${ROOT} [data-nx-list-still]::before {
  content: attr(data-nx-list-still);
  display: block;
  grid-column: 1 / -1;
  justify-self: start;
  align-self: start;
  flex: none;
  inline-size: max-content;
  max-inline-size: 100%;
  margin-block-end: 0.375rem;
  padding: 0.0625rem 0.375rem;
  border-radius: 0.1875rem;
  background: var(--nx-builder-select, Highlight);
  color: var(--nx-builder-select-text, HighlightText);
  font-family: system-ui, sans-serif;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

/* A list drawn as a visitor reads it, while conditions are applied, wears
   how many of the editor's entries a visitor sees ("Showing what visitors
   see: 4 of 6 entries"): the same place as the wait's tag, quieter, since
   it reports rather than asks. A list waiting for an input says that
   instead, as the one thing it asks. */
${ROOT} [data-nx-list-visitors]:not([data-nx-list-still])::before {
  content: attr(data-nx-list-visitors);
  display: block;
  grid-column: 1 / -1;
  justify-self: start;
  align-self: start;
  flex: none;
  inline-size: max-content;
  max-inline-size: 100%;
  margin-block-end: 0.375rem;
  padding: 0.0625rem 0.375rem;
  border: 1px solid var(--nx-builder-border, GrayText);
  border-radius: 0.1875rem;
  background: var(--nx-builder-surface-raised, Canvas);
  color: var(--nx-builder-text-muted, GrayText);
  font-family: system-ui, sans-serif;
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

/* Over a list's empty area, the same tag sits inside the area's dashed edge,
   clear of it, rather than on the corner the empty state's own tag fills. */
${EMPTY_LIST}[data-nx-list-visitors]:not([data-nx-list-still])::before {
  inset-block-start: 0.25rem;
  inset-inline-start: 0.25rem;
  border-radius: 0.1875rem;
}

/* A region of the page's layout, its header or footer, drawn around the page.
   Its content keeps the site's own colours, quietened, so it reads as what
   surrounds the page; its links and forms are inert. It is selected as a
   whole, and every mark of it is drawn inside its own box, never over the
   page: the outline as its own pseudo-element on its edge, and its tag at its
   top left (bottom left where the top is scrolled away, by data-placement).
   Neither takes the pointer, so leaving the region is leaving its marks.
   The marks take the component purple for the page's ground, since a region
   is a component shared by many pages, from the tokens the frame hands the
   region alone. */
.nx-canvas-region {
  position: relative;
  cursor: default;
  --nx-region-mark: var(--nx-builder-component-on-light);
  --nx-region-mark-text: var(--nx-builder-component-text-on-light);
}

.nx-canvas-region[data-nx-page-scheme="dark"] {
  --nx-region-mark: var(--nx-builder-component-on-dark);
  --nx-region-mark-text: var(--nx-builder-component-text-on-dark);
}

.nx-canvas-region__content {
  opacity: var(--nx-builder-region-opacity, 0.6);
}

/* The region's name, heard and not drawn: the editor's own hidden-text rule
   does not reach the canvas, so the frame says it here. */
.nx-canvas-region__name {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border-width: 0;
}

/* Where the region meets the page: a quiet line. */
.nx-canvas-region[data-nx-region="header"] {
  border-bottom: 1px dashed var(--nx-builder-border);
}

.nx-canvas-region[data-nx-region="footer"] {
  border-top: 1px dashed var(--nx-builder-border);
}

.nx-canvas-region:focus {
  outline: none;
}

/* The outline: a ring on the region's own edge, over its content, haloed so
   it reads on whatever the region paints. Thin while the pointer or focus is
   on it, full while it is selected. */
.nx-canvas-region::after {
  content: "";
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  border-radius: inherit;
}

.nx-canvas-region:hover::after,
.nx-canvas-region:focus-visible::after {
  box-shadow:
    inset 0 0 0 1px var(--nx-region-mark),
    inset 0 0 0 2px var(--nx-builder-halo, #fff);
}

.nx-canvas-region[data-selected]::after {
  box-shadow:
    inset 0 0 0 2px var(--nx-region-mark),
    inset 0 0 0 4px var(--nx-builder-halo, #fff);
}

/* Where the page's header & footer set has no header (or footer): a dashed
   band in the region's place saying so, with the ways to fill it. In the
   admin's scheme and face, which the frame hands it as values, so it reads
   the same over any site; its size is the admin's whatever the zoom, and
   its spacing in its own text's units. A visitor's page never draws one. */
.nx-canvas-region-empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.75em 1.25em;
  margin: 0.75em;
  padding: 1em 1.25em;
  color-scheme: var(--nx-builder-scheme, light);
  border: 1.5px dashed var(--nx-builder-text-muted, GrayText);
  border-radius: var(--radius-sm, 0.25rem);
  background: var(--nx-builder-surface-raised, Canvas);
  color: var(--nx-builder-text, CanvasText);
  font-family: var(--font-sans, system-ui), sans-serif;
  font-size: calc(0.875rem / var(--nx-canvas-zoom, 1));
  line-height: 1.5;
}

.nx-canvas-region-empty__sentence,
.nx-canvas-region-empty__ask {
  margin: 0;
  max-width: 60ch;
}

.nx-canvas-region-empty__ask {
  color: var(--nx-builder-text-muted, GrayText);
}

.nx-canvas-region-empty__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5em;
}

/* Its two buttons: the first fills the area at once, on the select hue; the
   second opens the choice, edged in the text's own colour. */
.nx-canvas-region-empty__actions > button {
  padding: 0.35em 0.85em;
  border: 1px solid currentColor;
  border-radius: var(--radius-sm, 0.25rem);
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}

.nx-canvas-region-empty__actions > button[data-nx-region-empty-action="create"] {
  border-color: var(--nx-builder-select, Highlight);
  background: var(--nx-builder-select, Highlight);
  color: var(--nx-builder-select-text, HighlightText);
}

.nx-canvas-region-empty__actions > button:focus-visible {
  outline: 2px solid var(--nx-builder-select, Highlight);
  outline-offset: -2px;
}

.nx-canvas-region-empty__actions > button:disabled {
  opacity: 0.6;
  cursor: default;
}

/* The part holding the page between its regions lays out as if it were not
   there, so the page's own layout is the same with regions as without. */
.nx-canvas-page-part {
  display: contents;
}

/* An entry's shared frame, drawn above and below the entry's own design:
   quietened as a region is, on a dashed edge, never selected, so no hover
   ring. Its bar names it in the admin's face and colours, the scale the
   canvas is painted at undone, and offers the one way to edit it. */
.nx-canvas-region.nx-canvas-entry-frame {
  margin: 0.5em 0;
  border: 1.5px dashed var(--nx-builder-border);
  border-radius: var(--radius-sm, 0.25rem);
}

.nx-canvas-region.nx-canvas-entry-frame::after,
.nx-canvas-region.nx-canvas-entry-frame:hover::after {
  display: none;
}

.nx-canvas-region .nx-canvas-entry-frame__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25em 0.75em;
  padding: 0.35em 0.75em;
  color-scheme: var(--nx-builder-scheme, light);
  background: var(--nx-builder-surface-raised, Canvas);
  color: var(--nx-builder-text-muted, GrayText);
  font-family: var(--font-sans, system-ui), sans-serif;
  font-size: calc(0.75rem / var(--nx-canvas-zoom, 1));
  line-height: 1.5;
}

.nx-canvas-region .nx-canvas-entry-frame__tag {
  font-weight: 500;
}

.nx-canvas-region .nx-canvas-entry-frame__note {
  color: var(--nx-builder-text, CanvasText);
}

.nx-canvas-region .nx-canvas-entry-frame__edit {
  display: inline-flex;
  align-items: center;
  gap: 0.35em;
  margin-inline-start: auto;
  padding: 0.15em 0.6em;
  border: 1px solid currentColor;
  border-radius: var(--radius-sm, 0.25rem);
  background: transparent;
  color: var(--nx-builder-text, CanvasText);
  font: inherit;
  font-weight: 500;
  cursor: pointer;
}

.nx-canvas-region .nx-canvas-entry-frame__edit > svg {
  width: 1em;
  height: 1em;
}

.nx-canvas-region .nx-canvas-entry-frame__edit:focus-visible {
  outline: 2px solid var(--nx-builder-select, Highlight);
  outline-offset: -2px;
}

/* A region edited in place is no longer one thing to select: its blocks take
   the canvas's own marks, so its ring and its pointer go. */
.nx-canvas-region[data-nx-region-edited] {
  cursor: auto;
}

.nx-canvas-region[data-nx-region-edited]::after {
  display: none;
}

/* The tag: the region's badge while the pointer or focus is on it, its name
   while it is selected, hidden otherwise, on the select hue as a hovered
   block's name is. In the admin's
   face and size however far the frame is painted down: the scale the canvas
   publishes is undone here. Placed in the page's own pixels, so its left
   offset is measured to keep it on screen. */
.nx-canvas-region__tag {
  position: absolute;
  z-index: 3;
  left: 0.5rem;
  top: 0.25rem;
  display: none;
  max-width: calc(100% - 1rem);
  overflow: hidden;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--nx-region-mark);
  color: var(--nx-region-mark-text);
  font:
    500 11px/16px var(--font-sans, system-ui),
    sans-serif;
  white-space: nowrap;
  text-overflow: ellipsis;
  pointer-events: none;
  zoom: calc(1 / var(--nx-canvas-zoom, 1));
}

.nx-canvas-region__tag[data-placement="bottom"] {
  top: auto;
  bottom: 0.25rem;
}

/* A region shorter than its tag shows none, rather than one over the page:
   kept in the layout, so the next measure still reads its size. */
.nx-canvas-region__tag[data-placement="none"] {
  visibility: hidden;
}

.nx-canvas-region:is(:hover, :focus-visible) > .nx-canvas-region__tag,
.nx-canvas-region[data-selected] > .nx-canvas-region__tag {
  display: block;
}
`;
