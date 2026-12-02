/**
 * What the Builders panel lists: every collection, Single and field group, the
 * site's own first and each plugin's under the plugin, narrowed by the panel's
 * find box. The panel draws these; the rules live here so they are tested
 * without a page.
 *
 * @module components/layout/sidebar/lib/builders-panel
 */
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { matchesSearch } from "@admin/pages/dashboard/collection/components/entity-list/entity-list-columns";
import {
  groupByPlugin,
  type PluginEntityKind,
} from "@admin/pages/dashboard/collection/components/entity-list/PluginEntitySections";
import type { PluginMetadata } from "@admin/types/branding";

/** One entity the panel lists, and the editor it opens. */
export interface BuildersPanelEntry {
  slug: string;
  label: string;
  href: string;
  /**
   * How many places use a field group, from the list's own count; null when
   * that is not known, and absent for anything that is not a field group.
   */
  usedIn?: number | null;
}

/** A plugin's entities of one kind, listed under the plugin. */
export interface BuildersPanelPluginGroup {
  key: string;
  name: string;
  entries: BuildersPanelEntry[];
}

/** One heading of the panel: the site's entities of a kind, then the plugins'. */
export interface BuildersPanelGroup {
  kind: PluginEntityKind;
  heading: string;
  /** The kind's list page, which the heading leads to. */
  listHref: string;
  entries: BuildersPanelEntry[];
  plugins: BuildersPanelPluginGroup[];
}

/** An entity as the lists answer it, with the fields the panel reads. */
interface ListedEntity {
  slug: string;
  label?: string;
  placedBy?: number | null;
}

export interface BuildersPanelInput {
  collections: readonly ListedEntity[];
  singles: readonly ListedEntity[];
  fieldGroups: readonly ListedEntity[];
  plugins: readonly PluginMetadata[];
  /** The find box's text: every group, plugins' included, narrows to it. */
  search: string;
}

const KINDS: readonly {
  kind: PluginEntityKind;
  heading: string;
  listRoute: string;
  editRoute: string;
  key: "collections" | "singles" | "fieldGroups";
}[] = [
  {
    kind: "collections",
    heading: "Collections",
    listRoute: ROUTES.BUILDER_COLLECTIONS,
    editRoute: ROUTES.BUILDER_COLLECTIONS_EDIT,
    key: "collections",
  },
  {
    kind: "singles",
    heading: "Singles",
    listRoute: ROUTES.BUILDER_SINGLES,
    editRoute: ROUTES.BUILDER_SINGLES_EDIT,
    key: "singles",
  },
  {
    kind: "fieldGroups",
    heading: "Field groups",
    listRoute: ROUTES.BUILDER_FIELD_GROUPS,
    editRoute: ROUTES.BUILDER_FIELD_GROUPS_EDIT,
    key: "fieldGroups",
  },
];

/** Whether any installed plugin provides the entity of this kind. */
function pluginProvides(
  plugins: readonly PluginMetadata[],
  kind: PluginEntityKind,
  slug: string
): boolean {
  return plugins.some(plugin => (plugin[kind] ?? []).includes(slug));
}

function entryOf(
  entity: ListedEntity,
  editRoute: string,
  kind: PluginEntityKind
): BuildersPanelEntry {
  return {
    slug: entity.slug,
    label: entity.label || entity.slug,
    href: buildRoute(editRoute, { slug: entity.slug }),
    ...(kind === "fieldGroups" ? { usedIn: entity.placedBy ?? null } : {}),
  };
}

/**
 * The panel's three entity headings in the board's order, each with the
 * site's own entities and, under each plugin, the plugin's. An entity a
 * plugin provides is listed under that plugin only, as the Builder's list
 * pages place it.
 */
export function buildersPanelGroups(
  input: BuildersPanelInput
): BuildersPanelGroup[] {
  return KINDS.map(({ kind, heading, listRoute, editRoute, key }) => {
    const found = input[key].filter(entity =>
      matchesSearch(entity, input.search)
    );
    const own = found.filter(
      entity => !pluginProvides(input.plugins, kind, entity.slug)
    );
    const provided = found.filter(entity =>
      pluginProvides(input.plugins, kind, entity.slug)
    );
    return {
      kind,
      heading,
      listHref: listRoute,
      entries: own.map(entity => entryOf(entity, editRoute, kind)),
      plugins: groupByPlugin(
        provided,
        entity => entity.slug,
        kind,
        input.plugins
      ).map(group => ({
        key: group.key,
        name: group.name,
        entries: group.rows.map(entity => entryOf(entity, editRoute, kind)),
      })),
    };
  });
}

/** A field group's use, in the board's words: "used in 3". */
export function usedInText(usedIn: number | null | undefined): string | null {
  if (usedIn === null || usedIn === undefined || usedIn === 0) return null;
  return `used in ${usedIn}`;
}
