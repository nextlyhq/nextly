/**
 * The Menu's checks: a link to a page that is gone or not published, a link
 * with nothing to show for it (no label and no page title), and two menus
 * on one page that screen readers would call by the same name.
 *
 * Each finding on a link opens that link's row in Content › Links (the
 * ask's `item`); a menu in the site's header or footer opens that region's
 * own editor, where its links are changed. Where each picked page stands is
 * a fact the caller reads once for the page (`linkedPages`); without it, no
 * picked page is judged, so a page is never called gone for a read that
 * didn't answer.
 *
 * @module page-checks/menu-checks
 */
import { walkNodes, type BlockNode } from "@nextlyhq/blocks-engine";
import { menuLinksOf, type MenuLink } from "@nextlyhq/blocks-react";

import {
  drawsNoWords,
  goesNowhere,
  refKey,
} from "../inspector/content/menu-link-edits";

import type {
  PageCheck,
  PageCheckResult,
  ResolvedPage,
  ResolvedRegion,
} from "./page-checks";

/** The Menu block's type, as stored on its node. */
const MENU_TYPE = "core/menu";

/** What a Menu is called where the author named it nothing. */
const HEADER_NAME = "Main menu";
const OTHER_NAME = "Menu";

/** A menu where it is drawn: on the page, or in the site's header or footer. */
interface PlacedMenu {
  readonly node: BlockNode;
  readonly region?: ResolvedRegion;
}

/** Every Menu the page shows, the header's first, then the page's, then the footer's. */
function menusOf(page: ResolvedPage): PlacedMenu[] {
  const inRegions = (area: "header" | "footer"): PlacedMenu[] =>
    page.regions
      .filter(region => region.area === area)
      .flatMap(region => {
        const found: PlacedMenu[] = [];
        walkNodes(region.document.nodes, node => {
          if (node.type === MENU_TYPE) found.push({ node, region });
        });
        return found;
      });
  const own: PlacedMenu[] = [];
  walkNodes(page.drawn as BlockNode[], node => {
    if (node.type === MENU_TYPE) own.push({ node });
  });
  return [...inRegions("header"), ...own, ...inRegions("footer")];
}

/** Where a finding points: the link's row, or the region's own editor. */
function pointAt(
  menu: PlacedMenu,
  fix: {
    readonly tab: "content" | "advanced";
    readonly id: string;
    readonly item?: string;
  }
): Pick<PageCheckResult, "nodeId" | "fix" | "opens"> {
  if (menu.region !== undefined) {
    return menu.region.edit === undefined ? {} : { opens: menu.region.edit };
  }
  return { nodeId: menu.node.id, fix };
}

/** " in the site header", for a menu drawn there; nothing on the page. */
function whereOf(menu: PlacedMenu): string {
  return menu.region === undefined ? "" : ` in the site ${menu.region.area}`;
}

/** What one link of one menu is found to need. */
function linkFinding(
  menu: PlacedMenu,
  link: MenuLink,
  page: ResolvedPage,
  top: boolean
): PageCheckResult | undefined {
  const at = pointAt(menu, { tab: "content", id: "links", item: link.id });
  const where = whereOf(menu);
  const picked =
    link.entryCollection !== undefined && link.entryId !== undefined
      ? page.facts.linkedPages?.get(refKey(link.entryCollection, link.entryId))
      : undefined;
  if (picked === null) {
    return {
      ...at,
      part: `link:${link.id}:missing`,
      what: `Menu link goes to a page that isn’t there${where}`,
      why: "The page was deleted, or you can’t open it, so the link is left out of the menu on the site.",
      todo: "Pick another page for it in Links, or remove it.",
    };
  }
  if (picked !== undefined && !picked.published) {
    return {
      ...at,
      part: `link:${link.id}:unpublished`,
      what: `Menu link goes to a page that isn’t published${where}`,
      why: "Visitors can’t open the page yet, so the link is hidden on the site until it is published.",
      todo: "Publish the page, or pick another one in Links.",
    };
  }
  // Nowhere to go is said first: a label written for it would not bring it
  // back. One answer with the Links row's.
  // A top link opens its dropdown where one of its sub-links is drawn: one
  // this check says nothing of (an unread page counts as drawn).
  const opensDropdown =
    top &&
    link.children.some(
      child => linkFinding(menu, child, page, false) === undefined
    );
  if (goesNowhere(link, opensDropdown)) {
    return {
      ...at,
      part: `link:${link.id}:unlinked`,
      what: `Menu link has no address${where}`,
      why: "There is nowhere for it to go, so it is left out of the menu on the site.",
      todo: "Pick a page or paste a link for it in Links.",
    };
  }
  // A picked page's title stands in for an empty label; where it has none,
  // or the link is typed, nothing does. One answer with the Links row's.
  if (drawsNoWords(link, picked)) {
    return {
      ...at,
      part: `link:${link.id}:unlabelled`,
      what: `Menu link has no label${where}`,
      why: "There are no words to show for it, so it is left out of the menu on the site.",
      todo: "Write a label for it in Links.",
    };
  }
  return undefined;
}

/** Every Menu link that goes nowhere a visitor can follow, or has no words. */
export const MENU_LINKS_CHECK: PageCheck = {
  id: "menu-links",
  group: "content",
  run: page =>
    menusOf(page).flatMap(menu =>
      menuLinksOf(menu.node.props.links)
        .flatMap(link => [
          { link, top: true },
          ...link.children.map(child => ({ link: child, top: false })),
        ])
        .flatMap(({ link, top }) => {
          const found = linkFinding(menu, link, page, top);
          return found === undefined ? [] : [found];
        })
    ),
};

/**
 * Whether a link may be drawn on the published page, as the block decides:
 * it needs somewhere to go and words to show. A picked page visitors can
 * read goes to its address and lends its title to an empty label; one that
 * is gone or not published goes nowhere, so only a typed address and label
 * stand in. A picked page whose standing wasn't read counts as drawn.
 */
function mayDraw(link: MenuLink, page: ResolvedPage): boolean {
  const typed = link.href !== undefined && link.label !== "";
  if (link.entryCollection === undefined || link.entryId === undefined) {
    return typed;
  }
  const picked = page.facts.linkedPages?.get(
    refKey(link.entryCollection, link.entryId)
  );
  if (picked === undefined) return true;
  if (picked === null || !picked.published) return typed;
  return link.label !== "" || picked.title.trim() !== "";
}

/** The name screen readers call a menu by, as the block draws it. */
function spokenName(menu: PlacedMenu): string {
  const own = menu.node.props.ariaLabel;
  if (typeof own === "string" && own.trim() !== "") return own.trim();
  return menu.region?.area === "header" ? HEADER_NAME : OTHER_NAME;
}

/** Two menus or more on one page that screen readers call by one name. */
export const MENU_NAMES_CHECK: PageCheck = {
  id: "menu-names",
  group: "accessibility",
  run: page => {
    // A menu none of whose links is drawn draws nothing, so it has no name
    // to share; a sub-link stands in for a top link that goes, so any one
    // drawn link draws the menu.
    const drawn = menusOf(page).filter(menu =>
      menuLinksOf(menu.node.props.links)
        .flatMap(link => [link, ...link.children])
        .some(link => mayDraw(link, page))
    );
    const seen = new Map<string, PlacedMenu>();
    const found: PageCheckResult[] = [];
    for (const menu of drawn) {
      const name = spokenName(menu);
      const key = name.toLowerCase();
      if (!seen.has(key)) {
        seen.set(key, menu);
        continue;
      }
      found.push({
        ...pointAt(menu, { tab: "advanced", id: "ariaLabel" }),
        part: "same-name",
        what: `Two menus are both called ${name}`,
        why: "Screen reader users move between a page’s menus by their names, so two with one name can’t be told apart.",
        todo: "Give one another name in Advanced.",
      });
    }
    return found;
  },
};
