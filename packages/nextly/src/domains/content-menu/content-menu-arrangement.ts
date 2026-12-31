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
 *   else (its own rail item, or the Plugins section) lists there the
 *   collections it marks `admin.isPlugin`, so those are left out here. Its
 *   other collections and its Singles, which no such place lists, are
 *   arranged as the site's own, so a plugin's content collection (a page
 *   builder's Pages) is listed under Content like any other. A row naming a
 *   plugin the configuration no longer declares is arranged as the site's
 *   own too, so nothing the reader may read is lost.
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
  const context: PlaceContext = {
    rank: declarationRank(declarations),
    inContent: new Map(
      declarations.plugins.map(plugin => [plugin.name, plugin.inContentMenu])
    ),
  };
  const placed = [
    ...rows.collections.map(row => placeRow("collection", row, context)),
    ...rows.singles.map(row => placeRow("single", row, context)),
  ].filter((entry): entry is Placed => entry !== null);
  placed.sort(byMenuOrder);
  return assemble(partition(placed), declarations.plugins);
}

/** What placing a row reads: where the site declares it, and each plugin's placement. */
interface PlaceContext {
  rank: (kind: ContentMenuItem["kind"], slug: string) => number;
  inContent: ReadonlyMap<string, boolean>;
}

/**
 * Where the site declares a type: code's collections, then code's Singles,
 * then everything not declared in code (Builder-made), together after them.
 */
function declarationRank(
  declarations: ContentMenuDeclarations
): PlaceContext["rank"] {
  const ranks = new Map<string, number>();
  declarations.collections.forEach((slug, i) =>
    ranks.set(`collection:${slug}`, i)
  );
  declarations.singles.forEach((slug, i) =>
    ranks.set(`single:${slug}`, declarations.collections.length + i)
  );
  const notDeclared =
    declarations.collections.length + declarations.singles.length;
  return (kind, slug) => ranks.get(`${kind}:${slug}`) ?? notDeclared;
}

/**
 * How a plugin's row is listed: in the plugin's own group (`own`), left out
 * (`omit`: a collection of a plugin placed elsewhere that the plugin's place
 * lists, the ones marked `admin.isPlugin`, as the admin's plugin panels list
 * only those), or as the site's own (`site`: no plugin, a plugin no longer
 * declared, or a type of a plugin placed elsewhere that no other place lists).
 */
function pluginRole(
  plugin: string | null,
  kind: ContentMenuItem["kind"],
  listedByPlugin: boolean,
  inContent: ReadonlyMap<string, boolean>
): "own" | "omit" | "site" {
  const placement = plugin === null ? undefined : inContent.get(plugin);
  if (placement === true) return "own";
  if (placement === false && kind === "collection" && listedByPlugin) {
    return "omit";
  }
  return "site";
}

/** A registry row as the menu places it, or null when the menu leaves it out. */
function placeRow(
  kind: ContentMenuItem["kind"],
  row: Record<string, unknown>,
  context: PlaceContext
): Placed | null {
  const slug = typeof row.slug === "string" ? row.slug : null;
  const admin = isRecord(row.admin) ? row.admin : {};
  if (slug === null || admin.hidden === true) return null;
  const plugin = pluginOf(row.source);
  const role = pluginRole(
    plugin,
    kind,
    admin.isPlugin === true,
    context.inContent
  );
  if (role === "omit") return null;
  return {
    item: { kind, slug },
    order: typeof admin.order === "number" ? admin.order : DEFAULT_ORDER,
    declared: context.rank(kind, slug),
    createdAt: timeOf(row.createdAt),
    group: role === "own" ? null : groupName(admin.group),
    plugin: role === "own" ? plugin : null,
  };
}

/** The placed rows, in menu order, sorted into the headings they belong under. */
interface Partitioned {
  groups: Map<string, { name: string; items: ContentMenuItem[] }>;
  collections: ContentMenuItem[];
  singles: ContentMenuItem[];
  plugins: Map<string, ContentMenuItem[]>;
}

function partition(placed: readonly Placed[]): Partitioned {
  const parts: Partitioned = {
    groups: new Map(),
    collections: [],
    singles: [],
    plugins: new Map(),
  };
  for (const entry of placed) {
    if (entry.plugin !== null) {
      parts.plugins.set(entry.plugin, [
        ...(parts.plugins.get(entry.plugin) ?? []),
        entry.item,
      ]);
    } else if (entry.group !== null) {
      addToGroup(parts.groups, entry.group, entry.item);
    } else if (entry.item.kind === "collection") {
      parts.collections.push(entry.item);
    } else {
      parts.singles.push(entry.item);
    }
  }
  return parts;
}

/**
 * Adds an item to the group it names. A group is created where its first
 * item falls in the menu's order, and shown by the first spelling of its name
 * with a capital letter, else the first.
 */
function addToGroup(
  groups: Partitioned["groups"],
  name: string,
  item: ContentMenuItem
): void {
  const key = name.toLowerCase();
  const group = groups.get(key);
  if (group === undefined) {
    groups.set(key, { name, items: [item] });
    return;
  }
  if (!hasCapital(group.name) && hasCapital(name)) group.name = name;
  group.items.push(item);
}

/**
 * The headings in the menu's order: the site's groups, then Collections and
 * Singles where they hold anything, then the plugin groups, in the order the
 * configuration declares the plugins.
 */
function assemble(
  parts: Partitioned,
  plugins: ContentMenuDeclarations["plugins"]
): ContentMenuGroup[] {
  const arranged: ContentMenuGroup[] = [...parts.groups].map(
    ([key, group]) => ({
      kind: "group",
      key,
      name: group.name,
      items: group.items,
    })
  );
  if (parts.collections.length > 0) {
    arranged.push({ kind: "collections", items: parts.collections });
  }
  if (parts.singles.length > 0) {
    arranged.push({ kind: "singles", items: parts.singles });
  }
  for (const { name } of plugins) {
    const items = parts.plugins.get(name);
    if (items !== undefined) {
      arranged.push({ kind: "plugin", plugin: name, items });
    }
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
