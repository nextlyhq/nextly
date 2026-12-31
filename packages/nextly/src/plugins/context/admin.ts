/**
 * How a plugin appears in the admin: its appearance, its setup and its
 * admin config.
 */

import type { AdminPlacement } from "../admin-placement";
import type { PluginTileTint } from "../declaration/tints";

// ============================================================
// Plugin Admin Appearance Interface
// ============================================================

/**
 * Sidebar appearance customization for plugins.
 *
 * Allows plugin authors to customize how their plugin appears
 * in the admin sidebar. All fields are optional — unset fields
 * use sensible defaults (Package icon, plugin name as label).
 *
 * @example
 * ```typescript
 * admin: {
 *   appearance: {
 *     icon: "BarChart",       // Lucide icon name
 *     label: "Analytics",     // Custom sidebar label
 *     badge: "Beta",          // Badge text
 *     badgeVariant: "secondary",
 *   },
 * }
 * ```
 */
export interface PluginAdminAppearance {
  /** Lucide icon name for the plugin's sidebar entry */
  icon?: string;
  /**
   * URL of an image the plugin ships, for a plugin that wants its own branding
   * rather than a built-in glyph. Takes precedence over `icon` where both are
   * declared, and the admin scales it rather than cropping, so a rectangular
   * logo keeps its proportions.
   *
   * `icon` remains the common case: a lucide name is theme-aware by
   * construction, while an image has to work on both the light and the dark
   * surface on its own.
   */
  iconAsset?: string;
  /**
   * @experimental The tint of the plugin's tile on the Plugins screen, where
   * its icon sits on a solid tile: one of eight names (`PLUGIN_TILE_TINTS`),
   * each defined for light and dark by the admin's theme, never a colour
   * value. Without one, or with a name outside the eight, the tile is slate.
   * The rail's icons stay one colour whatever this says. Mirrored by the
   * declaration's `admin.tint`.
   */
  tint?: PluginTileTint;
  /** Custom label override (defaults to plugin name) */
  label?: string;
  /** Badge text shown next to the plugin name (e.g., "Beta", "New") */
  badge?: string;
  /** Badge variant for styling */
  badgeVariant?: "default" | "secondary" | "destructive" | "outline";
}

/**
 * @experimental Where a plugin's setup lives (`PluginAdminConfig.setup`).
 */
interface PluginAdminSetup {
  /**
   * The page that holds the plugin's setup: one of its own pages, written as
   * `/admin/plugins/<slug>/<path>`, where `<path>` is a
   * `contributes.admin.pages` entry's `path`. A value naming anything else is
   * ignored, as if the plugin named no setup page.
   */
  page: string;
  /**
   * The path of one of the plugin's own `GET` routes (`contributes.routes`)
   * that answers how many of its setup steps are done and how many there are,
   * as `{ done, total }` (`pluginSetupProgress` in the plugin SDK builds it).
   * The count is read from the route when the Plugins screen is drawn, with
   * the route's own permission, rather than carried in the admin's start-up
   * data, so starting the admin reads no plugin's state. Without it the
   * screen shows no progress. A path naming no such route is ignored.
   */
  progress?: string;
}

// ============================================================
// Plugin Admin Config Interface
// ============================================================

/**
 * Plugin admin configuration for sidebar placement and appearance.
 *
 * Allows plugins to declare their sidebar placement, sort order,
 * appearance customization, and description for the plugin settings page.
 *
 * @example
 * ```typescript
 * import { definePlugin, AdminPlacement } from 'nextly';
 *
 * export const analyticsPlugin = definePlugin({
 *   name: 'Analytics Dashboard',
 *   admin: {
 *     placement: AdminPlacement.USERS,
 *     order: 60,
 *     description: 'User analytics and insights',
 *     appearance: {
 *       icon: 'BarChart',
 *       label: 'Analytics',
 *       badge: 'Beta',
 *       badgeVariant: 'secondary',
 *     },
 *   },
 * });
 * ```
 */
export interface PluginAdminConfig {
  /**
   * Where this plugin's menu items appear, for each item that names no place
   * of its own (a menu item's `section` names one per item).
   *
   * Use `AdminPlacement` constants for TypeScript autocomplete:
   * - `AdminPlacement.STANDALONE` (the main menu, as the plugin's own item)
   * - `AdminPlacement.COLLECTIONS` (inside Collections)
   * - `AdminPlacement.SINGLES` (inside Singles)
   * - `AdminPlacement.USERS` (inside Users)
   * - `AdminPlacement.SETTINGS` (inside Settings)
   * - `AdminPlacement.NONE` (no menu, by choice)
   *
   * If not set, an item that names no place either gets no menu link: its
   * page opens by its address, from links inside the plugin's own pages and,
   * as the plugin's main page, from its "Open", and a development start warns
   * about it. There is no Plugins place. A place never grants access: each
   * page's own permission decides who sees it.
   */
  placement?: AdminPlacement;

  /** Sort order when placed in a group (lower = higher position, default: 100) */
  order?: number;

  /**
   * Position anchor for standalone plugins.
   * Specifies which built-in sidebar section this plugin's icon appears after.
   *
   * Valid values: `"dashboard"` | `"collections"` | `"singles"` | `"media"` | `"plugins"` | `"users"`
   *
   * Only applies when `placement` is `AdminPlacement.STANDALONE`.
   * If multiple standalone plugins share the same `after`, they are sorted by `order`.
   * Defaults to `"plugins"` (after the Plugins icon).
   *
   * @example
   * ```ts
   * admin: {
   *   placement: AdminPlacement.STANDALONE,
   *   after: "collections", // icon appears right after Collections
   *   order: 10,
   * }
   * ```
   */
  after?:
    | "dashboard"
    | "collections"
    | "singles"
    | "media"
    | "plugins"
    | "users"
    | "settings";

  /**
   * The plugin's main page: where its own rail item goes when it is opened,
   * for a plugin placed `AdminPlacement.STANDALONE`, and where the Plugins
   * screen's "Open" button will go, wherever its items are placed, once that
   * screen draws one. Written the way a menu item's `to` is:
   *
   * - one of the plugin's own pages, as `/admin/plugins/<slug>/<path>`, where
   *   `<path>` is a `contributes.admin.pages` entry's `path`;
   * - one of the plugin's own collections, as `/admin/collections/<slug>`,
   *   with the slug the plugin declares. A host's `rename` is applied, as it
   *   is to a menu item naming the collection, so the link follows the slug
   *   the host registered. A sub-path, a query or a hash after either is kept.
   *
   * A reader who may not open it (a collection they cannot read, a page whose
   * `requiredPermission` they lack) is sent where it would go without one.
   * Without it, the rail item opens the first of the plugin's collections the
   * reader can see, in the order its panel lists them, and with none, the
   * first menu item its panel lists. A value naming anything else is ignored,
   * as if unset, and reported at start-up in development.
   *
   * A site can override it per plugin in `admin.pluginOverrides`, as it can
   * `placement` and `order`.
   *
   * @example
   * ```ts
   * admin: {
   *   placement: AdminPlacement.STANDALONE,
   *   landing: "/admin/plugins/analytics/overview",
   * }
   * ```
   */
  landing?: string;

  /**
   * @experimental The plugin's settings page: where the Plugins screen's
   * "Settings" button will go once that screen draws one; this mark is read
   * now so a plugin can declare it ahead. One of the plugin's own pages, as `/admin/plugins/<slug>/<path>`, where
   * `<path>` is a `contributes.admin.pages` entry's `path`; it may be placed
   * anywhere, or nowhere, like any other page.
   *
   * A reader who may not open it (a page whose `requiredPermission` they
   * lack) is sent where "Settings" would go without it. A value naming
   * anything else is ignored, as if unset, and reported at start-up in
   * development.
   *
   * @example
   * ```ts
   * admin: {
   *   placement: AdminPlacement.STANDALONE,
   *   landing: "/admin/plugins/analytics/overview",
   *   settingsPage: "/admin/plugins/analytics/settings",
   * }
   * ```
   */
  settingsPage?: string;

  /**
   * @experimental Where the plugin's setup lives, and how the running plugin
   * reports how far along it is. The Plugins screen points to `page` while
   * setup is unfinished, and lists no steps of its own: they stay on the
   * plugin's page. Mirrored by the declaration's `admin.setup`.
   *
   * @example
   * ```ts
   * admin: {
   *   setup: {
   *     page: "/admin/plugins/analytics/overview",
   *     progress: "/setup-progress",
   *   },
   * }
   * ```
   */
  setup?: PluginAdminSetup;

  /** Plugin description shown on the plugin settings page */
  description?: string;

  /** Sidebar appearance customization (icon, label, badge) */
  appearance?: PluginAdminAppearance;
}
