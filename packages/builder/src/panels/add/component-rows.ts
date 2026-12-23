/**
 * The site's components as the Components panel lists them, and how a
 * search finds them: one answer for that panel's rows and for the line in
 * Add that says how many components a search matches, so the number Add
 * gives is the number of rows its link opens on.
 *
 * Also what each of the panel's tabs holds: All, Headers, Footers and Other,
 * by the part of the page each component is made for ("Use as").
 *
 * @module component-rows
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";

import { unplaceableComponentEntries } from "./inserter-catalog";
import { filterEntries } from "./inserter-palette";
import type {
  ComponentInsertEntry,
  InsertEntry,
  SavedComponent,
} from "./inserter-types";

/** The Components panel's tabs, in the order they are drawn. */
export const COMPONENT_USE_TABS = [
  "all",
  "headers",
  "footers",
  "other",
] as const;

/** One of the Components panel's tabs. */
export type ComponentUseTab = (typeof COMPONENT_USE_TABS)[number];

/** The tab each part of the page is listed under. */
const TAB_OF_AREA: Readonly<Record<RegionArea, ComponentUseTab>> = {
  header: "headers",
  footer: "footers",
};

/**
 * The tab a component is listed under besides All: Headers or Footers for
 * one made for that part, Other for every other one, so each component is
 * in exactly one of the three and All is their sum.
 */
function componentUseTab(
  component: Pick<SavedComponent, "area">
): Exclude<ComponentUseTab, "all"> {
  const area = component.area;
  if (area === undefined) return "other";
  // A value the library sends that no tab names is listed under Other, as
  // an empty one is.
  return (
    (TAB_OF_AREA[area] as Exclude<ComponentUseTab, "all"> | undefined) ??
    "other"
  );
}

/**
 * Every row the Components panel lists, in the library's order, narrowed to
 * `tab` and then by `query`: the catalogue's entry for a component, or, for
 * one it offers none (nothing in it can be placed), its entry with nothing
 * to place.
 */
export function componentRows(
  components: readonly SavedComponent[],
  catalog: readonly InsertEntry[],
  query: string,
  tab: ComponentUseTab = "all",
  unplaceable: readonly ComponentInsertEntry[] = unplaceableComponentEntries(
    components,
    catalog
  )
): readonly ComponentInsertEntry[] {
  const byId = new Map<string, ComponentInsertEntry>();
  for (const entry of [...unplaceable, ...catalog]) {
    if (entry.kind === "component") byId.set(entry.componentId, entry);
  }
  const rows = components.flatMap(component => {
    if (tab !== "all" && componentUseTab(component) !== tab) return [];
    const entry = byId.get(component.id);
    return entry === undefined ? [] : [entry];
  });
  return filterEntries(rows, query);
}
