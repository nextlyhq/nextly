/**
 * A Menu's items as the page draws them: a link, or a top holding sub-links
 * in a dropdown that opens on a click, a tap, or Enter or Space, with no
 * script.
 *
 * The browser's own parts do all of it:
 * - each dropdown is a `popover="auto"` list opened by a button naming it
 *   (`popovertarget`). An `auto` popover closes on Escape and on a click
 *   outside it, and closes any other `auto` popover that is not its
 *   ancestor when it opens. Escape gives focus back to its button. The
 *   button says
 *   whether its list is open. Nothing opens on a resting pointer;
 * - a top that is a link goes to its page, and an arrow button beside it
 *   ("More in Services") opens its list. A top with no link is itself the
 *   button;
 * - the list follows its button in the markup, so the next Tab after the
 *   button moves into it;
 * - it draws in the top layer, so a sticky, absolute or clipping header
 *   can't hide or cut it. CSS anchor positioning places it under its item
 *   and flips it to stay on screen. A browser without anchor positioning
 *   (Safari 18) shows it as a panel near the top of the window, fully on
 *   screen.
 *
 * Every browser starts from a plain list: the buttons aren't drawn, since
 * in a browser with no popover (Firefox ESR 115) they would do nothing,
 * and each top's sub-links fold under a `<details>` that holds only its
 * summary, with the list right after it. Only a
 * `@supports selector(:popover-open)` block, which such a browser skips,
 * turns the folds into dropdowns. The list is never inside the `<details>`,
 * because a closed `<details>` hides a popover it holds.
 *
 * @module blocks/menu-dropdown
 */
import { createElement, type ReactElement } from "react";

import { drawLink, type LinkComponent } from "../link-element";

import type { MenuMark } from "./menu-marks";
import type { LinkAttributes } from "./props";

/** One link as it is drawn: where it goes, its words and its mark. */
export interface DrawnMenuLink {
  readonly id: string;
  readonly link: LinkAttributes | undefined;
  readonly label: string;
  readonly mark: MenuMark;
}

/** One top link and the sub-links it holds, as the page draws them. */
export interface DrawnMenuItem {
  readonly top: DrawnMenuLink;
  readonly children: readonly DrawnMenuLink[];
}

/** The markers the rules below select by, on a top holding sub-links. */
const SUB_ATTRIBUTE = "data-nx-menu-sub";
const TOGGLE_ATTRIBUTE = "data-nx-menu-toggle";
const CARET_ATTRIBUTE = "data-nx-menu-caret";
const FOLD_ATTRIBUTE = "data-nx-menu-fold";
const DROPDOWN_ATTRIBUTE = "data-nx-menu-dropdown";
/**
 * Words a screen reader reads that are not shown: a linked top's fold names
 * what it opens ("More in Services") beside the top's own link, whose label
 * is already on screen, so the words stay out of sight.
 */
const VISUALLY_HIDDEN_ATTRIBUTE = "data-nx-visually-hidden";

/**
 * The feature tests the rules are split by, written once so the rules and
 * their tests name the same conditions.
 */
export const POPOVER_SUPPORT = "selector(:popover-open)";
export const ANCHOR_SUPPORT = "(anchor-name:--nx-a)";

const SUB = `[${SUB_ATTRIBUTE}]`;
const DROPDOWN = `${SUB}>[${DROPDOWN_ATTRIBUTE}]`;
const SUMMARY = `[${FOLD_ATTRIBUTE}]>summary`;

/**
 * Where an anchored dropdown goes, in order: under its item, lined up with
 * its start; with its end; above it; above and with its end; and, when none
 * of those fits (a long list under a low item), the whole window's height,
 * still lined up with its item, scrolling inside.
 */
const IN_WINDOW = "--nx-menu-in-window";
const TRIES = `flip-inline,flip-block,flip-block flip-inline,${IN_WINDOW},${IN_WINDOW} flip-inline`;

/**
 * The rules a part's styles can't say: what shows in which browser, where a
 * dropdown sits, and how it opens. Hoisted and deduped to one copy per page
 * (`<style href>` with `precedence`), and carried by every dropdown so none
 * reaches a page without them. They own a dropdown's display, position,
 * margin, size and motion, and its links' `display`. The look (colours,
 * edges, corners, padding, type) is the parts', so an author's look for a
 * part applies.
 *
 * - Everywhere: a top holding sub-links wraps them onto a line of their own;
 *   the buttons are hidden, and the sub-links show while their fold is open.
 *   The folds' caret is drawn with borders, so it adds nothing to the
 *   summary's name. A dropdown's links fill its width, with room around
 *   their words that an author's Links padding still outweighs (`:where`).
 * - With popover: the folds hide and the buttons show. A dropdown's
 *   `display` goes back to the browser's (`revert`), which hides a popover
 *   while it is shut: a page rule outweighs the browser's own
 *   `[popover]:not(:popover-open) { display: none }`. It fades in and
 *   drops 6px as it opens, and with reduced motion it just appears. It
 *   closes at once: a list kept drawn while it faded out could still take
 *   focus from a quick Tab after Escape.
 * - With anchor positioning: under its item, lined up with its start (its
 *   left, or its right on a right-to-left page); else
 *   with its end (near the window's edge); else above it (a header low in a
 *   short window); else, where neither below nor above has room for it,
 *   from just under the window's top, as tall as the window allows. Both
 *   names of the fallbacks property are given, since Chromium 125 to 127
 *   read only the older one. It is never taller than the window less 6rem
 *   beside its item, and scrolls inside past that.
 * - Without: a panel near the top of the window, centred, fully on screen,
 *   scrolling inside itself if it is taller. It sits 4.5rem from the top
 *   whatever the header's height, since nothing places it against the
 *   header without anchor positioning: a taller sticky header is covered
 *   while it is open.
 */
const MENU_DROPDOWN_CSS: string = [
  `${SUB}{display:flex;flex-wrap:wrap;align-items:center;column-gap:.25rem}`,
  `[${TOGGLE_ATTRIBUTE}]{display:none;cursor:pointer}`,
  `${SUMMARY}{display:inline-flex;align-items:center;list-style:none;cursor:pointer}`,
  `${SUMMARY}::-webkit-details-marker{display:none}`,
  // Out of sight, still read: the standard visually hidden rule, as the
  // stretched link hides its words.
  `[${VISUALLY_HIDDEN_ATTRIBUTE}]{position:absolute;width:1px;height:1px;margin:-1px;padding:0;border:0;overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap}`,
  `${SUMMARY}::after,[${CARET_ATTRIBUTE}]{content:"";display:inline-block;box-sizing:border-box;width:.45em;height:.45em;margin:0 .3em .2em;border-right:2px solid;border-bottom:2px solid;transform:rotate(45deg)}`,
  `[${FOLD_ATTRIBUTE}][open]>summary::after{transform:rotate(-135deg);margin-bottom:-.2em}`,
  `[${DROPDOWN_ATTRIBUTE}]{display:none;flex-basis:100%;margin:0 0 .25rem .75rem}`,
  `[${FOLD_ATTRIBUTE}][open]+[${DROPDOWN_ATTRIBUTE}]{display:block}`,
  `[${DROPDOWN_ATTRIBUTE}] a{display:flex}`,
  `:where([${DROPDOWN_ATTRIBUTE}] a){padding:.375rem .5rem}`,
  `@supports ${POPOVER_SUPPORT}{`,
  `${SUB}>[${FOLD_ATTRIBUTE}]{display:none}`,
  `${SUB}>[${TOGGLE_ATTRIBUTE}]{display:inline-flex}`,
  `${DROPDOWN},${SUB}>[${FOLD_ATTRIBUTE}][open]+[${DROPDOWN_ATTRIBUTE}]{display:revert;flex-basis:auto;box-sizing:border-box;position:fixed;min-width:12rem;margin:0;opacity:1;transform:none;transition:opacity 160ms ease,transform 160ms ease}`,
  `@starting-style{${DROPDOWN}:popover-open{opacity:0;transform:translateY(-6px)}}`,
  `${SUB}:has(>[${DROPDOWN_ATTRIBUTE}]:popover-open) [${CARET_ATTRIBUTE}]{transform:rotate(-135deg);margin-bottom:-.2em}`,
  `@supports ${ANCHOR_SUPPORT}{@position-try ${IN_WINDOW}{top:.5rem;bottom:auto;margin:0;max-height:calc(100vh - 1rem)}${DROPDOWN}{inset:auto;margin:.35rem 0;top:anchor(bottom);inset-inline-start:anchor(start);max-height:calc(100vh - 6rem);overflow-y:auto;position-try-options:${TRIES};position-try-fallbacks:${TRIES}}}`,
  `@supports not ${ANCHOR_SUPPORT}{${DROPDOWN}{inset:4.5rem 0 auto 0;margin:0 auto;width:min(22rem,calc(100vw - 2rem));max-height:calc(100vh - 5.5rem);overflow:auto}}`,
  `@media (prefers-reduced-motion:reduce){${DROPDOWN}{transition:none}@starting-style{${DROPDOWN}:popover-open{opacity:1;transform:none}}}`,
  `}`,
].join("");

/** The key the dropdown rules are hoisted under, once per page. */
const MENU_DROPDOWN_STYLE_KEY = "nx-menu-dropdown";

/**
 * A dropdown's parts, for the Menu to declare among its own, so they take
 * the site's tokens (and its dark values) as any part does. None sets
 * `display`, `position` or `margin`: the rules above own those, per
 * browser.
 */
export const MENU_DROPDOWN_PARTS = {
  // Both toggles: no button chrome, the menu's own words and colour, a
  // target at least 24px each way, and underlined on hover as a link is.
  toggle: {
    baseStyles: {
      base: {
        base: {
          alignItems: "center",
          gap: "0.25rem",
          minHeight: "24px",
          minWidth: "24px",
          // No space or edge of a button's own, spelled out rather than
          // shared: an exported value's type must be readable from it alone.
          padding: {
            blockStart: "0",
            blockEnd: "0",
            inlineStart: "0",
            inlineEnd: "0",
          },
          border: {
            width: {
              blockStart: "0",
              blockEnd: "0",
              inlineStart: "0",
              inlineEnd: "0",
            },
            style: "none",
          },
          // Its colour and background are the Menu's Links values
          // (`menu-looks.tsx`), read as a link's.
          fontFamily: "inherit",
          fontSize: "inherit",
          fontWeight: "inherit",
          lineHeight: "inherit",
        },
      },
      hover: { base: { textDecoration: "underline 1px" } },
    },
  },
  // A fold's summary, where a browser has no popover.
  fold: {
    baseStyles: {
      base: { base: { minHeight: "24px", gap: "0.25rem" } },
    },
  },
  // The open list: the site's text colour over the page, and a hairline
  // edge.
  dropdown: {
    baseStyles: {
      base: {
        base: {
          listStyleType: "none",
          border: {
            width: {
              blockStart: "1px",
              blockEnd: "1px",
              inlineStart: "1px",
              inlineEnd: "1px",
            },
            style: "solid",
            color: { $token: "color.border" },
          },
          // The site's text on the Menu's Dropdown background, whatever
          // colour the menu's own text is; its corners, shadow and padding
          // are the Menu's Dropdown values too (`menu-looks.tsx`).
          backgroundColor: "var(--nx-pb-menu-dropdown-background)",
          // Its padding stated here as well, on every side. The site's text
          // defaults give every list room for its markers on the inline
          // start, in the page's sheet at the same weight as the look rule
          // hoisted before it, so they would win; a part's own rule comes
          // after them and keeps the Dropdown value.
          padding: {
            blockStart: "var(--nx-pb-menu-dropdown-padding)",
            blockEnd: "var(--nx-pb-menu-dropdown-padding)",
            inlineStart: "var(--nx-pb-menu-dropdown-padding)",
            inlineEnd: "var(--nx-pb-menu-dropdown-padding)",
          },
          color: { $token: "color.text" },
        },
      },
    },
  },
} as const;

/**
 * A name made safe for an id and a CSS anchor name: letters and digits as
 * they are, anything else (a "-" too) as `_<hex>_`, so two different names
 * never meet in one, and a "-" between two of them can't be read as part of
 * either.
 */
function safeName(name: string): string {
  return name.replace(
    /[^A-Za-z0-9]/g,
    character => `_${character.codePointAt(0)?.toString(16) ?? ""}_`
  );
}

/**
 * The stem a menu's dropdown ids and anchor names are made from: its node,
 * and inside a list the entry's position too, since a list draws one copy
 * of the node per entry. Each is made safe on its own and joined by "-",
 * which neither then holds.
 */
export function menuStemOf(
  nodeId: string,
  itemPosition: string | undefined
): string {
  return itemPosition === undefined
    ? safeName(nodeId)
    : `${safeName(nodeId)}-${safeName(itemPosition)}`;
}

/** The part classes a link or a toggle wears for its mark. */
function markedClass(
  base: string,
  mark: MenuMark,
  partClass: (name: string) => string
): string {
  if (mark === "current") return `${base} ${partClass("current-link")}`;
  if (mark === "area") return `${base} ${partClass("current-area")}`;
  return base;
}

/**
 * What the canvas marks a link's label with, by its link's id, so the editor
 * can open its row and edit its words in place; `undefined` wherever no
 * addresses are asked for, as on the published page, which carries none.
 */
export type MenuLabelMark =
  | ((id: string) => Readonly<Record<string, string>>)
  | undefined;

function MenuAnchor({
  drawn,
  partClass,
  labelMark,
  linkComponent,
}: {
  readonly drawn: DrawnMenuLink;
  readonly partClass: (name: string) => string;
  readonly labelMark: MenuLabelMark;
  readonly linkComponent: LinkComponent | undefined;
}): ReactElement {
  const attributes = {
    ...labelMark?.(drawn.id),
    className: markedClass(partClass("link"), drawn.mark, partClass),
    // The page being read, for a screen reader; "Current page link" is a look
    // only, since the page is not the one the link leads to.
    ...(drawn.mark === "current" ? { "aria-current": "page" as const } : {}),
  };
  // A link with nowhere to go stays an anchor with no address, as before; a
  // page of the site moves without a reload where the route turned it on.
  return drawn.link === undefined
    ? createElement("a", attributes, drawn.label)
    : drawLink(linkComponent, { ...drawn.link, ...attributes }, drawn.label);
}

/**
 * One of the menu's items. A top with sub-links draws, in this order: its
 * link (where it has one), the button that opens its dropdown, the fold a
 * browser with no popover shows instead, and the list itself.
 *
 * `stem` and `index` name the list (its id, and the anchor its item gives
 * it), unique on the page.
 */
export function MenuItem({
  item: { top, children },
  stem,
  index,
  partClass,
  labelMark,
  linkComponent,
}: {
  readonly item: DrawnMenuItem;
  readonly stem: string;
  readonly index: number;
  readonly partClass: (name: string) => string;
  readonly labelMark: MenuLabelMark;
  /** The route's link component, for a page of the site (`link-element`). */
  readonly linkComponent?: LinkComponent;
}): ReactElement {
  if (children.length === 0) {
    return (
      <li className={partClass("item")}>
        <MenuAnchor
          drawn={top}
          partClass={partClass}
          labelMark={labelMark}
          linkComponent={linkComponent}
        />
      </li>
    );
  }
  const id = `nx-menu-${stem}-${index}`;
  const anchor = `--${id}`;
  const hasLink = top.link !== undefined;
  // A top that is a link keeps its mark on the link; a label-only top's
  // buttons carry it, so the highlight shows while its dropdown is shut.
  const toggleClass = hasLink
    ? partClass("toggle")
    : markedClass(partClass("toggle"), top.mark, partClass);
  const foldClass = hasLink
    ? partClass("fold")
    : markedClass(partClass("fold"), top.mark, partClass);
  const moreIn = `More in ${top.label}`;
  return (
    <li
      className={partClass("item")}
      style={{ anchorName: anchor }}
      {...{ [SUB_ATTRIBUTE]: "" }}
    >
      {/* Hoisted and deduped by React: one copy per page. */}
      <style href={MENU_DROPDOWN_STYLE_KEY} precedence="default">
        {MENU_DROPDOWN_CSS}
      </style>
      {hasLink ? (
        <MenuAnchor
          drawn={top}
          partClass={partClass}
          labelMark={labelMark}
          linkComponent={linkComponent}
        />
      ) : null}
      <button
        type="button"
        className={toggleClass}
        popoverTarget={id}
        // Beside a link, the arrow is named for what it opens; a label-only
        // top is named by its label.
        {...(hasLink ? { "aria-label": moreIn } : {})}
        {...{ [TOGGLE_ATTRIBUTE]: "" }}
      >
        {/* A label-only top's words, marked on the canvas in a span of
            their own, so they are edited in place without its caret. */}
        {hasLink ? null : labelMark === undefined ? (
          top.label
        ) : (
          <span {...labelMark(top.id)}>{top.label}</span>
        )}
        <span aria-hidden="true" {...{ [CARET_ATTRIBUTE]: "" }} />
      </button>
      <details {...{ [FOLD_ATTRIBUTE]: "" }}>
        <summary className={foldClass}>
          {/* Beside the top's own link only the caret shows; its name is
              read, not shown, as the desktop arrow's is. */}
          {hasLink ? (
            <span {...{ [VISUALLY_HIDDEN_ATTRIBUTE]: "" }}>{moreIn}</span>
          ) : labelMark === undefined ? (
            top.label
          ) : (
            <span {...labelMark(top.id)}>{top.label}</span>
          )}
        </summary>
      </details>
      <ul
        id={id}
        popover="auto"
        className={partClass("dropdown")}
        style={{ positionAnchor: anchor }}
        {...{ [DROPDOWN_ATTRIBUTE]: "" }}
      >
        {children.map(child => (
          <li key={child.id} className={partClass("item")}>
            <MenuAnchor
              drawn={child}
              partClass={partClass}
              labelMark={labelMark}
              linkComponent={linkComponent}
            />
          </li>
        ))}
      </ul>
    </li>
  );
}
