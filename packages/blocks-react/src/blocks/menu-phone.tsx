/**
 * A Menu's phone menu: below the screen size its author chose, the links
 * fold into a "☰" button, which opens them as a panel over the page, with
 * no script.
 *
 * The browser's own parts do all of it:
 * - the panel is the list's own wrapper, a `popover="auto"` that "☰" names
 *   (`popovertarget`). So the links are in the markup once, and a screen
 *   reader never meets them twice. Escape and a click outside close it, and
 *   Escape gives focus back to "☰". "☰" says whether the panel is open;
 * - "Close" is the panel's first control, carries `autofocus`, so focus moves
 *   to it as the panel opens, and hides the panel
 *   (`popovertargetaction="hide"`);
 * - above the chosen size the rules draw the wrapper in place (the browser's
 *   own rule would hide a shut popover), and hide "☰" and "Close";
 * - in the panel, each dropdown's sub-links fold under the `<details>` beside
 *   their list (`menu-dropdown.tsx`), drawn in the panel's flow;
 * - while it is open, the page behind doesn't scroll (a `:has()` rule).
 *
 * Every browser starts from a plain list, drawn in place at every width, a
 * column below the chosen size: no "☰" and no "Close", which would do
 * nothing in a browser with no popover (Firefox ESR 115). Only a
 * `@supports selector(:popover-open)` block turns the list into the panel.
 *
 * "Below the header" places the panel under the site header with CSS anchor
 * positioning, for a menu in it: under the block holding the menu, the
 * header's top block or its landmark, whichever ends lowest, so under the
 * bar whichever block is Sticky, Fixed or Absolute, and never above the
 * window's top. A menu elsewhere, which may sit anywhere
 * down the screen, and a browser without anchor positioning (Safari 18),
 * open the panel from the window's top.
 *
 * @module blocks/menu-phone
 */
import {
  PAGE_ROOT_CLASS,
  type BlockPart,
  type BreakpointDef,
} from "@nextlyhq/blocks-engine";
import type { ReactElement, ReactNode } from "react";

import { ANCHOR_SUPPORT, POPOVER_SUPPORT } from "./menu-dropdown";

/** Where "☰" shows: never, at every width, or at a screen size and below. */
export type PhoneMenuWidth = "never" | "all" | number;

/** The choices "Show ☰ menu on" stores beside a screen size's id. */
export const PHONE_MENU_NEVER = "never";
export const PHONE_MENU_ALWAYS = "always";

/** Whether a screen size's width is one a media query can use. */
function usableWidth(width: number | undefined): width is number {
  return typeof width === "number" && Number.isFinite(width) && width > 0;
}

/**
 * The screen size "☰" shows at and below, from the author's choice and the
 * site's screen sizes:
 * - "Never" and "All screen sizes" as they say;
 * - a screen size the site has;
 * - none chosen, or one the site no longer has: the default, the first
 *   screen size below Desktop (the widest that has a width), so a menu
 *   follows a site that changes its sizes;
 * - no screen size known at all (a site that defines none, or a document
 *   drawn on its own): never, so the links show at every width rather than
 *   at a width made up here.
 *
 * The one rule: the width the rules are written at ({@link phoneMenuWidthOf}),
 * the choice the editor shows, and where a removed size's Menus go are all
 * read from it.
 *
 * @experimental
 */
export function phoneMenuSizeOf(
  choice: unknown,
  sizes: readonly BreakpointDef[] | undefined
): BreakpointDef | "never" | "all" {
  if (choice === PHONE_MENU_NEVER) return "never";
  if (choice === PHONE_MENU_ALWAYS) return "all";
  const widths = (sizes ?? []).filter(size => usableWidth(size.maxWidth));
  const chosen = widths.find(size => size.id === choice);
  if (chosen !== undefined) return chosen;
  let widest: BreakpointDef | undefined;
  for (const size of widths) {
    if (widest === undefined || (size.maxWidth ?? 0) > (widest.maxWidth ?? 0)) {
      widest = size;
    }
  }
  return widest ?? "never";
}

/**
 * Where "☰" shows: never, at every width, or at the width of the screen size
 * {@link phoneMenuSizeOf} answers, and below.
 *
 * @experimental
 */
export function phoneMenuWidthOf(
  choice: unknown,
  sizes: readonly BreakpointDef[] | undefined
): PhoneMenuWidth {
  const size = phoneMenuSizeOf(choice, sizes);
  if (size === "never" || size === "all") return size;
  return size.maxWidth ?? "never";
}

/** The markers the rules select by. */
const PHONE = "data-nx-menu-phone";
const OPENS = "data-nx-menu-opens";
const DOWN = "data-nx-menu-down";
const OPEN = "data-nx-menu-open";
const CLOSE = "data-nx-menu-close";
const PANEL = "data-nx-menu-panel";
const BARS = "data-nx-menu-bars";

/**
 * The anchors "Below the header" places the panel under, the lowest bottom of
 * the three, given by the rules below. Not only the `<header>` landmark: a
 * Fixed or Absolute bar takes no room in it, so it is 0px tall at the page's
 * top, and a Fixed bar stays on screen while the landmark scrolls away.
 *
 * - The panel's own anchor: the block the menu sits in, the bar wherever a
 *   header puts it, positioned or not. Firefox shifts a panel by its own
 *   anchor's scroll, and places a Fixed anchor named in `anchor()` as if it
 *   scrolled, so the block most likely to be Fixed is this one.
 */
const HEADER_ANCHOR = "--nx-site-header";

/** The header's top block holding the menu: its whole bar, padding and all. */
const BAR_ANCHOR = "--nx-site-header-bar";

/**
 * The landmark: a host's own padding or rule on it ends the header below
 * the bar.
 */
const REGION_ANCHOR = "--nx-site-header-region";

const BELOW = `[${OPENS}="below"]`;

/** The block a menu that opens below the header sits in. */
const MENU_HOLDER = `[data-nextly-region="header"] :has(>${BELOW})`;

/**
 * The header's top block holding such a menu, at no weight: where the menu
 * sits right in it, the block wears the holder's name, the panel's own
 * anchor. Firefox reads a Sticky element named in `anchor()` where it sits
 * on the page rather than on the screen, so the common header's bar must
 * never be read by name.
 */
const HEADER_BAR = `:where([data-nextly-region="header"]>.${PAGE_ROOT_CLASS}>:is(${BELOW},:has(${BELOW})))`;

/**
 * The rules every menu shares, hoisted once per page:
 * - everywhere: "☰" and "Close" hidden, the wrapper drawn in place
 *   (`display: contents`, so the list lays out as the landmark's own row),
 *   passing on the menu's own text colour, not the one a browser gives a
 *   popover;
 *   Direction's "Down" lays the links in a column;
 * - with popover, the block holding the menu, the header's top block holding
 *   it and its landmark named as the anchors "Below the header" places the
 *   panel under. The rules that make the wrapper a panel at all
 *   are each width's ({@link phoneWidthCss}).
 */
const MENU_PHONE_CSS: string = [
  `[${OPEN}],[${CLOSE}]{display:none;cursor:pointer}`,
  `[${PANEL}]{display:contents;color:inherit}`,
  `[${DOWN}] ul:not([popover]){flex-direction:column;align-items:flex-start}`,
  `[${BARS}]{display:inline-block;box-sizing:border-box;width:1.1em;height:.8em;border-block:2px solid;background:linear-gradient(currentColor,currentColor) center/100% 2px no-repeat}`,
  `@supports ${POPOVER_SUPPORT}{[data-nextly-region="header"]{anchor-name:${REGION_ANCHOR}}${HEADER_BAR}{anchor-name:${BAR_ANCHOR}}${MENU_HOLDER}{anchor-name:${HEADER_ANCHOR}}}`,
].join("");

/** A width's key: the hoisted rules are shared by every menu at one width. */
function widthKey(width: Exclude<PhoneMenuWidth, "never">): string {
  return width === "all" ? "all" : String(width);
}

/**
 * The rules that turn a menu into a phone menu at one width, hoisted once per
 * width per page, scoped to the menus that use it:
 * - with no popover: the list a column, each link and fold 44px tall;
 * - with popover: "☰" and "Close" shown, the wrapper a panel (fixed, from the
 *   window's top, from under the header to the window's bottom where anchor
 *   positioning places it, or the whole screen), shut until "☰" opens it; inside it the list a column,
 *   every link 44px tall, each dropdown's toggle hidden and its fold shown,
 *   its list drawn in the panel's flow while its fold is open; the page held
 *   still while it is open; it fades in, and with reduced motion just
 *   appears.
 */
function phoneWidthCss(width: Exclude<PhoneMenuWidth, "never">): string {
  const key = widthKey(width);
  const at = (rules: string) =>
    width === "all" ? rules : `@media (max-width:${width}px){${rules}}`;
  const menu = `[${PHONE}="${key}"]`;
  const panel = `${menu}>[${PANEL}]`;
  const sub = `${panel} [data-nx-menu-sub]`;
  const fold = `${sub}>[data-nx-menu-fold]`;
  return [
    `@supports not ${POPOVER_SUPPORT}{`,
    at(
      `${menu} ul:not([popover]){flex-direction:column;align-items:stretch}${menu} ul a,${menu} summary{min-height:44px}`
    ),
    `}`,
    `@supports ${POPOVER_SUPPORT}{`,
    at(
      [
        `${menu}>[${OPEN}]{display:inline-flex;align-items:center;gap:.5rem;min-height:44px;min-width:44px}`,
        `${panel}{display:block;box-sizing:border-box;position:fixed;inset:0 0 auto 0;margin:0;width:auto;max-width:none;max-height:100vh;max-height:100dvh;overflow:auto;border-block-width:0 1px;border-inline-width:0;opacity:1;transform:none;transition:opacity 160ms ease,transform 160ms ease}`,
        `${panel}:not(:popover-open){display:none}`,
        // On the panel's own background its links take its text, not the
        // Links colours chosen for the menu's row (a light text on a dark
        // header would vanish): unset here, they fall back to inherit.
        `${panel}{color:var(--nx-pb-menu-panel-color);--nx-pb-menu-link-color:initial;--nx-pb-menu-link-background:initial}`,
        `@starting-style{${panel}:popover-open{opacity:0;transform:translateY(-8px)}}`,
        `${menu}[${OPENS}="full"]>[${PANEL}]{inset:0;height:100vh;height:100dvh;max-height:none}`,
        // Under the block holding the menu, the header's top block or the
        // landmark, whichever ends lowest, and never above the window's
        // top: a header scrolled away would put "Close" and the first links
        // off screen.
        `@supports ${ANCHOR_SUPPORT}{${menu}[${OPENS}="below"]>[${PANEL}]{top:max(0px,anchor(bottom,0px),anchor(${BAR_ANCHOR} bottom,0px),anchor(${REGION_ANCHOR} bottom,0px));bottom:0;height:auto;max-height:none}}`,
        `${panel}>[${CLOSE}]{display:flex;align-items:center;margin-block:0 .5rem;margin-inline:auto 0;min-height:44px;min-width:44px}`,
        `${panel}>ul{flex-direction:column;flex-wrap:nowrap;align-items:stretch;gap:0}`,
        `${panel} ul a,${panel} summary{min-height:44px}`,
        `${sub}>[data-nx-menu-toggle]{display:none}`,
        `${fold}{display:block}`,
        `${fold}+[data-nx-menu-dropdown]{display:none;flex-basis:100%;position:static;inset:auto;margin-block:0 .5rem;margin-inline:1rem 0;width:auto;min-width:0;max-height:none;overflow:visible;box-shadow:none;border:0;padding:0;background:none;opacity:1;transform:none;transition:none}`,
        `${fold}[open]+[data-nx-menu-dropdown]{display:block}`,
        `html:has(${panel}:popover-open){overflow:hidden}`,
        `@media (prefers-reduced-motion:reduce){${panel}{transition:none}@starting-style{${panel}:popover-open{opacity:1;transform:none}}}`,
      ].join("")
    ),
    `}`,
  ].join("");
}

/** What a phone menu is drawn with, worked out by the menu. */
export interface PhoneMenuSetup {
  readonly width: Exclude<PhoneMenuWidth, "never">;
  /** The panel's id, unique on the page. */
  readonly panelId: string;
  /**
   * Where the panel opens: under the site header (a menu in it, "Below the
   * header"), from the window's top (a menu elsewhere), or full screen.
   */
  readonly opens: "below" | "top" | "full";
  /** Whether "☰" shows the word Menu beside it. */
  readonly showWord: boolean;
}

/** The word "☰" is named by, shown beside it unless the author turned it off. */
const MENU_WORD = "Menu";

/** The rules every menu shares, hoisted once per page. */
export function MenuRules(): ReactElement {
  return (
    <style href="nx-menu-phone" precedence="default">
      {MENU_PHONE_CSS}
    </style>
  );
}

/**
 * A phone menu's landmark contents: its width's rules, "☰", and the panel
 * holding "Close" and the menu's list. `list` is drawn once, inside the panel.
 */
export function PhoneMenu({
  setup,
  buttonClass,
  panelClass,
  closeClass,
  list,
}: {
  readonly setup: PhoneMenuSetup;
  readonly buttonClass: string;
  readonly panelClass: string;
  readonly closeClass: string;
  readonly list: ReactNode;
}): ReactElement {
  return (
    <>
      {/* Hoisted and deduped by React: one copy per width per page. */}
      <style
        href={`nx-menu-phone-${widthKey(setup.width)}`}
        precedence="default"
      >
        {phoneWidthCss(setup.width)}
      </style>
      <button
        type="button"
        className={buttonClass}
        popoverTarget={setup.panelId}
        {...(setup.showWord ? {} : { "aria-label": MENU_WORD })}
        {...{ [OPEN]: "" }}
      >
        <span aria-hidden="true" {...{ [BARS]: "" }} />
        {setup.showWord ? MENU_WORD : null}
      </button>
      <div
        id={setup.panelId}
        popover="auto"
        className={panelClass}
        {...(setup.opens === "below"
          ? { style: { positionAnchor: HEADER_ANCHOR } }
          : {})}
        {...{ [PANEL]: "" }}
      >
        <button
          type="button"
          className={closeClass}
          popoverTarget={setup.panelId}
          popoverTargetAction="hide"
          aria-label="Close menu"
          // In the markup, not React's focus call on mount: the browser
          // moves focus to it as the panel opens, with no script.
          {...{ autofocus: "" }}
          {...{ [CLOSE]: "" }}
        >
          Close
        </button>
        {list}
      </div>
    </>
  );
}

/** The attributes a menu's landmark carries for the rules. */
export function menuLandmarkAttributes(
  setup: PhoneMenuSetup | undefined,
  down: boolean
): Record<string, string> {
  return {
    ...(setup === undefined
      ? {}
      : { [PHONE]: widthKey(setup.width), [OPENS]: setup.opens }),
    ...(down ? { [DOWN]: "" } : {}),
  };
}

/**
 * A quiet outlined button: an edge in the site's border colour, and the
 * menu's own type. Its colour, background, corners and padding are the
 * Menu's Style values (`menu-looks.tsx`).
 */
const PLAIN_BUTTON = {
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
  fontFamily: "inherit",
  fontSize: "inherit",
  fontWeight: "inherit",
  lineHeight: "inherit",
} as const;

/**
 * The phone menu's parts, for the Menu to declare among its own, each styled
 * from the site's variables: "☰" and "Close" as quiet outlined buttons, and
 * the panel in the site's text colour with a hairline under it; their
 * colours, corners and padding are the Menu's Style values. None sets
 * `display`, `position` or `margin`: the rules above own those, per width
 * and per browser.
 */
export const MENU_PHONE_PARTS: Readonly<
  Record<"menu-button" | "close" | "phone-menu", BlockPart>
> = {
  "menu-button": { baseStyles: { base: { base: PLAIN_BUTTON } } },
  close: { baseStyles: { base: { base: PLAIN_BUTTON } } },
  "phone-menu": {
    baseStyles: {
      base: {
        base: {
          // The Menu's Phone menu background; its text colour is set only
          // once it is a panel (the width's rules), since on wide screens the
          // wrapper is drawn in place and would recolour the menu's row.
          backgroundColor: "var(--nx-pb-menu-panel-background)",
          border: {
            width: { blockEnd: "1px" },
            style: "solid",
            color: { $token: "color.border" },
          },
        },
      },
    },
  },
} as const;
