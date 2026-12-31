/**
 * Where a plugin's own rail item lands: the `landing` the plugin, or the site
 * through `admin.pluginOverrides`, names, resolved to the admin address the
 * rail links to; and what start-up says about it in development.
 *
 * One resolution for both readers. The admin metadata serializes what it
 * resolves to, and the start-up report names what it refused, so the value a
 * developer is warned about is exactly the value the admin goes without.
 *
 * @module plugins/plugin-landing
 */
import type { Logger } from "../shared/types";
import type {
  PluginItemOverride,
  PluginOverride,
} from "../shared/types/config";

import type {
  PluginAdminPage,
  PluginMenuItemFields,
} from "./admin-contributions";
import type { AdminPlacement } from "./admin-placement";
import { pluginCollectionSlugs } from "./plugin-admin-meta";
import type { PluginDefinition } from "./plugin-context";
import { ownPageRegistered } from "./plugin-panel";
import { pluginAdminSlug, pluginPageAddress } from "./plugin-slug";
import { renamedSlug, retargetedTo } from "./served-collection-slug";

/** Where a collection's list is, ahead of its slug. */
const COLLECTIONS_PREFIX = "/admin/collections/";

/** A plugin's landing: none named, resolved to an admin address, or refused. */
export type PluginLanding =
  | { readonly kind: "unset" }
  | {
      readonly kind: "resolved";
      /** The admin address the rail item links to. */
      readonly href: string;
    }
  | {
      readonly kind: "unknown";
      /** The value as written, which names nothing the plugin owns. */
      readonly declared: string;
      /** Whether the site's override or the plugin itself wrote it. */
      readonly source: "pluginOverrides" | "plugin";
    };

/** A place a plugin's menu item or page can be drawn in. */
export type PluginPlace = AdminPlacement;

/** The places there are, and nothing else: no Plugins place. */
const PLACES: ReadonlySet<string> = new Set<PluginPlace>([
  "standalone",
  "collections",
  "singles",
  "users",
  "settings",
  "none",
]);

/**
 * Where something lands, and whether a place was named for it: `"none"` by
 * choice is named, and silences the start-up warning; no place at all (or one
 * naming the retired Plugins place) is not.
 */
export interface ResolvedPlace {
  readonly place: PluginPlace;
  readonly named: boolean;
}

/** `value` as a place, or `undefined` when it names none there is. */
function placeOf(value: unknown): PluginPlace | undefined {
  return typeof value === "string" && PLACES.has(value)
    ? (value as PluginPlace)
    : undefined;
}

/**
 * What the first of `candidates` that is set says, in order: a place there
 * is, or, for one naming the retired Plugins place or a section no longer
 * offered, no place (and not named, so a development start warns). A value
 * left unset defers to the next, and with none set nothing is placed.
 */
function firstNamed(candidates: readonly unknown[]): ResolvedPlace {
  const set = candidates.find(candidate => candidate !== undefined);
  const place = placeOf(set);
  return place === undefined
    ? { place: "none", named: false }
    : { place, named: true };
}

/**
 * The placement a plugin is drawn in: the site's override, then the plugin's
 * own, then no place, since there is no Plugins place to fall back to. The
 * admin metadata and the start-up report both read it here, so a plugin the
 * report calls standalone is one the rail draws as such.
 */
export function resolvedPluginPlacement(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): PluginPlace {
  return firstNamed([hostOverride?.placement, plugin.admin?.placement]).place;
}

/**
 * Where one of the plugin's menu items is drawn: the site's override for that
 * item (by its `to`, or for a collection link, by the slug the site renamed
 * it to), then the item's own `section`, then the plugin's placement.
 */
export function resolvedItemPlace(
  plugin: PluginDefinition,
  item: Pick<PluginMenuItemFields, "to" | "section" | "collection">,
  hostOverride: PluginOverride | undefined
): ResolvedPlace {
  return firstNamed([
    itemOverride(plugin, item, hostOverride)?.placement,
    item.section,
    hostOverride?.placement,
    plugin.admin?.placement,
  ]);
}

/**
 * The site's override for one menu item: keyed by the item's `to` as the
 * plugin writes it, or, for a link to one of its collections, as the address
 * the site's rename makes of it.
 */
export function itemOverride(
  plugin: PluginDefinition,
  item: Pick<PluginMenuItemFields, "to" | "collection">,
  hostOverride: PluginOverride | undefined
): PluginItemOverride | undefined {
  const items = hostOverride?.items;
  if (items === undefined) return undefined;
  const declared = items[item.to];
  if (declared !== undefined || item.collection === undefined) return declared;
  const renamed = renamedSlug(plugin.renameMap ?? {}, item.collection);
  return items[retargetedTo(item.to, item.collection, renamed)];
}

/**
 * Where one of the plugin's pages belongs: the place of a menu item linking
 * to it (a child item following its parent), and without one that names a
 * place, the page's own `section`, then the plugin's placement.
 */
export function resolvedPagePlace(
  plugin: PluginDefinition,
  page: Pick<PluginAdminPage, "path" | "section">,
  hostOverride: PluginOverride | undefined
): ResolvedPlace {
  const linking = linkingItemPlaces(plugin, page, hostOverride);
  const placed = linking.find(place => place.place !== "none");
  if (placed !== undefined) return placed;
  // A page linked only from items put nowhere by choice is nowhere by choice:
  // a linking item's place comes ahead of the page's and the plugin's, so an
  // item the site or the plugin puts nowhere takes its page with it.
  if (linking.length > 0) return NONE_BY_CHOICE;
  return firstNamed([
    page.section,
    hostOverride?.placement,
    plugin.admin?.placement,
  ]);
}

/** No place, named: an item or page put nowhere on purpose. */
const NONE_BY_CHOICE: ResolvedPlace = { place: "none", named: true };

/**
 * The places of the menu items linking to `page` that name one, in menu
 * order; a child item linking to it counts with its parent's place.
 */
function linkingItemPlaces(
  plugin: PluginDefinition,
  page: Pick<PluginAdminPage, "path" | "forbidsFraming">,
  hostOverride: PluginOverride | undefined
): ResolvedPlace[] {
  const href = pluginPageAddress(
    pluginAdminSlug(plugin.name),
    page.path,
    page.forbidsFraming
  );
  const links = (to: string) => (to.split(/[?#]/, 1)[0] ?? "") === href;
  return (plugin.contributes?.admin?.menu ?? []).flatMap(item => {
    const linked =
      links(item.to) || (item.children ?? []).some(child => links(child.to));
    if (!linked) return [];
    const place = resolvedItemPlace(plugin, item, hostOverride);
    return place.named ? [place] : [];
  });
}

/**
 * The plugin's landing, with the site's override winning over the plugin's
 * own as it does for placement and order.
 *
 * Accepts the forms a menu item's `to` is written in: one of the plugin's own
 * pages, `/admin/plugins/<slug>/<path>`, and one of its own collections,
 * `/admin/collections/<slug>`. A collection is resolved as a menu item naming
 * it is (`retargetedTo`), so a host's rename moves the link with the slug. It
 * may also be named by the slug the host registered, which is the one a site
 * writing an override knows. Anything else is `unknown`: a link to an address
 * the plugin does not own could go anywhere, and an ignored value falls back
 * to the landing the plugin had without it.
 */
export function resolvePluginLanding(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): PluginLanding {
  const fromOverride = hostOverride?.landing;
  const declared = fromOverride ?? plugin.admin?.landing;
  if (declared === undefined) return { kind: "unset" };
  const source = fromOverride === undefined ? "plugin" : "pluginOverrides";

  // Configuration is written in plain JavaScript too, where nothing stops a
  // value that is not a string; it is refused rather than read as a path.
  if (typeof declared !== "string") {
    return { kind: "unknown", declared: String(declared), source };
  }
  const href = ownedDestination(plugin, declared);
  return href === undefined
    ? { kind: "unknown", declared, source }
    : { kind: "resolved", href };
}

/**
 * The admin address `declared` resolves to when it names one of the plugin's
 * own pages or collections, or `undefined` when it names neither.
 */
function ownedDestination(
  plugin: PluginDefinition,
  declared: string
): string | undefined {
  // The address without a query or hash, which are carried through unchanged.
  const [path = ""] = declared.split(/[?#]/, 1);

  if (path.startsWith(COLLECTIONS_PREFIX)) {
    const [named = ""] = path.slice(COLLECTIONS_PREFIX.length).split("/", 1);
    return ownedCollectionDestination(plugin, declared, named);
  }

  // One of the plugin's pages, matched as a menu item linking to one is.
  return ownPageRegistered(plugin, declared) === true ? declared : undefined;
}

/**
 * The address `declared` resolves to when the collection it `named` is one of
 * the plugin's own, by the slug it declared or the one the host registered.
 *
 * A declared slug wins over a registered one across the whole set: renames
 * may chain (`reports` to `exports`, `exports` to `data-exports`), and the
 * plugin's author writes the slug they declared.
 */
function ownedCollectionDestination(
  plugin: PluginDefinition,
  declared: string,
  named: string
): string | undefined {
  const renameMap = plugin.renameMap ?? {};
  const slugs = pluginCollectionSlugs(plugin);
  if (slugs.includes(named)) {
    return retargetedTo(declared, named, renamedSlug(renameMap, named));
  }
  return slugs.some(slug => renamedSlug(renameMap, slug) === named)
    ? declared
    : undefined;
}

/** One line of the start-up report about plugins' landings. */
export interface PluginLandingWarning {
  readonly kind: "plugin-landing-unknown" | "plugin-landing-missing";
  readonly plugin: string;
  readonly message: string;
}

/**
 * What a development start says about the plugins' landings, and nothing
 * anywhere else: the value it reports is already ignored in every
 * environment, so a production log would gain a line nobody there can act on.
 *
 * Two things are reported, neither of them fatal:
 * - a landing that names neither one of the plugin's pages nor one of its
 *   collections, which is ignored;
 * - a standalone plugin with no landing and no collections, whose rail item
 *   then opens the first menu item of its panel, which may not be the page
 *   its author meant people to start on.
 *
 * Disabled plugins are skipped: they draw no menu items and no pages.
 */
export function pluginLandingWarnings(
  plugins: readonly PluginDefinition[],
  pluginOverrides: Record<string, PluginOverride> | undefined,
  nodeEnv: string | undefined
): PluginLandingWarning[] {
  return developmentWarnings(
    plugins,
    pluginOverrides,
    nodeEnv,
    landingWarnings
  );
}

/**
 * What `warn` says about each enabled plugin, on a development start only.
 * A disabled plugin draws no menu items and no pages, so it has nothing to
 * report.
 */
function developmentWarnings<W>(
  plugins: readonly PluginDefinition[],
  pluginOverrides: Record<string, PluginOverride> | undefined,
  nodeEnv: string | undefined,
  warn: (
    plugin: PluginDefinition,
    slug: string,
    hostOverride: PluginOverride | undefined
  ) => W[]
): W[] {
  if (nodeEnv !== "development") return [];
  return plugins.flatMap(plugin => {
    if (plugin.enabled === false) return [];
    const slug = pluginAdminSlug(plugin.name);
    return warn(plugin, slug, pluginOverrides?.[slug]);
  });
}

/** One plugin's landing warnings (`pluginLandingWarnings`). */
function landingWarnings(
  plugin: PluginDefinition,
  slug: string,
  hostOverride: PluginOverride | undefined
): PluginLandingWarning[] {
  const landing = resolvePluginLanding(plugin, hostOverride);
  const warnings: PluginLandingWarning[] = [];

  if (landing.kind === "unknown") {
    const where =
      landing.source === "pluginOverrides"
        ? `The site's admin.pluginOverrides["${slug}"].landing`
        : `Plugin "${plugin.name}"'s admin.landing`;
    warnings.push({
      kind: "plugin-landing-unknown",
      plugin: plugin.name,
      message:
        `${where} names "${landing.declared}", which is neither one of its ` +
        `pages (/admin/plugins/${slug}/<path>) nor one of its collections ` +
        `(/admin/collections/<slug>). It is ignored.`,
    });
  }

  if (
    landing.kind !== "resolved" &&
    resolvedPluginPlacement(plugin, hostOverride) === "standalone" &&
    pluginCollectionSlugs(plugin).length === 0 &&
    listsMenuItems(plugin, hostOverride)
  ) {
    warnings.push({
      kind: "plugin-landing-missing",
      plugin: plugin.name,
      message:
        `Plugin "${plugin.name}" is placed standalone and names no landing ` +
        `page, and has no collections, so its rail item opens the first ` +
        `menu item its panel lists. Name the page to start on with ` +
        `admin.landing.`,
    });
  }
  return warnings;
}

/**
 * Whether the plugin's own standalone panel lists a menu item: one declaring
 * no section, which defers to the plugin's placement, or the standalone
 * section itself. An item placed in another section is listed there, so it is
 * not one this plugin's rail item could open.
 */
function listsMenuItems(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): boolean {
  const items = plugin.contributes?.admin?.menu ?? [];
  return items.some(
    item => resolvedItemPlace(plugin, item, hostOverride).place === "standalone"
  );
}

/**
 * The plugin's settings page, the one its "Settings" opens: one of its own
 * pages, wherever it is placed. Anything else is `unknown`, ignored as if
 * unset, as a landing naming something the plugin does not own is.
 */
export function resolvePluginSettingsPage(
  plugin: PluginDefinition
): PluginLanding {
  const declared = plugin.admin?.settingsPage;
  if (declared === undefined) return { kind: "unset" };
  if (typeof declared !== "string") {
    return { kind: "unknown", declared: String(declared), source: "plugin" };
  }
  return ownPageRegistered(plugin, declared) === true
    ? { kind: "resolved", href: declared }
    : { kind: "unknown", declared, source: "plugin" };
}

/** One line of the start-up report about where plugins' pages appear. */
export interface PluginPlaceWarning {
  readonly kind:
    | "plugin-page-no-place"
    | "plugin-collection-no-place"
    | "plugin-item-retired-place"
    | "plugin-settings-page-unknown";
  readonly plugin: string;
  readonly message: string;
}

/**
 * What a development start says about where plugins' pages appear, and
 * nothing anywhere else, never in the admin:
 * - each page with no place in any menu, which no named place (or one naming
 *   the retired Plugins place) leaves without a menu link. It still opens by
 *   its address, from links inside the plugin's own pages, and, as the main
 *   page, from the plugin's "Open". A page put nowhere by choice (`"none"`)
 *   is not reported;
 * - each menu item whose own `section`, or the site's override for it, names
 *   something that is not a place, which leaves the item without a link;
 * - each shown collection with no place, which no menu lists;
 * - a settings page naming a page the plugin does not register, which is
 *   ignored.
 *
 * Disabled plugins are skipped: they draw no menu items and no pages.
 */
export function pluginPlaceWarnings(
  plugins: readonly PluginDefinition[],
  pluginOverrides: Record<string, PluginOverride> | undefined,
  nodeEnv: string | undefined
): PluginPlaceWarning[] {
  return developmentWarnings(
    plugins,
    pluginOverrides,
    nodeEnv,
    (plugin, slug, hostOverride) => [
      ...pagesWithNoPlace(plugin, hostOverride),
      ...itemsNamingNoPlace(plugin, hostOverride),
      ...collectionsWithNoPlace(plugin, hostOverride),
      ...unknownSettingsPage(plugin, slug),
    ]
  );
}

function pagesWithNoPlace(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): PluginPlaceWarning[] {
  const pages = plugin.contributes?.admin?.pages ?? [];
  return pages
    .filter(page => !resolvedPagePlace(plugin, page, hostOverride).named)
    .map(page => ({
      kind: "plugin-page-no-place",
      plugin: plugin.name,
      message:
        `Plugin ${plugin.name}'s page ${page.path.replace(/^\/+/, "")} ` +
        `has no place in the menu. It opens only from Installed. Name a ` +
        `place in its admin menu to show it.`,
    }));
}

/**
 * Items named by themselves, or by the site's override for them, but naming
 * no place there. Such an item's page may still have a place through the
 * plugin, so the page warning never mentions the item that lost its link.
 */
function itemsNamingNoPlace(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): PluginPlaceWarning[] {
  return (plugin.contributes?.admin?.menu ?? []).flatMap(item => {
    const overridden = itemOverride(plugin, item, hostOverride)?.placement;
    const set = overridden !== undefined ? overridden : item.section;
    if (set === undefined || placeOf(set) !== undefined) return [];
    return [
      {
        kind: "plugin-item-retired-place" as const,
        plugin: plugin.name,
        message:
          `Plugin ${plugin.name}'s menu item ${item.to} names "${String(set)}", ` +
          `which is not a place, so it has no menu link. Name a place for it: ` +
          `standalone, collections, singles, users, settings or none.`,
      },
    ];
  });
}

function collectionsWithNoPlace(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): PluginPlaceWarning[] {
  return unplacedCollections(plugin, hostOverride).map(slug => ({
    kind: "plugin-collection-no-place",
    plugin: plugin.name,
    message:
      `Plugin ${plugin.name}'s collection ${slug} has no place in the menu. ` +
      `Name a place in its admin config (admin.placement) to show it.`,
  }));
}

function unknownSettingsPage(
  plugin: PluginDefinition,
  slug: string
): PluginPlaceWarning[] {
  const settings = resolvePluginSettingsPage(plugin);
  if (settings.kind !== "unknown") return [];
  return [
    {
      kind: "plugin-settings-page-unknown",
      plugin: plugin.name,
      message:
        `Plugin "${plugin.name}"'s admin.settingsPage names ` +
        `"${settings.declared}", which is not one of its pages ` +
        `(/admin/plugins/${slug}/<path>). It is ignored.`,
    },
  ];
}

/**
 * Report the landing and place warnings of a development start to the host's
 * logger, where every other plugin start-up report goes; nothing elsewhere.
 */
export function reportPluginLandingWarnings(
  plugins: readonly PluginDefinition[],
  pluginOverrides: Record<string, PluginOverride> | undefined,
  nodeEnv: string | undefined,
  logger: Logger
): void {
  for (const warning of [
    ...pluginLandingWarnings(plugins, pluginOverrides, nodeEnv),
    ...pluginPlaceWarnings(plugins, pluginOverrides, nodeEnv),
  ]) {
    logger.warn?.(warning.message, {
      kind: warning.kind,
      plugin: warning.plugin,
    });
  }
}

/**
 * The plugin's collections that land in no menu: a collection is listed in
 * its plugin's place, so with no place named (or the retired Plugins place)
 * one the admin shows has no link, unless a menu item with a place links to
 * it. A hidden collection is never listed anyway, and one put nowhere by
 * choice (`"none"`) is not reported.
 */
function unplacedCollections(
  plugin: PluginDefinition,
  hostOverride: PluginOverride | undefined
): string[] {
  if (firstNamed([hostOverride?.placement, plugin.admin?.placement]).named) {
    return [];
  }
  const linked = new Set(
    (plugin.contributes?.admin?.menu ?? [])
      .filter(item => resolvedItemPlace(plugin, item, hostOverride).named)
      // A child item is drawn in its parent's place, so its link counts too.
      .flatMap(item => [item, ...(item.children ?? [])])
      .flatMap(item => {
        const [path = ""] = item.to.split(/[?#]/, 1);
        const named = path.startsWith(COLLECTIONS_PREFIX)
          ? path.slice(COLLECTIONS_PREFIX.length).split("/", 1)[0]
          : undefined;
        return [item.collection, named].filter(
          (slug): slug is string => slug !== undefined
        );
      })
  );
  const shown = [
    ...(plugin.contributes?.collections ?? []),
    ...(plugin.collections ?? []),
  ].filter(collection => collection.admin?.hidden !== true);
  // A link may name the collection by its declared slug or by the slug the
  // site's rename serves it under; either reaches the same collection.
  const renameMap = plugin.renameMap ?? {};
  return Array.from(new Set(shown.map(collection => collection.slug))).filter(
    slug => !linked.has(slug) && !linked.has(renamedSlug(renameMap, slug))
  );
}
