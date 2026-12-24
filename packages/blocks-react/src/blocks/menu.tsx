/**
 * The Menu block: a site's navigation, drawn as a named landmark holding a
 * list of links, with no script.
 *
 * Its links are stored in the block (`menu-links.ts`). A picked page's
 * title and address are read when the page is drawn, all of a menu's
 * entries in one batch per collection, as the visitor reads them, so a
 * renamed page shows its new title and address, and a deleted, unpublished
 * or withheld page's link is left out. The link to the page being read is
 * marked for sight and for screen readers, and a link the page sits under
 * gets the "Current page link" look (`menu-marks.ts`).
 *
 * A top link's sub-links open in a dropdown on a click, a tap or the
 * keyboard, with no script (`menu-dropdown.tsx`); a browser with no popover
 * lists them under their top link instead.
 *
 * Below the screen size its author chose, its links fold into a "☰" button
 * that opens them as a panel over the page, with no script
 * (`menu-phone.tsx`).
 *
 * A Menu with no link to draw draws nothing on the page a visitor is
 * served. Where an author is looking (the editor's canvas), it draws an empty
 * landmark box instead, which the editor draws its first question and its
 * empty state over. A new site's starter Menu, made before the site had any
 * page, draws grey sample links there instead, until its links are first
 * written.
 *
 * @module blocks/menu
 */
import { type BlockDefinition, defineBlock } from "@nextlyhq/blocks-engine";
import type { ReactElement } from "react";

import type { BlockRenderArgs, PageContext } from "../context";
import { PROP_ATTRIBUTE } from "../editor-markers";
import { outlineAreaOf, outlineScreenSizesOf } from "../outline";

import { INTERACTIVE } from "./categories";
import {
  MENU_DROPDOWN_PARTS,
  MenuItem,
  menuStemOf,
  type DrawnMenuItem as DrawnItem,
  type DrawnMenuLink as DrawnLink,
} from "./menu-dropdown";
import {
  everyLink,
  MENU_LINKS_PROP,
  menuLabelProp,
  menuLinksOf,
  type MenuLink,
} from "./menu-links";
import { MENU_LOOK_DEFAULTS, MenuLooks } from "./menu-looks";
import { markOf, topMarkOf } from "./menu-marks";
import {
  MENU_PHONE_PARTS,
  MenuRules,
  PHONE_MENU_ALWAYS,
  PHONE_MENU_NEVER,
  PhoneMenu,
  menuLandmarkAttributes,
  phoneMenuWidthOf,
  type PhoneMenuSetup,
} from "./menu-phone";
import { addressLinkFor, linksToEntry, readClaimOf, text, url } from "./props";

/** The block's type, as stored on its node. */
const MENU_BLOCK = "core/menu";

/**
 * The landmark's name where the author gave none: "Main menu" in the site
 * header, which is the site's main navigation on every page, "Menu"
 * anywhere else.
 */
const HEADER_MENU_NAME = "Main menu";
const MENU_NAME = "Menu";

/**
 * What marks an empty Menu's box on the canvas, which the editor finds to
 * draw its empty state over, by why it is empty: `none` for a Menu with no
 * links, `hidden` for one whose every link is left out of the page (each to
 * a page that is gone or not published, or with nothing to name it by).
 * Never drawn on a page a visitor is served. @experimental
 */
export const MENU_EMPTY_ATTRIBUTE = "data-nx-menu-empty";

/**
 * The empty box's height before any rule reaches it: the block's own rules
 * are left out of the stylesheet while it holds no links, and a box of no
 * height is one an author can neither see nor click.
 */
const EMPTY_BOX_HEIGHT = "2.75rem";

/**
 * What a Menu with no link to draw draws: nothing where a visitor reads the
 * page, and an empty landmark box where an author is looking, in the
 * block's own classes, holding no link and no sample words.
 */
function emptyMenu(
  ctx: PageContext,
  className: string,
  why: "none" | "hidden"
): ReactElement | null {
  if (ctx.diagnostics !== true) return null;
  return (
    <nav
      className={className}
      aria-label={MENU_NAME}
      style={{ minBlockSize: EMPTY_BOX_HEIGHT }}
      {...{ [MENU_EMPTY_ATTRIBUTE]: why }}
    />
  );
}

/**
 * The attribute on the sample links' list, which the editor's canvas greys
 * and tags "Sample" by the rule it keeps for a Collection list's samples. Spelled
 * as that block spells it; the canvas sheet's test draws both blocks to find
 * it, so the spellings cannot drift apart unseen.
 */
const SAMPLE_ATTRIBUTE = "data-nx-list-sample";

/** The room above the sample links that the canvas's "Sample" tag takes. */
const SAMPLE_TAG_ROOM = "1.125rem";

/** What the sample links read: stand-ins for the pages a site will have. */
const SAMPLE_LABELS = ["Page 1", "Page 2", "Page 3"] as const;

/**
 * Whether a Menu draws sample links where an author is looking: one stored
 * asking for them, whose links were never written. Any write of its links,
 * even one that empties them, stores the list, so a Menu an author emptied
 * shows the empty state, not samples.
 */
function drawsSamples(props: MenuProps): boolean {
  return props.samplesWhenEmpty === true && props.links === undefined;
}

/**
 * A starter Menu's sample links, where an author is looking: three grey
 * stand-ins in a list laid out as the menu's links are, tagged "Sample" once
 * by the canvas, as one stand-in menu. The list's top padding is the room
 * the tag takes, so it never covers a word. Not links: there is nothing to
 * follow and nothing is saved. Their layout is written on them, because the
 * block's own rules are left out of the stylesheet while it holds no links.
 * Only on the editor's canvas (`canvas` on the page's context), the page
 * and its header alike: nothing on a page a visitor is served, and nothing
 * in a working-draft preview, which shows the page as it will be published.
 */
function sampleMenu(
  onCanvas: boolean,
  className: string,
  partClass: (part: string) => string,
  name: string
): ReactElement | null {
  if (!onCanvas) return null;
  return (
    <nav className={className} aria-label={name}>
      <ul
        className={partClass("list")}
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          columnGap: "1rem",
          rowGap: "0.5rem",
          listStyleType: "none",
          margin: 0,
          padding: 0,
          paddingBlockStart: SAMPLE_TAG_ROOM,
        }}
        {...{ [SAMPLE_ATTRIBUTE]: "" }}
      >
        {SAMPLE_LABELS.map(label => (
          <li key={label} className={partClass("item")}>
            <span
              className={partClass("link")}
              style={{ display: "inline-flex", minHeight: "24px" }}
            >
              {label}
            </span>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/**
 * The menu's name for screen readers: the author's, else "Main menu" in the
 * site header and "Menu" anywhere else.
 */
function menuNameOf(props: MenuProps, ctx: PageContext): string {
  return (
    text(props.ariaLabel).trim() ||
    (outlineAreaOf(ctx.outline) === "header" ? HEADER_MENU_NAME : MENU_NAME)
  );
}

/** A Menu's props, as stored. @experimental */
export interface MenuProps {
  /** Its links, each a record `menuLinksOf` reads. */
  links?: readonly Readonly<Record<string, unknown>>[];
  /** Its name for screen readers, in place of "Main menu" or "Menu". */
  ariaLabel?: string;
  /**
   * Where "☰" shows: a screen size's id (that size and smaller), `never` or
   * `always`. Unset, or a size the site no longer has: the first screen size
   * below Desktop.
   */
  phoneMenuOn?: string;
  /** Whether "☰" shows the word Menu beside it; on unless set false. */
  showMenuWord?: boolean;
  /** Where the phone panel opens: below the header (the default), or full screen. */
  phoneMenuOpens?: "below" | "full";
  /** How its links are laid out: across (the default), or down. */
  direction?: "across" | "down";
  /**
   * Set by a new site's starter header on a Menu it made before the site had
   * any page: while its links were never written, the editor's canvas draws
   * grey sample links in its place, as a starter list of pages did. Never
   * shown in the panel; the published page draws nothing for it.
   * @experimental
   */
  samplesWhenEmpty?: boolean;
}

/** An entry a link names, by reference. */
interface EntryRef {
  readonly collection: string;
  readonly id: string;
}

/** Where an entry's link goes, and its title, as the page reads them. */
interface ResolvedEntry {
  readonly path: string;
  readonly title?: string;
}

function keyOf(ref: EntryRef): string {
  return `${ref.collection}\u0000${ref.id}`;
}

function refOf(link: MenuLink): EntryRef | undefined {
  if (!linksToEntry(link)) return undefined;
  return { collection: text(link.entryCollection), id: text(link.entryId) };
}

/** The entry the page draws, where it is one of a collection's. */
function pageRefOf(ctx: PageContext): EntryRef | undefined {
  const id: unknown = ctx.entry?.id;
  const collection = text(ctx.entryCollection);
  if (collection === "") return undefined;
  if (typeof id !== "string" && typeof id !== "number") return undefined;
  return { collection, id: String(id) };
}

/**
 * Every entry asked, resolved at once: through the host's batch, which reads
 * them as the visitor does and gives their titles, else one by one through
 * `resolveEntryPath`, untitled. A failed read answers nothing for its
 * entries, as a link that does not resolve.
 */
async function resolveEntries(
  ctx: PageContext,
  refs: readonly EntryRef[],
  claim: ReturnType<typeof readClaimOf>
): Promise<Map<string, ResolvedEntry | null>> {
  const answers: readonly (ResolvedEntry | null)[] =
    ctx.resolveEntryLinks === undefined
      ? await Promise.all(
          refs.map(async ({ collection, id }) => {
            const path = await ctx
              .resolveEntryPath(collection, id, claim)
              .catch(() => null);
            return path === null ? null : { path };
          })
        )
      : await ctx
          .resolveEntryLinks(refs, claim)
          .catch(() => refs.map(() => null));
  return new Map(refs.map((ref, at) => [keyOf(ref), answers[at] ?? null]));
}

/**
 * A link as the page draws it. A picked entry's address beats a typed one,
 * as for every linking block, and its title fills an empty label; a typed
 * label always wins. An entry that resolves to nothing gives no address and
 * no title, so its link is left out unless a typed address stands in.
 */
function drawnLinkOf(
  link: MenuLink,
  resolved: ReadonlyMap<string, ResolvedEntry | null>,
  page: { readonly ref: EntryRef | undefined; readonly own: string | undefined }
): DrawnLink {
  const ref = refOf(link);
  const entry = ref === undefined ? null : (resolved.get(keyOf(ref)) ?? null);
  const fromEntry = url(entry?.path);
  const attributes = addressLinkFor({
    ...(link.target === undefined ? {} : { target: link.target }),
    ...(link.rel === undefined ? {} : { rel: link.rel }),
    ...((fromEntry ?? link.href) === undefined
      ? {}
      : { href: fromEntry ?? link.href }),
  });
  const title = fromEntry === undefined ? "" : text(entry?.title).trim();
  return {
    id: link.id,
    link: attributes,
    label: link.label === "" ? title : link.label,
    mark: markOf({
      // Only where the link goes to the picked entry: a typed address
      // standing in for an entry that cannot be read is judged by itself.
      picksThisPage:
        fromEntry !== undefined &&
        ref !== undefined &&
        page.ref !== undefined &&
        keyOf(ref) === keyOf(page.ref),
      href: attributes?.href,
      own: page.own,
    }),
  };
}

/** Whether a drawn link can be followed and has a name. */
function isDrawable(drawn: DrawnLink): boolean {
  return drawn.link !== undefined && drawn.label !== "";
}

/**
 * A top link as it is drawn, with its sub-links:
 * - with no sub-links left, a link it can follow, else nothing (a dropdown
 *   whose every sub-link went goes with them);
 * - with sub-links, its link where it has one, else its label alone opens
 *   them;
 * - with sub-links and nothing to name it by (its picked page gone, no
 *   label), its link is left out and its sub-links stand in its place, so a
 *   page that goes never takes the pages under it with it.
 */
function drawnItemsOf(top: DrawnLink, children: DrawnLink[]): DrawnItem[] {
  const kept = children.filter(isDrawable);
  if (kept.length === 0) return isDrawable(top) ? [{ top, children: [] }] : [];
  if (top.label === "")
    return kept.map(child => ({ top: child, children: [] }));
  return [
    {
      top: {
        ...top,
        mark: topMarkOf(
          top.mark,
          kept.map(child => child.mark)
        ),
      },
      children: kept,
    },
  ];
}

async function renderMenu({
  props,
  className,
  partClass,
  ctx,
  node,
  markProp,
}: BlockRenderArgs<MenuProps>): Promise<ReactElement | null> {
  const links = menuLinksOf(props.links);
  // An empty menu draws nothing on the page: no empty landmark, and no
  // sample link stands in. The canvas gets its box, or a starter Menu's
  // samples.
  if (links.length === 0) {
    return drawsSamples(props)
      ? sampleMenu(
          ctx.canvas === true,
          className,
          partClass,
          menuNameOf(props, ctx)
        )
      : emptyMenu(ctx, className, "none");
  }
  const pageRef = pageRefOf(ctx);
  // Every picked entry and the page's own, in one ask: the page's address
  // is what a typed link and the "Current page link" look compare with.
  const asked = new Map<string, EntryRef>();
  for (const ref of [
    ...everyLink(links).map(refOf),
    ...(pageRef === undefined ? [] : [pageRef]),
  ]) {
    if (ref !== undefined) asked.set(keyOf(ref), ref);
  }
  const resolved = await resolveEntries(
    ctx,
    [...asked.values()],
    readClaimOf(node)
  );
  const page = {
    ref: pageRef,
    // An entry's own address, read with the links; a page written in code
    // names its own (`pageAddress`), as the site frame's `path`.
    own:
      pageRef === undefined
        ? ctx.pageAddress
        : resolved.get(keyOf(pageRef))?.path,
  };
  const items = links.flatMap(link =>
    drawnItemsOf(
      drawnLinkOf(link, resolved, page),
      link.children.map(child => drawnLinkOf(child, resolved, page))
    )
  );
  // Every link gone (each to a deleted or hidden page): nothing, as empty.
  if (items.length === 0) return emptyMenu(ctx, className, "hidden");
  const name = menuNameOf(props, ctx);
  // What the menu's dropdowns and panel are named by, unique on the page.
  const stem = menuStemOf(node.id, ctx.itemPosition);
  // Where the editor asked for node addresses (its canvas), each link's
  // label is named by its link, as the canvas's own values are; nowhere else.
  const labelMark =
    markProp === undefined
      ? undefined
      : (id: string) => ({ [PROP_ATTRIBUTE]: menuLabelProp(id) });
  const list = (
    <ul className={partClass("list")}>
      {items.map((item, index) => (
        <MenuItem
          key={item.top.id}
          item={item}
          stem={stem}
          index={index}
          partClass={partClass}
          labelMark={labelMark}
          {...(ctx.link === undefined ? {} : { linkComponent: ctx.link })}
        />
      ))}
    </ul>
  );
  const phone = phoneSetupOf(props, ctx, stem);
  return (
    <nav
      className={className}
      aria-label={name}
      {...menuLandmarkAttributes(phone, props.direction === "down")}
    >
      <MenuRules />
      <MenuLooks partClass={partClass} />
      {phone === undefined ? (
        list
      ) : (
        <PhoneMenu
          setup={phone}
          buttonClass={partClass("menu-button")}
          panelClass={partClass("phone-menu")}
          closeClass={partClass("close")}
          list={list}
        />
      )}
    </nav>
  );
}

/**
 * How a menu's phone menu is drawn, or `undefined` for none: "Never", or no
 * screen size known to show it at. The screen sizes are the ones the page's
 * styles are compiled under, so "☰" shows where the site's sizes say.
 */
function phoneSetupOf(
  props: MenuProps,
  ctx: PageContext,
  stem: string
): PhoneMenuSetup | undefined {
  const width = phoneMenuWidthOf(
    props.phoneMenuOn,
    outlineScreenSizesOf(ctx.outline)
  );
  if (width === "never") return undefined;
  // Node ids are unique only within one part of the page, so a header's and
  // a footer's menus may share one: the panel's id names the part too.
  const area = outlineAreaOf(ctx.outline);
  return {
    width,
    panelId: `nx-menu-${area}-${stem}-panel`,
    // "Below the header" only where there is one above it: a menu elsewhere
    // may sit low on the screen, with no room under it.
    opens:
      props.phoneMenuOpens === "full"
        ? "full"
        : area === "header"
          ? "below"
          : "top",
    showWord: props.showMenuWord !== false,
  };
}

/** No space a reset stylesheet would leave around a list. */
const NO_MARGIN = {
  blockStart: "0",
  blockEnd: "0",
  inlineStart: "0",
  inlineEnd: "0",
} as const;

/**
 * The menu's parts, each styled from what the site already says: no colour
 * or font of their own, so a new menu takes the site's text colour and type
 * in light and dark alike. A link is at least 24px each way, a target a
 * pointer can hit; the current link is underlined, and a link to the area
 * the page sits in more lightly.
 */
const MENU_PARTS = {
  list: {
    baseStyles: {
      base: {
        base: {
          display: "flex",
          flexWrap: "wrap",
          alignItems: "flex-start",
          // Its gap and alignment are the Menu's own values (`menu-looks.tsx`).
          listStyleType: "none",
          margin: NO_MARGIN,
          padding: { inlineStart: "0" },
        },
      },
    },
  },
  item: {
    baseStyles: { base: { base: { margin: NO_MARGIN } } },
  },
  link: {
    baseStyles: {
      base: {
        base: {
          display: "inline-flex",
          alignItems: "center",
          minHeight: "24px",
          minWidth: "24px",
          textDecoration: "none",
        },
      },
      hover: { base: { textDecoration: "underline 1px" } },
    },
  },
  "current-link": {
    baseStyles: {
      base: { base: { textDecoration: "underline 2px" } },
    },
  },
  "current-area": {
    baseStyles: { base: { base: { textDecoration: "underline 1px" } } },
  },
  ...MENU_DROPDOWN_PARTS,
  ...MENU_PHONE_PARTS,
} as const;

/** What a new Menu stores: no links, so nothing is saved as sample content. */
const NEW_MENU_PROPS: MenuProps = { links: [] };

// Defined against the ENGINE's `defineBlock`, as every core block is, so the
// library carries no dependency on the plugin SDK.
export const menu: BlockDefinition<MenuProps, PageContext> = defineBlock({
  name: MENU_BLOCK,
  version: 1,
  // What an author reads, in the Add panel and the block card: one plain line.
  description: "Links to your site's pages, for a header or a footer.",
  editor: {
    label: "Menu",
    icon: "link",
    category: INTERACTIVE,
    keywords: ["menu", "nav", "navigation", "links", "header"],
  },
  parts: MENU_PARTS,
  // Its parts' looks, as Style values on the menu itself: defaults from the
  // site's variables.
  baseStyles: MENU_LOOK_DEFAULTS,
  props: {
    links: MENU_LINKS_PROP,
    // The Phone menu section's words are short enough for the panel's label
    // column: "Collapse at" a screen size, "Show 'Menu' label" beside the
    // ☰ button, and how the menu "Opens".
    phoneMenuOn: {
      section: "Phone menu",
      label: "Collapse at",
      type: "select",
      // Drawn by the editor with the site's own screen sizes among these.
      display: "menu-phone-on",
      // The site's own screen sizes join these where the editor offers them;
      // left unset, the first screen size below Desktop.
      options: [PHONE_MENU_NEVER, PHONE_MENU_ALWAYS],
      optionLabels: {
        [PHONE_MENU_NEVER]: "Never",
        [PHONE_MENU_ALWAYS]: "All screen sizes",
      },
    },
    showMenuWord: {
      section: "Phone menu",
      label: "Show 'Menu' label",
      type: "checkbox",
      whenUnset: true,
    },
    phoneMenuOpens: {
      section: "Phone menu",
      label: "Opens",
      type: "select",
      options: ["below", "full"],
      optionLabels: { below: "Below the header", full: "Full screen" },
      whenUnset: "below",
    },
    direction: {
      label: "Direction",
      type: "select",
      options: ["across", "down"],
      optionLabels: { across: "Across", down: "Down" },
      hint: "Down suits a footer or a side menu.",
      whenUnset: "across",
    },
    ariaLabel: {
      label: "Screen reader label",
      hint: 'Left empty, it is "Main menu" in the site header and "Menu" elsewhere.',
      type: "text",
      group: "advanced",
    },
  },
  defaultProps: NEW_MENU_PROPS,
  example: { props: NEW_MENU_PROPS },
  supports: {
    typography: true,
    color: true,
    spacing: true,
    dimensions: true,
    background: true,
    border: true,
    // A box casts a shadow, as every block with a Border but the line does.
    shadow: true,
    effects: true,
    position: true,
    // Its parts: links in each state, the current link and area, a
    // dropdown, the ☰ button and the phone panel.
    menu: true,
  },
  // A navigation landmark of links: flow content that is interactive.
  contentModel: () => ({ is: ["flow", "interactive"] }),
  // With no links it draws nothing, so its rules are left out too.
  rendersNothing: props => menuLinksOf(props.links).length === 0,
  render: renderMenu,
});
