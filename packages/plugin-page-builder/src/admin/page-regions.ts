/**
 * The header and footer the editor draws around a page: the canvas's regions,
 * their Layers rows and the cards a selected one shows, from the page's
 * stored values and the choices read. Each part is drawn by the per-part
 * rule (`page-parts-view.ts`): the page's own choice, the set it still
 * names, or the site's default.
 *
 * Pure, so the hook in `page-layout.tsx` only reads and holds the answer.
 *
 * @module admin/page-regions
 */
import {
  PAGE_PARTS,
  regionDocument,
  type BlockDocument,
  type LayoutRegion,
  type RegionArea,
} from "@nextlyhq/blocks-engine";
import { headerAndFooterLabel } from "@nextlyhq/builder";
import type { CanvasRegion, LayersRegionRow } from "@nextlyhq/builder/shell";

import type {
  LayoutChoice,
  LayoutChoicesResponse,
} from "../layout-choices-contract";

import type { LayoutChoicesState } from "./layout-choice-view";
import {
  drawnParts,
  namesUnknownSet,
  type StoredPageParts,
} from "./page-parts-view";

/**
 * What the sidebar card for a selected header or footer is drawn from: the
 * component the region places, the set it comes from, whether it is the
 * site's untouched starter, and which part has changes a visitor does not
 * see yet.
 */
export interface RegionCardFacts {
  readonly area: RegionArea;
  readonly componentId: string;
  /**
   * The header & footer set the region comes from, by id; for a part chosen
   * on its own (`from`), the component's own id.
   */
  readonly setId: string;
  /**
   * The title of the header & footer set the region comes from; for a part
   * chosen on its own, the component's title.
   */
  readonly setTitle: string;
  /**
   * Whose own choice the part is, where it comes from no set: the page's
   * Header (or Footer) row, or the site's default for that part.
   */
  readonly from?: "page" | "site";
  /** Whether that set is the site default, called the site's own. */
  readonly isDefault?: boolean;
  readonly starter: boolean;
  readonly note?: string;
  /**
   * Shown on a Single, which always shows the site default: a different
   * header is chosen in the builder's list of sets, not in its settings.
   */
  readonly single?: true;
}

/**
 * An area of the site's default set that shows nothing, on a page that
 * follows the default: where the canvas draws its "No header yet" band.
 */
export interface EmptyDefaultArea {
  readonly area: RegionArea;
  /** The default set, by id: where a header made or chosen here goes. */
  readonly setId: string;
  readonly setTitle: string;
}

/** The regions drawn around the page, their Layers rows and their cards. */
export interface PageLayoutRegions {
  readonly canvas: readonly CanvasRegion[];
  readonly layers: readonly LayersRegionRow[];
  readonly cards: readonly RegionCardFacts[];
  /** The default's empty areas, while the page follows the default. */
  readonly empty: readonly EmptyDefaultArea[];
  /** Whether the page follows the site default: names no set, not off. */
  readonly followsDefault: boolean;
}

/** What a header or footer is called in the editor. */
export function siteRegionName(area: RegionArea): string {
  return area === "header" ? "Site header" : "Site footer";
}

/** What is drawn before any answer has arrived. */
export const NOTHING_DRAWN: PageLayoutRegions = {
  canvas: [],
  layers: [],
  cards: [],
  empty: [],
  followsDefault: false,
};

/**
 * Whether a page follows the site default for both parts: it chooses neither
 * on its own, names no set and is not switched off.
 */
function followsDefaultOf(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): boolean {
  const parts = drawnParts(stored, choices);
  return (
    parts.header.choice.kind === "default" &&
    parts.footer.choice.kind === "default"
  );
}

/**
 * The default set's areas that show nothing, for the parts a page leaves to
 * the site where the site's own default for that part is left to its default
 * set: where the canvas offers "No header yet". Asked of the PUBLISHED areas
 * the set fills, the ones a visitor gets, so a header still loading is never
 * taken for none. Nothing for a default that is not published or is being
 * removed: no page is drawn inside it.
 */
function emptyDefaultAreasOf(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): readonly EmptyDefaultArea[] {
  const { defaultLayout, siteParts, sitePartsUnreadable } = choices.meta;
  const set = choices.items.find(item => item.id === defaultLayout);
  if (set === undefined || !set.published || set.removal !== undefined) {
    return [];
  }
  const parts = drawnParts(stored, choices);
  // The parts the site chose itself, None or a component, read or not: the
  // default set no longer draws those.
  const own: Readonly<Record<RegionArea, unknown>> = {
    header: siteParts?.noDefaultHeader === true || siteParts?.defaultHeader,
    footer: siteParts?.noDefaultFooter === true || siteParts?.defaultFooter,
  };
  const ownDefault = (area: RegionArea): boolean =>
    sitePartsUnreadable?.[area] === true ||
    (own[area] !== undefined && own[area] !== null && own[area] !== false);
  return PAGE_PARTS.filter(
    area =>
      parts[area].choice.kind === "default" &&
      !ownDefault(area) &&
      !set.areasFilled.includes(area)
  ).map(area => ({ area, setId: set.id, setTitle: set.title }));
}

/** One part drawn on the canvas: its region, and where it comes from. */
interface DrawnRegion {
  readonly region: LayoutRegion;
  /** The set it comes from, while the page or the site still uses one. */
  readonly set: LayoutChoice | undefined;
  readonly source: RegionSource;
  /** Whose choice it is, where it is no set's: the page's or the site's. */
  readonly from: "page" | "site" | undefined;
}

/** The parts the page draws, by the per-part rule, header first. */
function drawnRegionsOf(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): DrawnRegion[] {
  const { meta } = choices;
  const parts = drawnParts(stored, choices);
  return PAGE_PARTS.flatMap((area): DrawnRegion[] => {
    const drawn = parts[area].resolution;
    if (drawn.kind !== "component") return [];
    const region = { area, componentId: drawn.id };
    const set =
      drawn.set === undefined
        ? undefined
        : choices.items.find(item => item.id === drawn.set);
    if (set !== undefined) {
      return [
        {
          region,
          set,
          source: {
            title: set.title,
            isDefault: set.id === meta.defaultLayout,
          },
          from: undefined,
        },
      ];
    }
    const title = meta.partComponents?.[drawn.id]?.title ?? drawn.id;
    const from = drawn.source === "page" ? "page" : "site";
    return [
      {
        region,
        set: undefined,
        source: {
          title,
          isDefault: from === "site",
          ...(from === "page" ? { own: true } : {}),
        },
        from,
      },
    ];
  });
}

/** The regions to draw for `stored`, their Layers rows and their cards. */
export function regionsOf(
  stored: StoredPageParts | undefined,
  state: LayoutChoicesState,
  canvasRoot: HTMLElement | null
): PageLayoutRegions {
  if (stored === undefined || state.kind !== "ready") return NOTHING_DRAWN;
  const { choices } = state;
  // A set this author can't read: what the page draws from it can't be told.
  if (namesUnknownSet(stored, choices)) return NOTHING_DRAWN;
  const empty = emptyDefaultAreasOf(stored, choices);
  const followsDefault = followsDefaultOf(stored, choices);
  const drawn = drawnRegionsOf(stored, choices);
  const { meta } = choices;
  const definitions = new Map<string, BlockDocument>(
    Object.entries(meta.regionDefinitions)
  );
  const canvas = drawn.map(
    ({ region, set, source }): CanvasRegion => ({
      area: region.area,
      document: regionDocument([region]),
      definitions,
      ...regionNaming(
        source,
        region.area,
        starterOf(region, meta) === region.area
      ),
      ...(set === undefined ? {} : editOf(set, meta)),
    })
  );
  const layers = drawn.map(
    ({ region, source }): LayersRegionRow => ({
      area: region.area,
      name: regionNaming(
        source,
        region.area,
        starterOf(region, meta) === region.area
      ).name,
      origin: originOf(source),
      onActivate: () => {
        // Shown and focused on the canvas, where it is selected.
        const shown = canvasRoot?.querySelector<HTMLElement>(
          `[data-nx-region="${region.area}"]`
        );
        shown?.scrollIntoView({ block: "nearest" });
        shown?.focus();
      },
    })
  );
  const cards = drawn.map(
    ({ region, set, source, from }): RegionCardFacts => ({
      area: region.area,
      componentId: region.componentId,
      setId: set?.id ?? region.componentId,
      setTitle: source.title,
      isDefault: source.isDefault,
      starter: starterOf(region, meta) === region.area,
      ...(from === undefined ? {} : { from }),
      ...noteOf(set, region, meta),
    })
  );
  return { canvas, layers, cards, empty, followsDefault };
}

/** Where a region comes from, as its Layers row says it. */
function originOf(source: RegionSource): string {
  if (source.own === true) return source.title;
  return headerAndFooterLabel(source.title, source.isDefault);
}

/** The area the region's component is the untouched starter for, if any. */
function starterOf(
  region: LayoutRegion,
  meta: LayoutChoicesResponse["meta"]
): RegionArea | undefined {
  return meta.regionComponents[region.componentId]?.untouchedStarter;
}

/** The header & footer a region comes from: its title, and whether it is the site default. */
export interface RegionSource {
  readonly title: string;
  readonly isDefault: boolean;
  /** A component the page chose for itself, named by its own title. */
  readonly own?: true;
}

/**
 * What a region of the header & footer `source` is called on the canvas and
 * in Layers: where it comes from ("from the site default", "from Header &
 * footer: Landing"), or, while it shows the site's starter as seeded, that
 * it is the starter, so an author knows it is theirs to edit or replace.
 */
export function regionNaming(
  source: RegionSource,
  area: RegionArea,
  starter: boolean
): Pick<CanvasRegion, "label" | "badge" | "name"> {
  const shown =
    source.own === true
      ? source.title
      : headerAndFooterLabel(source.title, source.isDefault);
  const from =
    source.own === true
      ? `${shown}, chosen for this page`
      : source.isDefault
        ? "from the site default"
        : `from ${shown}`;
  if (starter) {
    return {
      label: `${STARTER_NAMES[area]}, ${from}`,
      badge: STARTER_BADGES[area],
      name: STARTER_NAMES[area],
    };
  }
  const name = siteRegionName(area);
  return {
    label: `${name}, ${from}`,
    badge: `${name} · ${shown}`,
    name,
  };
}

/** The starter's names, as its region is called. */
const STARTER_NAMES: Readonly<Record<RegionArea, string>> = {
  header: "Starter header",
  footer: "Starter footer",
};

/** The starter's short tags on the canvas. */
const STARTER_BADGES: Readonly<Record<RegionArea, string>> = {
  header: "Starter header · edit or replace",
  footer: "Starter footer",
};

/** The way to edit the set a region comes from, for an author who may: a new tab. */
function editOf(
  set: LayoutChoice,
  meta: LayoutChoicesResponse["meta"]
): Pick<CanvasRegion, "edit"> {
  if (!meta.canUpdateLayouts) return {};
  return {
    edit: {
      href: `/admin/collections/${encodeURIComponent(meta.layoutsCollection)}/${encodeURIComponent(set.id)}`,
      text: "Edit header & footer ↗",
      name: `Edit ${headerAndFooterLabel(set.title, set.id === meta.defaultLayout)} (opens in a new tab)`,
    },
  };
}

/** Which part has changes a visitor does not see yet, when one does. */
function noteOf(
  set: LayoutChoice | undefined,
  region: LayoutRegion,
  meta: LayoutChoicesResponse["meta"]
): Pick<RegionCardFacts, "note"> {
  if (set?.draftChangesNotLive === true) {
    return {
      note: `Draft changes not live: ${headerAndFooterLabel(set.title, set.id === meta.defaultLayout)}`,
    };
  }
  return meta.regionComponents[region.componentId]?.draftChangesNotLive === true
    ? { note: `Draft changes not live: ${region.area} component` }
    : {};
}
