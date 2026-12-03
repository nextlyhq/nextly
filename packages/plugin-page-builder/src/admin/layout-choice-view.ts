/**
 * What the page's Layout picker says, and which regions the page is drawn
 * inside, from the two stored values and the Layout choices.
 *
 * Pure, so every state the picker can be in is a unit-tested answer rather
 * than a branch in a component. The RULE for which Layout a page gets is the
 * engine's `resolvePageLayout`, shared with the published route; this only
 * words its answer and lists the choices.
 *
 * @module admin/layout-choice-view
 */
import {
  layoutRelationId,
  resolvePageLayout,
  type LayoutRegion,
  type LayoutSite,
  type RegionArea,
} from "@nextlyhq/blocks-engine";
import {
  HEADER_FOOTER_WORDS,
  ONE_HEADER_WORDS,
  headerAndFooterLabel,
  headerAndFooterNamed,
} from "@nextlyhq/builder";

import type {
  LayoutChoice,
  LayoutChoicesResponse,
} from "../layout-choices-contract";
import {
  pageLayoutRefusal,
  pickerRemovalNote,
  type FencedLayoutState,
} from "../layout-removal/words";

/** What a Layout the author may not read is called, wherever it is named. */
const UNREADABLE_LAYOUT = "A header & footer you can't view";

/** The picker's value for "use the site's default Layout". */
export const SITE_DEFAULT_VALUE = "site-default";
/** The picker's value for "no header or footer". */
export const NO_HEADER_FOOTER_VALUE = "no-header-footer";
/**
 * The picker's value for "Use a different header on this page": no stored
 * choice of its own, but the start of one. The caller makes the page its own
 * header & footer first, then chooses that (`page-layout.tsx`).
 */
export const OWN_HEADER_VALUE = "own-header";
/** The picker's value for one named Layout. */
export function layoutValue(id: string): string {
  return `layout:${id}`;
}

/** Where the Layout choices read stands. */
export type LayoutChoicesState =
  | { readonly kind: "pending" }
  | { readonly kind: "ready"; readonly choices: LayoutChoicesResponse }
  /** The author may not read Layouts: the picker is read-only. */
  | { readonly kind: "forbidden" }
  | { readonly kind: "failed" };

/** What the page stores about its Layout, as the form holds it. */
export interface StoredLayoutChoice {
  /** The relationship value: an id, a populated row, or nothing. */
  readonly layout: unknown;
  readonly noHeaderFooter: boolean;
}

/** One option in the menu. */
export interface PickerOption {
  readonly value: string;
  /** Its name, in bold. */
  readonly label: string;
  /** A short note, muted under the name: what it holds, or why not offered. */
  readonly note?: string;
  /**
   * What its picture draws, header first: the set's PUBLISHED regions, the
   * default set's for the site default. None for "None", a set with nothing
   * published, or one the author cannot be told of, which draw the
   * empty-frame icon.
   */
  readonly picture: readonly LayoutRegion[];
  /** The whole reason, as the option's tooltip and accessible description. */
  readonly description?: string;
  /** Shown but not offered: a Layout behind Remove Layout's fence. */
  readonly disabled?: boolean;
}

/** The Layout a page is drawn inside, as the editor shows it. */
export interface EffectiveLayout {
  readonly id: string;
  readonly title: string;
  readonly draftChangesNotLive: boolean;
  /** The published regions, in drawing order. */
  readonly regions: readonly LayoutRegion[];
}

/** Everything the picker draws, and what the canvas draws around the page. */
export interface LayoutPickerView {
  /** The options, in order: the default, Layouts, then no header or footer. */
  readonly options: readonly PickerOption[];
  /** The option the stored values select. */
  readonly value: string;
  /**
   * Which Layout is in effect, and why, in a line the author reads beside
   * the picker. Empty while the choices are loading.
   */
  readonly why: string;
  /** Whether the picker cannot be changed: the author may not read Layouts. */
  readonly readOnly: boolean;
  /** The Layout the page is drawn inside, or null for none. */
  readonly effective: EffectiveLayout | null;
  /**
   * Whether the site has one header & footer, its default, and so the menu
   * is the one-header menu: the site's own, None, and a different header for
   * this page.
   */
  readonly oneHeader: boolean;
}

/** What the caller asks of the picker beyond the stored values. */
export interface PickerAsk {
  /**
   * Whether "Use a different header on this page" may be offered here: only
   * where the new header can be edited in place, the builder. Offered then
   * to an author who may make headers & footers.
   */
  readonly offerOwnHeader?: boolean;
}

/**
 * Whether the answer lists exactly one header & footer, the site default,
 * and nothing past it: the site with one header and one footer, whose
 * header & footer is shown as the site's own rather than as one of a list.
 */
export function isOneHeaderSite(
  choices: Pick<LayoutChoicesResponse, "items" | "meta">
): boolean {
  const { items, meta } = choices;
  return (
    !meta.more &&
    !meta.defaultUnreadable &&
    items.length === 1 &&
    items[0]?.id === meta.defaultLayout
  );
}

/** The note saying which areas a set fills. */
function areasNote(areas: readonly RegionArea[]): string {
  const header = areas.includes("header");
  const footer = areas.includes("footer");
  if (header && footer) return "Header and footer";
  if (header) return "Header only";
  if (footer) return "Footer only";
  return "Empty: no header or footer shows";
}

/**
 * The note for one set's option: which areas it fills, or, for one not
 * published, what a page naming it is drawn inside meanwhile, asked of the
 * rule itself: the site default where one is usable, and otherwise no header
 * or footer. A set behind Remove Layout's fence says why instead
 * (`fencedOption`).
 */
function optionNote(item: LayoutChoice, site: LayoutSite): string {
  if (item.published) return areasNote(item.areasFilled);
  const meanwhile = resolvePageLayout(
    { layout: item.id, noHeaderFooter: false },
    site
  );
  return meanwhile.kind === "layout"
    ? "Not published: the site default shows until it is"
    : "Not published: no header or footer shows until it is";
}

/**
 * The picker's view of `stored`, given where the choices read stands.
 *
 * Every state, in the words the editor uses:
 * - the default: "Site default", never by its stored name, noted "None yet"
 *   when the site has no published default;
 * - another Layout as "Header & footer: <title>"; an unpublished one marked
 *   as such; neither the default set nor an empty one, unless the page names
 *   it;
 * - a Layout the answer does not hold, hidden from the author or deleted:
 *   "A Layout you can't view, or one that was deleted";
 * - "No header or footer";
 * - without the right to read Layouts, read-only: "A Layout you can't view".
 */
export function layoutPickerView(
  stored: StoredLayoutChoice,
  state: LayoutChoicesState,
  ask: PickerAsk = {}
): LayoutPickerView {
  const named = layoutRelationId(stored.layout);
  if (state.kind !== "ready") {
    return viewWithoutList(
      named,
      stored.noHeaderFooter,
      state.kind === "forbidden"
    );
  }
  if (isOneHeaderSite(state.choices) && oneHeaderNamed(named, state.choices)) {
    return oneHeaderView(named, stored.noHeaderFooter, state.choices, ask);
  }
  return viewFromList(named, stored.noHeaderFooter, state.choices);
}

/** Whether the page names nothing, or the site's one header & footer. */
function oneHeaderNamed(
  named: string | null,
  choices: LayoutChoicesResponse
): boolean {
  return named === null || named === choices.meta.defaultLayout;
}

/**
 * The one-header menu: the site's header & footer, None and, where it may be
 * offered, "Use a different header on this page". A page naming the site's
 * one set directly keeps that choice, shown the same way.
 */
function oneHeaderView(
  named: string | null,
  switchedOff: boolean,
  choices: LayoutChoicesResponse,
  ask: PickerAsk
): LayoutPickerView {
  const site = choices.items[0];
  // Drawn while published, a removal under way included: it is unpublished
  // only when the removal's last write lands. Copied only when not fenced.
  const drawn = site?.published === true;
  const usable = drawn && site.removal === undefined;
  const siteValue = named === null ? SITE_DEFAULT_VALUE : layoutValue(named);
  const options: PickerOption[] = [
    {
      value: siteValue,
      label: ONE_HEADER_WORDS.siteHeaderAndFooter,
      note: !drawn
        ? "None yet: no header or footer shows"
        : site.removal === undefined
          ? ONE_HEADER_WORDS.sameOnEveryPage
          : pickerRemovalNote(site.removal),
      picture: drawn ? site.regions : [],
    },
    { ...NONE_OPTION, note: ONE_HEADER_WORDS.noneOnThisPage },
    ...(ask.offerOwnHeader === true &&
    choices.meta.canCreateLayouts === true &&
    usable
      ? [
          {
            value: OWN_HEADER_VALUE,
            label: ONE_HEADER_WORDS.differentHeader,
            note: ONE_HEADER_WORDS.startsAsCopy,
            picture: [],
          },
        ]
      : []),
  ];
  const value = storedValue(named, switchedOff);
  return {
    options,
    value,
    why: options.find(option => option.value === value)?.note ?? "",
    readOnly: false,
    effective:
      switchedOff || !drawn || site === undefined ? null : effectiveOf(site),
    oneHeader: true,
  };
}

/** The option for "no header or footer", the same in every state. */
const NONE_OPTION: PickerOption = {
  value: NO_HEADER_FOOTER_VALUE,
  label: "None",
  note: "No header or footer",
  picture: [],
};

/**
 * The view before the list arrives, or when it never will: the picker can
 * only say what is stored.
 */
function viewWithoutList(
  named: string | null,
  switchedOff: boolean,
  forbidden: boolean
): LayoutPickerView {
  // Only a refusal says the author can't view it; while the list is still
  // on its way the stored Layout is named without a claim about access.
  const namedLabel = forbidden
    ? UNREADABLE_LAYOUT
    : "The chosen header & footer";
  const options: PickerOption[] = [
    { value: SITE_DEFAULT_VALUE, label: "Site default", picture: [] },
    ...(named === null || switchedOff
      ? []
      : [{ value: layoutValue(named), label: namedLabel, picture: [] }]),
    NONE_OPTION,
  ];
  return {
    options,
    value: storedValue(named, switchedOff),
    why: whyWithoutList(named, switchedOff, forbidden),
    readOnly: forbidden,
    effective: null,
    oneHeader: false,
  };
}

/**
 * What can be said without the list: the switch, and, to an author who may
 * not read Layouts, what the page names in the words they can see.
 */
function whyWithoutList(
  named: string | null,
  switchedOff: boolean,
  forbidden: boolean
): string {
  if (switchedOff) return "No header or footer";
  if (!forbidden) return "";
  return named === null ? "Site default" : UNREADABLE_LAYOUT;
}

/** The option the stored values select. */
function storedValue(named: string | null, switchedOff: boolean): string {
  if (switchedOff) return NO_HEADER_FOOTER_VALUE;
  return named === null ? SITE_DEFAULT_VALUE : layoutValue(named);
}

/**
 * What a Layout the answer does not hold is called. The author's own reads
 * did not return it, which happens to a Layout hidden from them and to one
 * that was deleted alike, and the answer does not say which.
 */
const UNKNOWN_LAYOUT =
  "A header & footer you can't view, or one that was deleted";

/**
 * The default, as the rule is asked about it, when one is set that the author
 * cannot read: it stands for "the site's default", whatever that turns out to
 * be, and is never drawn.
 */
const UNREADABLE_DEFAULT = "\u0000unreadable-default";

/** The view once the list has arrived. */
function viewFromList(
  named: string | null,
  switchedOff: boolean,
  choices: LayoutChoicesResponse
): LayoutPickerView {
  const { items, meta } = choices;
  const byId = new Map(items.map(item => [item.id, item]));
  // A named Layout the answer does not hold: nothing more is known of it, so
  // nothing more is said or drawn.
  if (named !== null && !switchedOff && !byId.has(named)) {
    return unknownLayoutView(named, items, meta);
  }
  const site: LayoutSite = {
    defaultLayout: meta.defaultUnreadable
      ? UNREADABLE_DEFAULT
      : meta.defaultLayout,
    isPublished: id =>
      id === UNREADABLE_DEFAULT || byId.get(id)?.published === true,
  };
  const options = choiceOptions(items, meta, site, named);
  const resolution = resolvePageLayout(
    { layout: named, noHeaderFooter: switchedOff },
    site
  );
  return {
    options,
    value: storedValue(named, switchedOff),
    why: whyLine(resolution, byId, named, meta.defaultLayout),
    readOnly: false,
    effective:
      resolution.kind === "layout"
        ? effectiveOf(byId.get(resolution.id))
        : null,
    oneHeader: false,
  };
}

/** What a Layout behind the fence adds to its option: why, and not offered. */
function fencedOption(
  state: FencedLayoutState,
  ownChoice: boolean
): Pick<PickerOption, "note" | "description" | "disabled"> {
  return {
    note: pickerRemovalNote(state),
    description: pageLayoutRefusal(state),
    disabled: !ownChoice,
  };
}

/**
 * Whether a set is offered by its own name. Two never are: the site default,
 * which is offered once, as "Site default", and a set that holds no
 * header and no footer, which would mean the same as "No header or footer"
 * under a name that hides it. A page that picked either by name would stay on
 * it when the site default changes. The page's own stored choice is always
 * offered, so what the page names stays selected and shown.
 */
function offeredByName(
  item: LayoutChoice,
  defaultLayout: string | null,
  selected: string | null
): boolean {
  if (item.id === selected) return true;
  return item.id !== defaultLayout && item.areasFilled.length > 0;
}

/** The options: the default, published Layouts, unpublished ones, then none. */
function choiceOptions(
  items: readonly LayoutChoice[],
  meta: LayoutChoicesResponse["meta"],
  site: LayoutSite,
  selected: string | null = null
): PickerOption[] {
  // A Layout behind Remove Layout's fence is shown, so the author sees why
  // it is missing, and not offered: a save naming it is refused. The page's
  // own choice stays selectable, since keeping it is allowed.
  const toOption = (item: LayoutChoice): PickerOption => ({
    value: layoutValue(item.id),
    label: optionLabel(item, meta.defaultLayout),
    note: optionNote(item, site),
    picture: item.regions,
    ...(item.removal === undefined
      ? {}
      : fencedOption(item.removal, item.id === selected)),
  });
  const offered = items.filter(item =>
    offeredByName(item, meta.defaultLayout, selected)
  );
  return [
    { value: SITE_DEFAULT_VALUE, ...defaultWords(meta, items) },
    ...offered.filter(item => item.published).map(toOption),
    ...offered.filter(item => !item.published).map(toOption),
    NONE_OPTION,
  ];
}

/**
 * The view for a page naming a Layout the answer does not hold: the choice is
 * kept and named honestly, and nothing of it is drawn. The published page is
 * drawn by what that Layout resolves to, which this author cannot be told.
 */
function unknownLayoutView(
  named: string,
  items: readonly LayoutChoice[],
  meta: LayoutChoicesResponse["meta"]
): LayoutPickerView {
  const byId = new Map(items.map(item => [item.id, item]));
  const site: LayoutSite = {
    defaultLayout: meta.defaultLayout,
    isPublished: id => byId.get(id)?.published === true,
  };
  const options = choiceOptions(items, meta, site, named);
  return {
    options: [
      ...options.slice(0, -1),
      { value: layoutValue(named), label: UNKNOWN_LAYOUT, picture: [] },
      NONE_OPTION,
    ],
    value: layoutValue(named),
    // Said plainly, without guessing which of the two it is, and with what the
    // author can do about it.
    why: "You can't see this header & footer. It may have been deleted, or you may not have access to it. Choose another header & footer to change it.",
    readOnly: false,
    effective: null,
    oneHeader: false,
  };
}

/** The note under the site default, saying what choosing it means. */
const SITE_DEFAULT_NOTE = "Follows the site if the default changes";

/**
 * A set's own option, by name: "Header & footer: Landing". The site default,
 * offered by name only to a page that names it directly, keeps its stored
 * name to itself and says what naming it does.
 */
function optionLabel(item: LayoutChoice, defaultLayout: string | null): string {
  return item.id === defaultLayout
    ? `${HEADER_FOOTER_WORDS.siteDefault}, kept if the default changes`
    : headerAndFooterNamed(item.title);
}

/** What the "why" line calls a set it names, the site default included. */
function namedTitle(item: LayoutChoice, defaultLayout: string | null): string {
  return headerAndFooterLabel(item.title, item.id === defaultLayout);
}

/**
 * The default option's words: "Site default", with what it holds, or why it
 * holds none. Never its stored name: the default's name is read only in its
 * own settings.
 */
function defaultWords(
  meta: LayoutChoicesResponse["meta"],
  items: readonly LayoutChoice[]
): Pick<PickerOption, "label" | "note" | "picture"> {
  const label = HEADER_FOOTER_WORDS.siteDefault;
  if (meta.defaultUnreadable) {
    return { label, note: UNKNOWN_LAYOUT, picture: [] };
  }
  const usable = items.find(item => item.id === meta.defaultLayout);
  return usable?.published === true
    ? { label, note: SITE_DEFAULT_NOTE, picture: usable.regions }
    : { label, note: "None yet: no header or footer shows", picture: [] };
}

/** The Layout the page is drawn inside, from its listed row. */
function effectiveOf(item: LayoutChoice | undefined): EffectiveLayout | null {
  if (item === undefined) return null;
  return {
    id: item.id,
    title: item.title,
    draftChangesNotLive: item.draftChangesNotLive,
    regions: item.regions,
  };
}

/** The "why" line for a page drawn with no Layout, and the reason. */
function whyNothingShows(
  resolution: Extract<ReturnType<typeof resolvePageLayout>, { kind: "none" }>,
  byId: ReadonlyMap<string, LayoutChoice>,
  defaultLayout: string | null
): string {
  if (resolution.reason === "switched-off") return "No header or footer";
  // A named Layout that is not published, with no usable default behind it:
  // the page is drawn with nothing, and the line says so.
  const fellFrom =
    resolution.fellBackFrom === undefined
      ? undefined
      : byId.get(resolution.fellBackFrom);
  return fellFrom === undefined
    ? "No header or footer: the site has no published default header & footer"
    : `${namedTitle(fellFrom, defaultLayout)} (not published, so no header or footer shows)`;
}

/** The "why" line: the Layout in effect, and the reason it is that one. */
function whyLine(
  resolution: ReturnType<typeof resolvePageLayout>,
  byId: ReadonlyMap<string, LayoutChoice>,
  named: string | null,
  defaultLayout: string | null
): string {
  if (resolution.kind === "none") {
    return whyNothingShows(resolution, byId, defaultLayout);
  }
  if (resolution.source === "page") {
    const own = byId.get(resolution.id);
    return own === undefined ? resolution.id : namedTitle(own, defaultLayout);
  }
  const fellFrom = named === null ? undefined : byId.get(named);
  if (fellFrom !== undefined) {
    return `${namedTitle(fellFrom, defaultLayout)} (not published, so the site default shows)`;
  }
  // Says why this Layout applies, not only which one it is.
  if (resolution.id === UNREADABLE_DEFAULT) {
    return "Follows the site default: a header & footer you can't view, or one that was deleted.";
  }
  return "Follows the site default, because this page doesn't choose its own header & footer.";
}

/**
 * What the picker writes for a chosen option: both stored values, together.
 *
 * Picking a Layout or the site default clears the switch, so the choice the
 * author made is the one in effect. Picking "No header or footer" keeps the
 * named Layout, which the switch outranks while it is on.
 */
export function storedFor(
  value: string,
  current: StoredLayoutChoice
): { layout: string | null; noHeaderFooter: boolean } {
  if (value === OWN_HEADER_VALUE) {
    throw new Error(
      "A different header is made before it is chosen: choose the one made."
    );
  }
  if (value === NO_HEADER_FOOTER_VALUE) {
    return { layout: layoutRelationId(current.layout), noHeaderFooter: true };
  }
  if (value.startsWith("layout:")) {
    return { layout: value.slice("layout:".length), noHeaderFooter: false };
  }
  return { layout: null, noHeaderFooter: false };
}
