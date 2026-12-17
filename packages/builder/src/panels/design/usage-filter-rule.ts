/**
 * Which rows a Design tab's usage filter lists, one rule for the Colors and
 * the Styles tab: every row, those nothing uses, or those the open page uses.
 * The Styles tab joins "Locked" to it, a filter of its own.
 *
 * @module usage-filter-rule
 */
import type { UsageFilter } from "../../glossary/words";
import {
  SHARED_STYLES_WORD,
  type SharedStyleRow,
} from "../../styles/shared-style-library";

/**
 * Whether a row is listed under a usage filter. `unused` is true only where
 * the site's count has shown it, never while it is still counting.
 */
export function keptByUsage(
  filter: UsageFilter,
  row: { readonly unused: boolean; readonly onPage: boolean }
): boolean {
  if (filter === "all") return true;
  return filter === "unused" ? row.unused : row.onPage;
}

/** Which shared styles the Styles tab lists: the two filters together. */
export interface SharedStyleFilter {
  readonly usage: UsageFilter;
  /** Only the locked ones, of those the usage filter lists. */
  readonly locked: boolean;
}

/** Every shared style. */
export const EVERY_SHARED_STYLE: SharedStyleFilter = {
  usage: "all",
  locked: false,
};

/** What a shared style is judged by under the filters. */
export interface SharedStyleStanding {
  /**
   * "unused" only when it certainly is; undefined while its usage is not read
   * yet, or is a zero some page could still change.
   */
  readonly use: "used" | "unused" | undefined;
  /** Whether a block on the open page wears it. */
  readonly onPage: boolean;
}

/** Whether a shared style is listed under both filters. */
export function inSharedStyleFilter(
  row: Pick<SharedStyleRow, "locked">,
  filter: SharedStyleFilter,
  { use, onPage }: SharedStyleStanding
): boolean {
  return (
    (!filter.locked || row.locked) &&
    keptByUsage(filter.usage, { unused: use === "unused", onPage })
  );
}

/**
 * What the tab says when the filters, with or without a search, list
 * nothing: "No locked unused shared styles match “card”."
 */
export function sharedStyleFilterEmpty(
  filter: SharedStyleFilter,
  query: string
): string {
  const kind = [
    filter.locked ? "locked" : "",
    filter.usage === "unused" ? "unused" : "",
    SHARED_STYLES_WORD,
    filter.usage === "page" ? "used on this page" : "",
  ]
    .filter(part => part !== "")
    .join(" ");
  return query === "" ? `No ${kind}.` : `No ${kind} match “${query}”.`;
}
