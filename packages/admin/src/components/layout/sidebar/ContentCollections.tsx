"use client";

/**
 * What the Content panel lists: each heading of the Content menu as the
 * server arranges it for the reader (`useContentMenuGroups`), in its order.
 *
 * - Each of the site's content groups folds under its name, its collections
 *   and Singles together in the order the server gives.
 * - The types that name no group sit under "Collections" and then "Singles",
 *   with the plugin menu items placed there.
 * - Each plugin placed in the menu has a group of its own, named as the rail
 *   names the plugin, with its count, folded until the person opens it.
 * - A collection removed from code is kept out of the everyday headings and
 *   listed under Removed, last.
 *
 * A heading with nothing the search matches is not drawn.
 *
 * @module components/layout/sidebar/ContentCollections
 */
import { useEffect, useRef, type JSX } from "react";

import { DynamicCollectionNav } from "@admin/components/features/dashboard/DynamicCollectionNav";
import { DynamicSingleNav } from "@admin/components/features/dashboard/DynamicSingleNav";
import { PluginMenuItems } from "@admin/components/features/dashboard/PluginMenuItems";
import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import { buildRoute, ROUTES } from "@admin/constants/routes";
import { useBranding } from "@admin/context/providers/BrandingProvider";
import { pluginDisplayName } from "@admin/lib/plugins/plugin-display-name";
import type {
  ContentMenuGroup,
  ContentMenuItem,
} from "@admin/services/collectionApi";
import type { PluginMetadata } from "@admin/types/branding";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import { ContentFold } from "./ContentFold";
import { groupFoldKey, type ContentFolds } from "./lib/content-folds";

import { SidebarMenu } from "./index";

/** Content types by kind, and how many plugin menu items, for one search. */
export interface ContentMatches {
  collections: readonly ApiCollection[];
  singles: readonly ApiSingle[];
  plugin: { collections: number; singles: number };
}

/** A fact about each kind of content type. */
interface ByKind<T> {
  collections: T;
  singles: T;
}

export function ContentCollections({
  groups,
  listed: all,
  matched,
  available,
  complete,
  search,
  isActive,
  folds,
}: {
  /** The menu's headings, as the server arranged them. */
  groups: readonly ContentMenuGroup[];
  /** Everything the reader's lists hold, before the search. */
  listed: ContentMatches;
  /** What the search matched. */
  matched: ContentMatches;
  /** Which kinds the reader may read; a kind they may not draws nothing. */
  available: ByKind<boolean>;
  /** Whether every page of each kind's list has arrived, so its counts are final. */
  complete: ByKind<boolean>;
  search: string;
  isActive: (href?: string) => boolean;
  folds: ContentFolds;
}): JSX.Element {
  const branding = useBranding();
  // A collection removed from code is kept out of the everyday headings: it
  // waits to be retired, and listed among the rest it is noise for editors.
  const removed = matched.collections.filter(isRemovedFromCode);
  const held = keysOf(all, available);
  const found = keysOf(matched, available);
  // A plugin group starts folded, where every other heading starts open, so
  // it is remembered the other way round: by whether it has been opened.
  const openedFolds: ContentFolds = {
    isFolded: key => !folds.isFolded(key),
    toggle: folds.toggle,
  };
  // Removed starts folded, so a reader on one of its collections' pages
  // would find no link marking where they are. Arriving there opens it, as
  // a press would: kept open, and folded again by a press as any heading.
  const onRemovedPage = removed.some(collection =>
    isActive(buildRoute(ROUTES.COLLECTION_ENTRIES, { slug: collection.name }))
  );
  const removedFolded = openedFolds.isFolded(REMOVED_FOLD_OPEN);
  const toggleFold = folds.toggle;
  // Only on arriving: a reader who then folds it there keeps it folded.
  const arrived = useRef(false);
  useEffect(() => {
    if (!onRemovedPage) {
      arrived.current = false;
      return;
    }
    if (arrived.current) return;
    arrived.current = true;
    if (removedFolded) toggleFold(REMOVED_FOLD_OPEN);
  }, [onRemovedPage, removedFolded, toggleFold]);

  return (
    <>
      {withPluginItemHeadings(groups, all.plugin).map(group => {
        const view = headingView(group, {
          all,
          matched,
          available,
          complete,
          held,
          found,
        });
        if (view === null) return null;
        const { items, count, final } = view;
        const heading = headingOf(group, branding?.plugins);
        return (
          <ContentFold
            key={heading.foldKey}
            foldKey={heading.foldKey}
            label={heading.label}
            // Drawn once every page has arrived: a count of a list still
            // arriving would change under the reader.
            count={final ? count : null}
            level="heading"
            folds={group.kind === "plugin" ? openedFolds : folds}
          >
            <SidebarMenu>
              {runsOf(items).map(run =>
                run.kind === "collection" ? (
                  <DynamicCollectionNav
                    key={`collection:${run.slugs[0]}`}
                    isActive={isActive}
                    search={search}
                    slugs={run.slugs}
                    removed="kept"
                  />
                ) : (
                  <DynamicSingleNav
                    key={`single:${run.slugs[0]}`}
                    isActive={isActive}
                    search={search}
                    slugs={run.slugs}
                    markKind
                  />
                )
              )}
              {group.kind === "collections" || group.kind === "singles" ? (
                <PluginMenuItems
                  isActive={isActive}
                  section={group.kind}
                  search={search}
                />
              ) : null}
            </SidebarMenu>
          </ContentFold>
        );
      })}
      {removed.length > 0 ? (
        <ContentFold
          foldKey={REMOVED_FOLD_OPEN}
          label="Removed"
          count={removed.length}
          level="heading"
          folds={openedFolds}
        >
          <SidebarMenu>
            <DynamicCollectionNav
              isActive={isActive}
              search={search}
              removed="only"
            />
          </SidebarMenu>
        </ContentFold>
      ) : null}
    </>
  );
}

/** A heading's name and the key its fold is remembered under. */
function headingOf(
  group: ContentMenuGroup,
  plugins: readonly PluginMetadata[] | undefined
): { label: string; foldKey: string } {
  switch (group.kind) {
    case "group":
      return { label: group.name, foldKey: groupFoldKey(group.key) };
    case "collections":
      return { label: "Collections", foldKey: "collections" };
    case "singles":
      return { label: "Singles", foldKey: "singles" };
    case "plugin":
      return {
        // As the rail and panels name the plugin.
        label:
          pluginDisplayName(plugins?.find(p => p.name === group.plugin)) ??
          group.plugin,
        foldKey: `plugin:${group.plugin}:open`,
      };
  }
}

/** A Content menu item's key, as `keysOf` lists them. */
function itemKey(item: ContentMenuItem): string {
  return `${item.kind}:${item.slug}`;
}

/** What a heading draws for this search, or null when it holds nothing for the reader. */
function headingView(
  group: ContentMenuGroup,
  lists: {
    all: ContentMatches;
    matched: ContentMatches;
    available: ByKind<boolean>;
    complete: ByKind<boolean>;
    held: ReadonlySet<string>;
    found: ReadonlySet<string>;
  }
): { items: ContentMenuItem[]; count: number; final: boolean } | null {
  const { all, matched, available, complete, held, found } = lists;
  // A heading shows while the reader has anything under it, a search matching
  // none of it included: its count then says 0, as the panel's headings
  // always have.
  const heldCount =
    group.items.filter(item => held.has(itemKey(item))).length +
    pluginItemCount(group, all, available);
  if (heldCount === 0) return null;
  const items = group.items.filter(item => found.has(itemKey(item)));
  return {
    items,
    count: items.length + pluginItemCount(group, matched, available),
    final: headingComplete(group, available, complete),
  };
}

/**
 * The plugin menu items placed in Collections or Singles, listed under that
 * heading as they always were; none under any other heading.
 */
function pluginItemCount(
  group: ContentMenuGroup,
  of: ContentMatches,
  available: ByKind<boolean>
): number {
  if (group.kind === "collections") {
    return available.collections ? of.plugin.collections : 0;
  }
  if (group.kind === "singles") {
    return available.singles ? of.plugin.singles : 0;
  }
  return 0;
}

/**
 * Whether a heading's count is final: every kind it lists has arrived whole.
 * Only the kinds the reader may read count, since a kind they may not is
 * never read and so never arrives.
 */
function headingComplete(
  group: ContentMenuGroup,
  available: ByKind<boolean>,
  complete: ByKind<boolean>
): boolean {
  const arrived = (kind: ContentMenuItem["kind"]) =>
    kind === "collection"
      ? !available.collections || complete.collections
      : !available.singles || complete.singles;
  if (group.kind === "collections" && !arrived("collection")) return false;
  if (group.kind === "singles" && !arrived("single")) return false;
  return group.items.every(item => arrived(item.kind));
}

/**
 * The everyday rows of the kinds the reader may read, by kind and slug: a
 * collection removed from code is listed under Removed instead.
 */
function keysOf(of: ContentMatches, available: ByKind<boolean>): Set<string> {
  return new Set([
    ...(available.collections ? of.collections : [])
      .filter(collection => !isRemovedFromCode(collection))
      .map(collection => `collection:${collection.name}`),
    ...(available.singles ? of.singles : []).map(
      single => `single:${single.slug}`
    ),
  ]);
}

/**
 * The headings, with Collections or Singles added where the server answers
 * no type under it but plugin menu items are placed there: in place, before
 * Singles and the plugin groups, so those items keep the heading they had.
 */
function withPluginItemHeadings(
  groups: readonly ContentMenuGroup[],
  plugin: ContentMatches["plugin"]
): ContentMenuGroup[] {
  const arranged = [...groups];
  const has = (kind: ContentMenuGroup["kind"]) =>
    arranged.some(group => group.kind === kind);
  const firstOf = (...kinds: ContentMenuGroup["kind"][]) => {
    const at = arranged.findIndex(group => kinds.includes(group.kind));
    return at === -1 ? arranged.length : at;
  };
  if (plugin.collections > 0 && !has("collections")) {
    arranged.splice(firstOf("singles", "plugin"), 0, {
      kind: "collections",
      items: [],
    });
  }
  if (plugin.singles > 0 && !has("singles")) {
    arranged.splice(firstOf("plugin"), 0, { kind: "singles", items: [] });
  }
  return arranged;
}

/** A heading's items as runs of one kind, so each run draws through its kind's list. */
function runsOf(
  items: readonly ContentMenuItem[]
): Array<{ kind: ContentMenuItem["kind"]; slugs: string[] }> {
  const runs: Array<{ kind: ContentMenuItem["kind"]; slugs: string[] }> = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last?.kind === item.kind) last.slugs.push(item.slug);
    else runs.push({ kind: item.kind, slugs: [item.slug] });
  }
  return runs;
}

/** The key the Removed fold is remembered under, while it is open. */
const REMOVED_FOLD_OPEN = "removed:open";
