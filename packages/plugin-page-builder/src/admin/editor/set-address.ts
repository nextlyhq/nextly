/**
 * Where a header & footer set opens in the builder, and the way back.
 *
 * A set opened from the builder's Pages panel carries the address the author
 * left and the name of what was open there, so its Back returns to that page
 * and says so ("Back to Home"). The move is to another document, so it loads
 * the address afresh, through the admin's unsaved-changes guard, as "Edit
 * component" does (`edit-component.ts`).
 *
 * @module admin/editor/set-address
 */
import type { RegionArea } from "@nextlyhq/blocks-engine";

import { SET_BUILDER_VIEW_PATH } from "../../builder-view";

import { addressWithoutSection } from "./builder-address";
import { addressWithReturn } from "./edit-component";

/** A set's own screen in the builder, with no way back named. */
export function setBuilderPath(collection: string, id: string): string {
  return `/admin/collections/${encodeURIComponent(collection)}/${encodeURIComponent(id)}/${SET_BUILDER_VIEW_PATH}`;
}

/** The query key naming the part a set's screen opens with selected. */
const PART_PARAM = "part";

/**
 * A set's own screen in the builder, opened from `here` (the address the
 * author is at), which its Back returns to, saying `from`; and, where `part`
 * is named, with that part (its header or its footer) selected.
 */
export function setBuilderAddress(
  collection: string,
  id: string,
  here: { readonly pathname: string; readonly search: string },
  from: string | undefined,
  part?: RegionArea
): string {
  const address = addressWithReturn(setBuilderPath(collection, id), {
    // Any section the address names is the author's earlier one: Back
    // returns to the page, not to a block they have since moved from.
    returnTo: addressWithoutSection(`${here.pathname}${here.search}`),
    from,
  });
  if (part === undefined) return address;
  const joiner = address.includes("?") ? "&" : "?";
  return `${address}${joiner}${PART_PARAM}=${part}`;
}

/** The part an address opens a set's screen with selected, if any. */
export function partFromSearch(search: string): RegionArea | undefined {
  const value = new URLSearchParams(search).get(PART_PARAM);
  return value === "header" || value === "footer" ? value : undefined;
}
