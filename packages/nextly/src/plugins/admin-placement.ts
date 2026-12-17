/**
 * Admin Placement Constants
 *
 * Typed constants for the places a plugin's admin menu items can be drawn.
 * Plugin developers use these to declare where their items appear in the
 * admin menu with full TypeScript autocomplete.
 *
 * @module plugins/admin-placement
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * import { definePlugin, AdminPlacement } from "nextly";
 *
 * export const analyticsPlugin = definePlugin({
 *   name: "Analytics Dashboard",
 *   admin: {
 *     placement: AdminPlacement.USERS,
 *     order: 60,
 *     description: "User analytics and insights",
 *   },
 * });
 * ```
 */

/**
 * The places a plugin's menu items can be drawn.
 *
 * Use these constants for `admin.placement` (the place of every item that
 * names none of its own) and for a menu item's own `section`.
 *
 * There is no Plugins place: an item that names no place, and whose plugin
 * names none, gets no menu link. Its page still opens by its address, from
 * links inside the plugin's own pages, and, when it is the plugin's main page,
 * from the plugin's "Open"; a development start warns about it.
 *
 * @example
 * ```typescript
 * // Place plugin items alongside collections
 * admin: { placement: AdminPlacement.COLLECTIONS }
 *
 * // Place plugin items in the Users group of the Settings menu
 * admin: { placement: AdminPlacement.USERS }
 * ```
 */
export const AdminPlacement = {
  /** In the main menu, as the plugin's own item and panel, after `admin.after`. */
  STANDALONE: "standalone",
  /** Inside Collections. */
  COLLECTIONS: "collections",
  /** Inside Singles. */
  SINGLES: "singles",
  /** Inside Users (the Users group of the Settings menu). */
  USERS: "users",
  /** Inside Settings. */
  SETTINGS: "settings",
  /**
   * In no menu, by choice. The page still opens by its address and from
   * links inside the plugin's own pages, and no start-up warning is given.
   *
   * @experimental
   */
  NONE: "none",
} as const;

/**
 * Type representing valid admin menu places.
 *
 * Derived from the `AdminPlacement` constants object.
 * Accepts: `"standalone"` | `"collections"` | `"singles"` | `"users"` | `"settings"` | `"none"`
 */
export type AdminPlacement =
  (typeof AdminPlacement)[keyof typeof AdminPlacement];
