"use client";

/**
 * The Builders panel: the Schema Builder's own list of what can be built. Under
 * Collections, Singles, Field groups and User fields it lists every entity,
 * with a find box that narrows every group, how many places use each field
 * group, the one open in the editor marked, and each plugin's entities folded
 * under the plugin, opening read-only. A super admin's panel ends with the
 * schema changes, once that page exists.
 *
 * @module components/layout/sidebar/BuildersPanel
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState, type JSX } from "react";

import { PluginMenuItems } from "@admin/components/features/dashboard/PluginMenuItems";
import { ChevronRight, Lock, Plus } from "@admin/components/icons";
import { SectionErrorFallback } from "@admin/components/shared/error-fallbacks/SectionErrorFallback";
import { Link } from "@admin/components/ui/link";
import { ROUTES } from "@admin/constants/routes";
import {
  useBranding,
  useBrandingStatus,
} from "@admin/context/providers/BrandingProvider";
import { useEveryNavCollection } from "@admin/hooks/queries/useCollections";
import { fieldGroupKeys } from "@admin/hooks/queries/useFieldGroups";
import { useEverySingle } from "@admin/hooks/queries/useSingles";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { useOutlineFieldGroups } from "@admin/hooks/useOutlineFieldGroups";
import type { LoadedFieldGroup } from "@admin/lib/builder/outline/outline-model";
import { READ_SETTINGS } from "@admin/lib/permissions/system-policy";
import { cn } from "@admin/lib/utils";
import { routeConfig } from "@admin/pages/registry";
import type { ApiSingle } from "@admin/types/entities";

import {
  buildersPanelGroups,
  usedInText,
  type BuildersPanelEntry,
  type BuildersPanelGroup,
  type BuildersPanelPluginGroup,
} from "./lib/builders-panel";
import { SidebarSearch } from "./SidebarSearch";

export interface BuildersPanelProps {
  /** Whether a path is the page shown; `exact` asks for that page alone. */
  isActive: (href?: string, exact?: boolean) => boolean;
  hasPermission: (permission: string) => boolean;
  /** Whether this deployment offers the Builder at all. */
  showBuilder: boolean;
}

/** The headings' style, as the board draws them. */
const HEADING =
  "px-2.5 pb-1.5 text-[11px] font-semibold uppercase tracking-[.06em] text-muted-foreground";

/** One entity: the editor it opens, marked while it is the one open. */
function EntryLink({
  entry,
  active,
  readOnly,
}: {
  entry: BuildersPanelEntry;
  active: boolean;
  readOnly?: boolean;
}): JSX.Element {
  const used = usedInText(entry.usedIn);
  return (
    <Link
      href={entry.href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex h-8 w-full items-center gap-2 rounded-md px-2.5 text-[13px] text-sidebar-foreground",
        "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        // The open entity is a box with a border as well as bolder text, so
        // it is told by more than a colour.
        active
          ? "border border-border bg-background font-semibold text-foreground"
          : "border border-transparent"
      )}
    >
      <span className="min-w-0 truncate">{entry.label}</span>
      {readOnly && (
        <>
          <Lock
            aria-hidden="true"
            className="h-3 w-3 shrink-0 text-muted-foreground"
          />
          <span className="sr-only">(read-only)</span>
        </>
      )}
      {used && (
        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">
          {used}
        </span>
      )}
    </Link>
  );
}

/**
 * A plugin's entities of one kind, under the plugin's name: folded until it
 * is opened, or while the find box shows what it found there.
 */
function PluginEntries({
  group,
  finding,
  isOpen,
}: {
  group: BuildersPanelPluginGroup;
  finding: boolean;
  isOpen: (href: string) => boolean;
}): JSX.Element {
  // Folded, unless it holds the entity open in the editor, whose mark would
  // otherwise be hidden.
  const [open, setOpen] = useState(() =>
    group.entries.some(entry => isOpen(entry.href))
  );
  const listId = useId();
  const shown = open || finding;
  return (
    <div>
      <button
        type="button"
        aria-expanded={shown}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
        className="flex h-8 w-full items-center gap-1.5 rounded-md px-2.5 text-[13px] text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("h-3.5 w-3.5 shrink-0", shown && "rotate-90")}
        />
        <span className="truncate">{group.name}</span>
      </button>
      {shown && (
        <div id={listId} className="pl-4">
          {group.entries.map(entry => (
            <EntryLink
              key={entry.slug}
              entry={entry}
              active={isOpen(entry.href)}
              readOnly
            />
          ))}
        </div>
      )}
    </div>
  );
}

/** One heading and its entities, the site's own then the plugins'. */
function EntityGroup({
  group,
  finding,
  isOpen,
}: {
  group: BuildersPanelGroup;
  finding: boolean;
  isOpen: (href: string) => boolean;
}): JSX.Element | null {
  // While finding, a group with nothing found says nothing at all.
  if (finding && group.entries.length === 0 && group.plugins.length === 0) {
    return null;
  }
  const headingId = `builders-panel-${group.kind}`;
  return (
    <section aria-labelledby={headingId}>
      <div className="flex items-center justify-between">
        {/* The heading leads to the kind's list page, with its search,
            filters and actions, and looks as the heading does. */}
        <h2 id={headingId} className={HEADING}>
          <Link
            href={group.listHref}
            className="rounded-sm hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {group.heading}
          </Link>
        </h2>
        {/* New collections only: the board draws the "+" there alone. */}
        {group.kind === "collections" && (
          <Link
            href={ROUTES.BUILDER_COLLECTIONS_NEW}
            aria-label="New collection"
            className="mb-1.5 flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Plus aria-hidden="true" className="h-3.5 w-3.5" />
          </Link>
        )}
      </div>
      {group.entries.map(entry => (
        <EntryLink key={entry.slug} entry={entry} active={isOpen(entry.href)} />
      ))}
      {group.plugins.map(plugin => (
        <PluginEntries
          key={plugin.key}
          group={plugin}
          finding={finding}
          isOpen={isOpen}
        />
      ))}
    </section>
  );
}

/**
 * The grant the user fields pages ask besides their route's own: their guard
 * (`UserFieldsGuard`) opens them only to a reader who may also read users.
 */
const USER_FIELDS_ALSO_REQUIRE = "read-users";

/** One list as the panel reads it: what arrived, and how the read stands. */
interface ListRead<Item> {
  items: readonly Item[] | undefined;
  pending: boolean;
  failed: boolean;
  retry: () => void;
  /** False for a list the reader may not read, which is not asked for. */
  read: boolean;
}

/** A list the reader may not read: asked for nothing, and drawn nowhere. */
const NOT_READ: ListRead<never> = {
  items: [],
  pending: false,
  failed: false,
  retry: () => undefined,
  read: false,
};

function ReadSingles({
  children,
}: {
  children: (read: ListRead<ApiSingle>) => JSX.Element;
}): JSX.Element {
  const query = useEverySingle();
  return children({
    items: query.data,
    pending: query.isPending,
    failed: query.isError,
    retry: () => void query.refetch(),
    read: true,
  });
}

function ReadFieldGroups({
  children,
}: {
  children: (read: ListRead<LoadedFieldGroup>) => JSX.Element;
}): JSX.Element {
  const { fieldGroups, load } = useOutlineFieldGroups();
  const queryClient = useQueryClient();
  const items = useMemo(() => [...fieldGroups.values()], [fieldGroups]);
  return children({
    items,
    pending: load === "loading",
    failed: load === "failed",
    retry: () =>
      void queryClient.invalidateQueries({ queryKey: fieldGroupKeys.lists() }),
    read: true,
  });
}

/**
 * The Singles and field group lists ask the settings read grant, so a reader
 * without it is not asked for them, and their groups are not drawn: refused,
 * they would only show a failure no retry could mend.
 */
export function BuildersPanel(props: BuildersPanelProps): JSX.Element {
  if (!props.hasPermission(READ_SETTINGS)) {
    return (
      <BuildersPanelView {...props} singles={NOT_READ} fieldGroups={NOT_READ} />
    );
  }
  return (
    <ReadSingles>
      {singles => (
        <ReadFieldGroups>
          {fieldGroups => (
            <BuildersPanelView
              {...props}
              singles={singles}
              fieldGroups={fieldGroups}
            />
          )}
        </ReadFieldGroups>
      )}
    </ReadSingles>
  );
}

function BuildersPanelView({
  isActive,
  hasPermission,
  showBuilder,
  singles: singlesRead,
  fieldGroups: fieldGroupsRead,
}: BuildersPanelProps & {
  singles: ListRead<ApiSingle>;
  fieldGroups: ListRead<LoadedFieldGroup>;
}): JSX.Element {
  const [search, setSearch] = useState("");
  const plugins = useBranding()?.plugins;
  const brandingStatus = useBrandingStatus();
  const { isSuperAdmin } = useCurrentUserPermissions();
  const collectionsRead = useEveryNavCollection();
  const collections = collectionsRead.data;
  const singles = singlesRead.items;
  const fieldGroups = fieldGroupsRead.items;

  const groups = useMemo(
    () =>
      buildersPanelGroups({
        // A collection's slug is its name in the list's answer.
        collections: (collections ?? []).map(collection => ({
          slug: collection.name,
          label: collection.label,
        })),
        singles: singles ?? [],
        fieldGroups: fieldGroups ?? [],
        plugins: plugins ?? [],
        search,
      }).filter(
        // A kind the reader may not read is not listed at all.
        group =>
          (group.kind !== "singles" || singlesRead.read) &&
          (group.kind !== "fieldGroups" || fieldGroupsRead.read)
      ),
    [
      collections,
      singles,
      fieldGroups,
      plugins,
      search,
      singlesRead.read,
      fieldGroupsRead.read,
    ]
  );

  const needle = search.trim().toLowerCase();
  const finding = needle !== "";
  // The page open in the editor: that entity's own address, not its list's.
  const isOpen = (href: string) => isActive(href, true);
  // User fields are offered as their route admits a reader: where the Builder
  // is, if the route asks for it, and to whoever holds its grant. Named by
  // the find box like any entity.
  const userFieldsRoute = routeConfig[ROUTES.USERS_FIELDS];
  const grants = userFieldsRoute?.requiredPermission ?? [];
  const userFieldsShown =
    userFieldsRoute !== undefined &&
    (userFieldsRoute.requiresBuilder !== true || showBuilder) &&
    (Array.isArray(grants) ? grants : [grants]).every(hasPermission) &&
    hasPermission(USER_FIELDS_ALSO_REQUIRE) &&
    (!finding || "user fields".includes(needle));
  // Drawn only once a page answers at the address, so no release links to
  // nothing; named by the find box too.
  const schemaChangesShown =
    isSuperAdmin &&
    routeConfig[ROUTES.BUILDER_SCHEMA_CHANGES] !== undefined &&
    (!finding || "schema changes".includes(needle));

  // Which entity a plugin provides is known from the plugins' metadata, so
  // nothing is listed until it has arrived: before then a plugin's entities
  // would be drawn as the site's own.
  // When that answer cannot be had, the panel says so rather than waiting.
  const pluginsUnavailable =
    plugins === undefined && brandingStatus.isUnavailable;
  const loading =
    (plugins === undefined && !pluginsUnavailable) ||
    collectionsRead.isPending ||
    singlesRead.pending ||
    fieldGroupsRead.pending;
  const failed =
    pluginsUnavailable ||
    collectionsRead.isError ||
    singlesRead.failed ||
    fieldGroupsRead.failed;
  const retry = () => {
    if (pluginsUnavailable) brandingStatus.retry();
    if (collectionsRead.isError) void collectionsRead.refetch();
    if (singlesRead.failed) singlesRead.retry();
    if (fieldGroupsRead.failed) fieldGroupsRead.retry();
  };
  const nothingFound =
    finding &&
    !loading &&
    !userFieldsShown &&
    !schemaChangesShown &&
    groups.every(
      group => group.entries.length === 0 && group.plugins.length === 0
    );

  return (
    <nav aria-label="Builders" className="flex flex-col gap-3.5 px-2 py-3.5">
      <SidebarSearch
        placeholder="Find…"
        label="Find a collection, Single or field group"
        value={search}
        onChange={setSearch}
      />
      {failed && (
        <SectionErrorFallback
          title="Couldn't load what can be built"
          description="The list of collections, Singles and field groups didn't load."
          reset={retry}
        />
      )}
      {loading && !failed && (
        <p role="status" className="px-2.5 text-xs text-muted-foreground">
          Loading…
        </p>
      )}
      {!loading &&
        groups.map(group => (
          <EntityGroup
            key={group.kind}
            group={group}
            finding={finding}
            isOpen={isOpen}
          />
        ))}
      {nothingFound && (
        <p role="status" className="px-2.5 text-xs text-muted-foreground">
          Nothing matches “{search.trim()}”.
        </p>
      )}
      {userFieldsShown && (
        <section aria-labelledby="builders-panel-user-fields">
          <h2 id="builders-panel-user-fields" className={HEADING}>
            User fields
          </h2>
          <EntryLink
            entry={{
              slug: "user-fields",
              label: "User fields",
              href: ROUTES.USERS_FIELDS,
            }}
            active={isActive(ROUTES.USERS_FIELDS)}
          />
        </section>
      )}
      {/* The plugin menu items placed in the builders. */}
      <PluginMenuItems
        isActive={isActive}
        section="builders"
        search={search}
        asMenu
      />
      {schemaChangesShown && (
        <div className="mt-auto border-t border-border pt-2">
          <EntryLink
            entry={{
              slug: "schema-changes",
              label: "Schema changes",
              href: ROUTES.BUILDER_SCHEMA_CHANGES,
            }}
            active={isActive(ROUTES.BUILDER_SCHEMA_CHANGES)}
          />
        </div>
      )}
    </nav>
  );
}
