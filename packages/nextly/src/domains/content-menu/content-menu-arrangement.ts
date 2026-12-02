/**
 * How the Content menu arranges a reader's content types: each of the site's
 * content groups as a heading holding its collections and Singles together,
 * then the items that name no group under "Collections" and then "Singles",
 * then one group for each plugin that places its content in the menu.
 *
 * Computed here, from the rows the reader may read, so every surface that
 * draws the menu draws one arrangement, and a group holding nothing this
 * reader may read is never answered.
 *
 * - **Order.** Items by `admin.order` (100 when unset), then the order the
 *   site declares them: the configuration's own order for the types declared
 *   in code, collections before Singles; then the types made in the Schema
 *   Builder, in the order they were made; then by slug, so equal rows always
 *   come in one order.
 * - **Groups.** A group is named by `admin.group`, which the registry already
 *   answers for the deprecated `sidebarGroup` too. Names are one group with
 *   surrounding spaces dropped and case ignored, shown by the first spelling
 *   with a capital letter, else the first. A group sits where its first item
 *   falls in that order.
 * - **Plugins.** A plugin's types (a row whose `source` is `plugin:<name>`)
 *   are listed in one group of the plugin's own, after everything else, when
 *   the plugin is placed in Collections or Singles. A plugin placed anywhere
 *   else (its own rail item, or the Plugins section) lists its collections
 *   there, so they are left out here; its Singles, which no such place lists,
 *   are arranged as the site's own, as the admin always listed them. A row
 *   naming a plugin the configuration no longer declares is arranged as the
 *   site's own too, so nothing the reader may read is lost.
 * - **Hidden.** A type marked `admin.hidden` is not listed.
 *
 * @module domains/content-menu/content-menu-arrangement
 */

/** A collection or Single the menu lists, by its registered slug. */
export interface ContentMenuItem {
  kind: "collection" | "single";
  slug: string;
}

/** One heading of the Content menu and the items under it, in order. */
export type ContentMenuGroup =
  /** One of the site's content groups. `key` is its name, trimmed and lowercased. */
  | { kind: "group"; key: string; name: string; items: ContentMenuItem[] }
  /** The collections that name no group. */
  | { kind: "collections"; items: ContentMenuItem[] }
  /** The Singles that name no group. */
  | { kind: "singles"; items: ContentMenuItem[] }
  /** A plugin's types, under the plugin's name (`plugin`), shown as the admin names it. */
  | { kind: "plugin"; plugin: string; items: ContentMenuItem[] };

/** What the arrangement reads of the configuration. */
export interface ContentMenuDeclarations {
  /** The slugs the site declares in code, in its configuration's order. */
  collections: readonly string[];
  singles: readonly string[];
  /** Each plugin, in the configuration's order, and whether it is placed in the Content menu. */
  plugins: ReadonlyArray<{ name: string; inContentMenu: boolean }>;
}

/** The order an item takes when it sets none, as the Schema Builder's default. */
const DEFAULT_ORDER = 100;

/** A row as the menu reads it. */
interface Placed {
  item: ContentMenuItem;
  order: number;
  /** Where the site declares it: code first (collections, then Singles), then Builder-made. */
  declared: number;
  createdAt: number;
  group: string | null;
  plugin: string | null;
}

/** The registry rows a reader may read, as the content menu read answers them. */
export interface ContentMenuRows {
  collections: readonly Record<string, unknown>[];
  singles: readonly Record<string, unknown>[];
}

/** The reader's content types, arranged into the Content menu's headings. */
export function arrangeContentMenu(
  rows: ContentMenuRows,
  declarations: ContentMenuDeclarations
): ContentMenuGroup[] {
  const inContent = new Map(
    declarations.plugins.map(plugin => [plugin.name, plugin.inContentMenu])
  );
  const declaredRank = new Map<string, number>();
  declarations.collections.forEach((slug, i) =>
    declaredRank.set(`collection:${slug}`, i)
  );
  declarations.singles.forEach((slug, i) =>
    declaredRank.set(`single:${slug}`, declarations.collections.length + i)
  );
  const notDeclared =
    declarations.collections.length + declarations.singles.length;

  const placed: Placed[] = [];
  const add = (kind: ContentMenuItem["kind"], row: Record<string, unknown>) => {
    const slug = typeof row.slug === "string" ? row.slug : null;
    if (slug === null) return;
    const admin = isRecord(row.admin) ? row.admin : {};
    if (admin.hidden === true) return;
    const plugin = pluginOf(row.source);
    // A plugin placed elsewhere lists its collections there; its Singles, and
    // the types of a plugin the configuration no longer declares, are
    // arranged as the site's own.
    if (
      plugin !== null &&
      inContent.get(plugin) === false &&
      kind === "collection"
    ) {
      return;
    }
    const ownedByPlugin = plugin !== null && inContent.get(plugin) === true;
    placed.push({
      item: { kind, slug },
      order: typeof admin.order === "number" ? admin.order : DEFAULT_ORDER,
      declared: declaredRank.get(`${kind}:${slug}`) ?? notDeclared,
      createdAt: timeOf(row.createdAt),
      group: ownedByPlugin ? null : groupName(admin.group),
      plugin: ownedByPlugin ? plugin : null,
    });
  };
  rows.collections.forEach(row => add("collection", row));
  rows.singles.forEach(row => add("single", row));
  placed.sort(byMenuOrder);

  const groups = new Map<string, { name: string; items: ContentMenuItem[] }>();
  const collections: ContentMenuItem[] = [];
  const singles: ContentMenuItem[] = [];
  const plugins = new Map<string, ContentMenuItem[]>();
  for (const entry of placed) {
    if (entry.plugin !== null) {
      const items = plugins.get(entry.plugin) ?? [];
      items.push(entry.item);
      plugins.set(entry.plugin, items);
    } else if (entry.group !== null) {
      const key = entry.group.toLowerCase();
      const group = groups.get(key);
      if (group === undefined) {
        // Placed here, where its first item falls in the menu's order.
        groups.set(key, { name: entry.group, items: [entry.item] });
      } else {
        // One shown spelling: the first with a capital letter wins over an
        // all-lowercase one met earlier.
        if (!hasCapital(group.name) && hasCapital(entry.group)) {
          group.name = entry.group;
        }
        group.items.push(entry.item);
      }
    } else if (entry.item.kind === "collection") {
      collections.push(entry.item);
    } else {
      singles.push(entry.item);
    }
  }

  const arranged: ContentMenuGroup[] = [...groups].map(([key, group]) => ({
    kind: "group",
    key,
    name: group.name,
    items: group.items,
  }));
  if (collections.length > 0)
    arranged.push({ kind: "collections", items: collections });
  if (singles.length > 0) arranged.push({ kind: "singles", items: singles });
  // Plugin groups last, in the order the configuration declares the plugins.
  for (const { name } of declarations.plugins) {
    const items = plugins.get(name);
    if (items !== undefined)
      arranged.push({ kind: "plugin", plugin: name, items });
  }
  return arranged;
}

/** `admin.order`, then where the site declares it, then when it was made, then slug. */
function byMenuOrder(a: Placed, b: Placed): number {
  return (
    a.order - b.order ||
    a.declared - b.declared ||
    a.createdAt - b.createdAt ||
    (a.item.slug < b.item.slug ? -1 : a.item.slug > b.item.slug ? 1 : 0)
  );
}

/** The plugin a registry row's `source` names (`plugin:<name>`), or null for the site's own. */
function pluginOf(source: unknown): string | null {
  if (typeof source !== "string" || !source.startsWith("plugin:")) return null;
  const name = source.slice("plugin:".length);
  return name === "" ? null : name;
}

/** The group a type names, trimmed, or null for none. */
function groupName(group: unknown): string | null {
  const name = typeof group === "string" ? group.trim() : "";
  return name === "" ? null : name;
}

/** Whether a spelling has a capital letter, so it is shown over an all-lowercase one. */
function hasCapital(name: string): boolean {
  return name !== name.toLowerCase();
}

/** A row's creation time in milliseconds, or 0 when it has none readable. */
function timeOf(value: unknown): number {
  const time =
    value instanceof Date
      ? value.getTime()
      : typeof value === "string" || typeof value === "number"
        ? new Date(value).getTime()
        : Number.NaN;
  return Number.isNaN(time) ? 0 : time;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
