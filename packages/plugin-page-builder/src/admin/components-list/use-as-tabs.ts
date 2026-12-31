/**
 * The Components list's tabs: All, Headers, Footers and Other, each a filter
 * on the component's "Use as" (`area`).
 *
 * A header or footer is a component like any other, marked by its "Use as",
 * so the list that holds them is the Components list, narrowed by a tab. Each
 * tab is a `where` in the list's own address (`?where=`), which the admin's
 * list already reads: the rows a tab shows and the count beside it come from
 * the same filter, read by the same server rules for the same reader, so a
 * tab's count is what clicking it lists.
 *
 * The four tabs cover every component exactly once: Other is the complement
 * of Headers and Footers, so a component whose "Use as" is empty, was never
 * set, or holds a value no tab names is still listed somewhere.
 *
 * @module admin/components-list/use-as-tabs
 */
import { LAYOUT_AREAS } from "../../collections/areas";

/** The tabs, in the order they are drawn. */
export const COMPONENT_TABS = ["all", "headers", "footers", "other"] as const;

/** One of the Components list's tabs. */
export type ComponentTab = (typeof COMPONENT_TABS)[number];

/** What each tab is called. */
const TAB_LABELS: Readonly<Record<ComponentTab, string>> = {
  all: "All",
  headers: "Headers",
  footers: "Footers",
  other: "Other",
};

/** The name a tab is drawn with. */
export function componentTabLabel(tab: ComponentTab): string {
  return TAB_LABELS[tab];
}

/** The list's `where` grammar, as far as these filters use it. */
export type ComponentTabWhere = Readonly<Record<string, unknown>>;

/** The "Use as" field's stored name. */
const USE_AS_FIELD = "area";

/**
 * The filter a tab lists by, or `undefined` for All, which lists every
 * component. Other matches an empty "Use as" (`exists: false`, the stored
 * null) and any value but a header's or a footer's: `not_in` alone would miss
 * the null, since SQL's `NOT IN` never matches one.
 */
export function componentTabWhere(
  tab: ComponentTab
): ComponentTabWhere | undefined {
  switch (tab) {
    case "all":
      return undefined;
    case "headers":
      return { [USE_AS_FIELD]: { equals: "header" } };
    case "footers":
      return { [USE_AS_FIELD]: { equals: "footer" } };
    case "other":
      return {
        or: [
          { [USE_AS_FIELD]: { exists: false } },
          { [USE_AS_FIELD]: { not_in: [...LAYOUT_AREAS] } },
        ],
      };
  }
}

/** The `where` parameter's name in the list's address. */
export const WHERE_PARAM = "where";

/**
 * The tab a list's `where` parameter shows: All with none, the tab whose
 * filter it is, or `undefined` for a filter of anyone else's (a dashboard
 * card's "View all", or an address typed by hand), which no tab is open for.
 * Compared as the JSON this module writes, so only a tab's own link opens it.
 */
export function componentTabOf(
  whereParam: string | null
): ComponentTab | undefined {
  if (whereParam === null || whereParam === "") return "all";
  let parsed: unknown;
  try {
    parsed = JSON.parse(whereParam);
  } catch {
    return undefined;
  }
  const asked = JSON.stringify(parsed);
  return COMPONENT_TABS.find(tab => {
    const where = componentTabWhere(tab);
    return where !== undefined && JSON.stringify(where) === asked;
  });
}

/**
 * Where a tab leads: the same list, with the tab's `where` in place of any
 * other, and every other parameter (its sort) kept. All drops the `where`.
 */
export function componentTabHref(here: string, tab: ComponentTab): string {
  const url = new URL(here, "http://localhost");
  const where = componentTabWhere(tab);
  if (where === undefined) url.searchParams.delete(WHERE_PARAM);
  else url.searchParams.set(WHERE_PARAM, JSON.stringify(where));
  const query = url.searchParams.toString();
  return query === "" ? url.pathname : `${url.pathname}?${query}`;
}
