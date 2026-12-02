/**
 * Where a list's field drawer opens: docked at the right edge on a wide
 * window while the list keeps room to read beside it, over the list on a
 * window too narrow for both, and as a full-screen sheet on a phone.
 *
 * @module components/field-ui/field-settings-drawer/placement
 */

/** The drawer's width wherever it opens beside or over a list. */
export const FIELD_DRAWER_WIDTH_PX = 480;
/** From this window width the drawer docks, room allowing. */
export const FIELD_DRAWER_WIDE_QUERY = "(min-width: 1280px)";
/** From this window width the drawer opens over the list; below it, a sheet. */
export const FIELD_DRAWER_OVER_LIST_QUERY = "(min-width: 640px)";
/** The narrowest a list may be left beside a docked drawer, and still be read. */
export const FIELD_DRAWER_MIN_LIST_WIDTH_PX = 480;

export type FieldDrawerPlacement = "docked" | "over" | "sheet";

/**
 * The drawer's place for a window as wide as `wide` and `overList` say, and a
 * workspace (the list and a docked drawer together) `workspaceWidth` wide. A
 * workspace that cannot be measured (`null`) counts as roomy, so a wide
 * window without layout docks.
 */
export function fieldDrawerPlacement(
  wide: boolean,
  overList: boolean,
  workspaceWidth: number | null
): FieldDrawerPlacement {
  if (!overList) return "sheet";
  const roomy =
    workspaceWidth === null ||
    workspaceWidth - FIELD_DRAWER_WIDTH_PX >= FIELD_DRAWER_MIN_LIST_WIDTH_PX;
  return wide && roomy ? "docked" : "over";
}
