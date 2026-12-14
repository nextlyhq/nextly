/**
 * What the page's Header and Footer rows say, what each part of the page is
 * drawn from, and what a choice in a row writes.
 *
 * Pure, so every state is a unit-tested answer rather than a branch in a
 * component. The RULE for which component a part gets is the engine's
 * (`pagePartChoices`, `sitePartDefaults`, `resolvePagePart`), the same one the
 * published route asks; this only reads the form's values and the choices
 * read into it, and words the answer.
 *
 * A page that still names a header & footer set, or has the old "No header or
 * footer" switch on, keeps drawing what it drew: a part it has not chosen on
 * its own is the set's. The first choice made in a row moves the page off the
 * set, keeping the other part drawn as it was: a part equal to the site's
 * default follows the site, one that differs names its component, and the
 * switch becomes None on both.
 *
 * @module admin/page-parts-view
 */
import {
  layoutRelationId,
  pagePartChoices,
  PAGE_PARTS,
  resolvePagePart,
  sitePartDefaults,
  type LayoutRegion,
  type PagePart,
  type PartChoice,
  type PartResolution,
  type PartsSite,
  type PublishedSet,
  type SetParts,
} from "@nextlyhq/blocks-engine";

import type { AreaComponent } from "../layout-area-contract";
import type { LayoutChoicesResponse } from "../layout-choices-contract";

/** The page's stored values for its header and footer, as its form holds them. */
export interface StoredPageParts {
  /** The header & footer set it still names: an id, a populated row, or none. */
  readonly layout: unknown;
  readonly noHeaderFooter: boolean;
  /** The component each part names: an id, a populated row, or none. */
  readonly header: unknown;
  readonly noHeader: boolean;
  readonly footer: unknown;
  readonly noFooter: boolean;
}

/** The form field each part's component is stored under, and its None. */
export const PART_FIELDS: Readonly<
  Record<PagePart, { readonly component: PagePart; readonly none: string }>
> = {
  header: { component: "header", none: "noHeader" },
  footer: { component: "footer", none: "noFooter" },
};

/** A row's value for "Site default". */
export const PART_SITE_DEFAULT = "site-default";
/** A row's value for "None". */
export const PART_NONE = "none";
/** A row's value for one component, by id. */
export function partValue(id: string): string {
  return `component:${id}`;
}

/** The component a row's value names, or null for the default or None. */
export function componentOfValue(value: string): string | null {
  return value.startsWith("component:")
    ? value.slice("component:".length)
    : null;
}

/** One option in a row's menu. */
export interface PartOption {
  readonly value: string;
  readonly label: string;
  /** A muted note under the name, in the list. */
  readonly note?: string;
  /** What its picture draws: the part's region, or none for "None". */
  readonly picture: readonly LayoutRegion[];
}

/** Everything a Header or Footer row draws. */
export interface PartRowView {
  readonly part: PagePart;
  /** Site default, the site's other headers (or footers), then None. */
  readonly options: readonly PartOption[];
  /** The option the page's values select. */
  readonly value: string;
  /**
   * A line under the row, only where what shows needs saying: a chosen
   * component that isn't published, or one this author can't view.
   */
  readonly why?: string;
  /** Whether the row can't be changed here: the page's set can't be read. */
  readonly readOnly: boolean;
}

/** What one part of the page is drawn from, by the rule, and why. */
export interface DrawnPart {
  readonly choice: PartChoice;
  readonly resolution: PartResolution;
}

/** The id a stored relationship names, or null. */
function idOf(value: unknown): string | null {
  return layoutRelationId(value);
}

/** The set's part, or nothing: a set's regions as the engine reads them. */
function publishedSetOf(
  choices: LayoutChoicesResponse,
  id: string | null
): PublishedSet | null {
  if (id === null) return null;
  const item = choices.items.find(each => each.id === id);
  return item?.published === true
    ? { id: item.id, regions: item.regions }
    : null;
}

/**
 * Whether the page names a set this author's choices don't hold: hidden from
 * them, or deleted. What it draws then can't be shown or kept by a choice.
 */
export function namesUnknownSet(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): boolean {
  const named = idOf(stored.layout);
  return (
    named !== null &&
    !stored.noHeaderFooter &&
    !choices.items.some(item => item.id === named)
  );
}

/** What the page's set gives the parts it has not chosen, for the engine. */
function setPartsOf(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): SetParts | null {
  if (stored.noHeaderFooter) return { switchedOff: true };
  const set = publishedSetOf(choices, idOf(stored.layout));
  return set === null ? null : { set };
}

/** The site, as the per-part rule asks about it. */
export function partsSiteOf(choices: LayoutChoicesResponse): PartsSite {
  const { meta } = choices;
  const facts = meta.partComponents ?? {};
  const defaults = sitePartDefaults(
    meta.siteParts ?? {},
    publishedSetOf(choices, meta.defaultLayout)
  );
  // A site default this author can't read is the site's own choice, not
  // its default set's: nothing of it can be drawn here, so it stands as no
  // default rather than as the set's part, which the site does not draw.
  const unreadable = meta.sitePartsUnreadable ?? {};
  return {
    defaults: {
      header: unreadable.header === true ? null : defaults.header,
      footer: unreadable.footer === true ? null : defaults.footer,
    },
    isPublished: id => facts[id]?.published === true,
  };
}

/** Each part of the page: what it asks for, and what it is drawn from. */
export function drawnParts(
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): Record<PagePart, DrawnPart> {
  const site = partsSiteOf(choices);
  const asked = pagePartChoices(
    {
      header: idOf(stored.header),
      noHeader: stored.noHeader,
      footer: idOf(stored.footer),
      noFooter: stored.noFooter,
    },
    setPartsOf(stored, choices)
  );
  const drawn = (part: PagePart): DrawnPart => ({
    choice: asked[part],
    resolution: resolvePagePart(asked[part], part, site),
  });
  return { header: drawn("header"), footer: drawn("footer") };
}

/** The value a row shows for what the page asks of its part. */
function valueOf(choice: PartChoice): string {
  if (choice.kind === "none") return PART_NONE;
  if (choice.kind === "component") return partValue(choice.id);
  return PART_SITE_DEFAULT;
}

/** A component's title, from the choices read or the listed ones. */
function titleOf(
  id: string,
  choices: LayoutChoicesResponse,
  listed: readonly AreaComponent[]
): string | undefined {
  return (
    choices.meta.partComponents?.[id]?.title ??
    listed.find(item => item.id === id)?.title
  );
}

/** The words for "a header" or "a footer" in a sentence. */
function partWord(part: PagePart): "header" | "footer" {
  return part === "header" ? "header" : "footer";
}

/** "Site default", with what the site draws there and its picture. */
function defaultOption(
  part: PagePart,
  choices: LayoutChoicesResponse,
  listed: readonly AreaComponent[]
): PartOption {
  const resolution = resolvePagePart(
    { kind: "default" },
    part,
    partsSiteOf(choices)
  );
  if (resolution.kind === "component") {
    return {
      value: PART_SITE_DEFAULT,
      label: "Site default",
      note: titleOf(resolution.id, choices, listed),
      picture: [{ area: part, componentId: resolution.id }],
    };
  }
  const word = partWord(part);
  return {
    value: PART_SITE_DEFAULT,
    label: "Site default",
    note:
      choices.meta.sitePartsUnreadable?.[part] === true
        ? `A ${word} you can't view`
        : resolution.reason === "default-none"
          ? `No ${word}`
          : `None yet: no ${word} shows`,
    picture: [],
  };
}

/** The id the site's default draws for `part`, if a component. */
function defaultComponentOf(
  part: PagePart,
  choices: LayoutChoicesResponse
): string | null {
  const resolution = resolvePagePart(
    { kind: "default" },
    part,
    partsSiteOf(choices)
  );
  return resolution.kind === "component" ? resolution.id : null;
}

/**
 * The Header (or Footer) row: "Site default" until changed, the site's other
 * headers (or footers) with their pictures, and "None". The component the
 * page names is always listed, so what it shows stays selected and named.
 */
export function partRowView(
  part: PagePart,
  stored: StoredPageParts,
  choices: LayoutChoicesResponse,
  listed: readonly AreaComponent[]
): PartRowView {
  if (namesUnknownSet(stored, choices)) {
    return {
      part,
      options: [],
      value: PART_SITE_DEFAULT,
      why: "This page uses a header & footer you can't view.",
      readOnly: true,
    };
  }
  const { choice, resolution } = drawnParts(stored, choices)[part];
  const value = valueOf(choice);
  const siteDefault = defaultComponentOf(part, choices);
  const current = componentOfValue(value);
  const others = listed
    .filter(item => item.id !== siteDefault || item.id === current)
    .map(
      (item): PartOption => ({
        value: partValue(item.id),
        label: item.title,
        picture: [{ area: part, componentId: item.id }],
      })
    );
  const ownCurrent =
    current === null || others.some(option => option.value === value)
      ? []
      : [currentOption(part, current, choice, choices, listed)];
  return {
    part,
    options: [
      defaultOption(part, choices, listed),
      ...ownCurrent,
      ...others,
      {
        value: PART_NONE,
        label: "None",
        note: `No ${partWord(part)} on this page`,
        picture: [],
      },
    ],
    value,
    ...whyOf(part, choice, resolution, choices, listed),
    readOnly: false,
  };
}

/** The page's own component, where the list doesn't hold it. */
function currentOption(
  part: PagePart,
  id: string,
  choice: PartChoice,
  choices: LayoutChoicesResponse,
  listed: readonly AreaComponent[]
): PartOption {
  const title = titleOf(id, choices, listed);
  const set =
    choice.kind === "component" && choice.set !== undefined
      ? choices.items.find(item => item.id === choice.set)
      : undefined;
  return {
    value: partValue(id),
    label:
      title ??
      (set === undefined
        ? `A ${partWord(part)} you can't view`
        : `${set.title} ${partWord(part)}`),
    ...(set === undefined
      ? {}
      : { note: `From the ${set.title} header & footer` }),
    // Drawn where it is published: a set's part as the set draws it.
    picture:
      set !== undefined || choices.meta.partComponents?.[id]?.published === true
        ? [{ area: part, componentId: id }]
        : [],
  };
}

/** The line under a row, where what shows needs saying. */
function whyOf(
  part: PagePart,
  choice: PartChoice,
  resolution: PartResolution,
  choices: LayoutChoicesResponse,
  listed: readonly AreaComponent[]
): Pick<PartRowView, "why"> {
  if (choice.kind !== "component" || resolution.fellBackFrom === undefined) {
    return {};
  }
  const title = titleOf(choice.id, choices, listed);
  const shows =
    resolution.kind === "component"
      ? "the site default shows"
      : `no ${partWord(part)} shows`;
  return title === undefined
    ? {
        why: `You can't view this ${partWord(part)}, or it was deleted, so ${shows}.`,
      }
    : { why: `${title} isn't published, so ${shows}.` };
}

/** The six stored values a choice in a row writes, together. */
export interface PartsWrite {
  readonly layout: null;
  readonly noHeaderFooter: false;
  readonly header: string | null;
  readonly noHeader: boolean;
  readonly footer: string | null;
  readonly noFooter: boolean;
}

/** The part's own stored choice, as a row value, or null for none of its own. */
function ownValueOf(part: PagePart, stored: StoredPageParts): string | null {
  if (part === "header" ? stored.noHeader : stored.noFooter) return PART_NONE;
  const id = idOf(part === "header" ? stored.header : stored.footer);
  return id === null ? null : partValue(id);
}

/** Whether a set's part and the site's default for it draw the same. */
function sameAsDefault(
  part: PagePart,
  fromSet: PartChoice,
  site: PartsSite
): boolean {
  const def = resolvePagePart({ kind: "default" }, part, site);
  // Only a site that chose None draws none on purpose: a default not set, or
  // not published, may draw one later, which the set's empty part would not.
  if (fromSet.kind === "none") {
    return def.kind === "none" && def.reason === "default-none";
  }
  return (
    fromSet.kind === "component" &&
    def.kind === "component" &&
    def.id === fromSet.id
  );
}

/**
 * What the other part keeps when a row moves the page off its set or its
 * switch: None for the switch; for a set, its part when it differs from the
 * site's default, else the site's default.
 */
function keptValueOf(
  part: PagePart,
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): string {
  const own = ownValueOf(part, stored);
  if (own !== null) return own;
  // The switch drew neither part: the part not chosen stays None, whatever
  // the site's default draws there now or later.
  if (stored.noHeaderFooter) return PART_NONE;
  const { choice } = drawnParts(stored, choices)[part];
  if (choice.kind === "default") return PART_SITE_DEFAULT;
  if (sameAsDefault(part, choice, partsSiteOf(choices))) {
    return PART_SITE_DEFAULT;
  }
  return valueOf(choice);
}

/**
 * The stored values for choosing `value` in `part`'s row. The other part keeps
 * what it shows; the page's set and its switch are cleared, so from here on
 * each part is the page's own choice or the site's default.
 */
export function partsWriteFor(
  part: PagePart,
  value: string,
  stored: StoredPageParts,
  choices: LayoutChoicesResponse
): PartsWrite {
  const values: Record<PagePart, string> = {
    header: "",
    footer: "",
  };
  for (const each of PAGE_PARTS) {
    values[each] = each === part ? value : keptValueOf(each, stored, choices);
  }
  return {
    layout: null,
    noHeaderFooter: false,
    header: componentOfValue(values.header),
    noHeader: values.header === PART_NONE,
    footer: componentOfValue(values.footer),
    noFooter: values.footer === PART_NONE,
  };
}
