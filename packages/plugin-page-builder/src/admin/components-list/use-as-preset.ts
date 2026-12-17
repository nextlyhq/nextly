/**
 * The "Use as" a new component starts with, carried in the create form's
 * address by the Components list's New menu ("New header", "New footer") and
 * read back by the form's "Use as" control.
 *
 * @module admin/components-list/use-as-preset
 */
import { LAYOUT_AREAS, type LayoutArea } from "../../collections/areas";

/** The address's parameter naming it. */
const USE_AS_PARAM = "use-as";

/**
 * The create form of `collection`, starting with "Use as" set to `area`, or
 * Anywhere (the field's empty value) where none is named.
 */
export function componentCreateHref(
  collection: string,
  area?: LayoutArea
): string {
  const form = `/admin/collections/${encodeURIComponent(collection)}/create`;
  return area === undefined
    ? form
    : `${form}?${new URLSearchParams({ [USE_AS_PARAM]: area }).toString()}`;
}

/**
 * The "Use as" an address's query asks a new component to start with: one of
 * the field's own areas, or null for anything else, so an address cannot set
 * a value the field does not offer; null too where `pathname` is given and is
 * not a create form's.
 */
export function presetUseAsFrom(
  search: string,
  pathname?: string
): LayoutArea | null {
  // Only a new component's form, the one the menu opens: a saved
  // component's address never presets its value.
  if (pathname !== undefined && !pathname.endsWith("/create")) return null;
  const asked = new URLSearchParams(search).get(USE_AS_PARAM);
  return LAYOUT_AREAS.find(area => area === asked) ?? null;
}
