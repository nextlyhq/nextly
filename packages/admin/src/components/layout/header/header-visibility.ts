import type {
  PluginMetadata,
  PluginUserMenuItemMeta,
} from "@admin/types/branding";

/**
 * Built-in admin header buttons a plugin may hide. The user/account dropdown is
 * intentionally not controllable (logout must stay reachable). Mirrors the core
 * `HeaderButtonId` (contributes.admin.header). `notifications` is the Inbox
 * button at the rail's foot; the id keeps the name plugins already use.
 */
export type HeaderButtonId = "github" | "discord" | "docs" | "notifications";

const ALL_BUTTONS: readonly HeaderButtonId[] = [
  "github",
  "discord",
  "docs",
  "notifications",
];

/**
 * Resolve which built-in header buttons are hidden, union-merged across plugins:
 * a button is hidden if ANY plugin sets `hideDefaults` or lists it in `hide`.
 *
 * Branding only carries enabled plugins' contributions (the server omits header
 * for disabled plugins), so no enabled-check is needed here.
 */
export function computeHiddenHeaderButtons(
  plugins: PluginMetadata[] | undefined
): Set<HeaderButtonId> {
  const hidden = new Set<HeaderButtonId>();
  for (const plugin of plugins ?? []) {
    const header = plugin.header;
    if (!header) continue;
    if (header.hideDefaults) {
      for (const id of ALL_BUTTONS) hidden.add(id);
    }
    for (const id of header.hide ?? []) hidden.add(id);
  }
  return hidden;
}

/**
 * Where a plugin's own item goes: the bar's right end (the default), the
 * rail's foot above the Inbox, or the person's menu.
 */
export type PluginItemPlace = "bar" | "rail-foot" | "menu";

/** The place a plugin's own item goes; the bar's right end unless it says. */
export function pluginItemPlace(plugin: PluginMetadata): PluginItemPlace {
  return plugin.header?.place ?? "bar";
}

const DEFAULT_ORDER = 100;

/**
 * The plugins whose own item goes to `place`, by their admin order. Plugins of
 * equal order keep the order they were configured in, as the bar always drew
 * them.
 */
function pluginsAt(
  plugins: PluginMetadata[] | undefined,
  place: PluginItemPlace
): PluginMetadata[] {
  return (plugins ?? [])
    .filter(plugin => pluginItemPlace(plugin) === place)
    .sort((a, b) => (a.order ?? DEFAULT_ORDER) - (b.order ?? DEFAULT_ORDER));
}

/** One plugin's own mounted item: the component path its config names. */
export interface PluginHeaderItem {
  name: string;
  slot: string;
}

/**
 * The plugins' own mounted items at the bar's right end or the rail's foot,
 * in plugin order. `header.slot` is the current spelling and wins over the
 * deprecated `headerSlot`. An item that chose another place is not drawn here.
 */
export function pluginHeaderItems(
  plugins: PluginMetadata[] | undefined,
  place: "bar" | "rail-foot" = "bar"
): PluginHeaderItem[] {
  return pluginsAt(plugins, place)
    .map(plugin => ({
      name: plugin.name,
      slot: plugin.header?.slot ?? plugin.headerSlot,
    }))
    .filter((item): item is PluginHeaderItem => Boolean(item.slot));
}

/** One plugin's item in the person's menu, with the plugin it belongs to. */
export type PluginUserMenuEntry = PluginUserMenuItemMeta & { plugin: string };

/** Whether an item goes somewhere or does something, and not both. */
function hasOneTarget(item: PluginUserMenuItemMeta): boolean {
  return (item.to === undefined) !== (item.action === undefined);
}

/**
 * The plugins' items in the person's menu, by plugin order, then in the order
 * the plugins are registered, as the bar and the rail's foot draw theirs. One
 * with neither a link nor an action, or both, is left out.
 */
export function pluginUserMenuItems(
  plugins: PluginMetadata[] | undefined
): PluginUserMenuEntry[] {
  return pluginsAt(plugins, "menu").flatMap(plugin => {
    const item = plugin.header?.item;
    if (!item || !hasOneTarget(item)) return [];
    return [{ ...item, plugin: plugin.name }];
  });
}

/**
 * How many plugin items the person's menu draws. It keeps the menu short. The
 * server's development note on start-up names the items past it, with its own
 * copy of the number, which `header-visibility.parity.test.ts` holds to this
 * one by comparing what both name.
 */
const USER_MENU_PLUGIN_ROWS = 2;

/**
 * Where each plugin item in the person's menu is drawn: the first two in the
 * menu itself, and the rest in the rail's Help menu and the command palette,
 * in the order handed. The one rule all three places read.
 */
export function splitPluginUserMenuItems(
  items: readonly PluginUserMenuEntry[]
): { menu: PluginUserMenuEntry[]; help: PluginUserMenuEntry[] } {
  return {
    menu: items.slice(0, USER_MENU_PLUGIN_ROWS),
    help: items.slice(USER_MENU_PLUGIN_ROWS),
  };
}
