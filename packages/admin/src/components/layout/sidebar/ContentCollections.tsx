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
import type { JSX } from "react";

import { DynamicCollectionNav } from "@admin/components/features/dashboard/DynamicCollectionNav";
import { DynamicSingleNav } from "@admin/components/features/dashboard/DynamicSingleNav";
import { PluginMenuItems } from "@admin/components/features/dashboard/PluginMenuItems";
import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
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
  const key = (item: ContentMenuItem) => `${item.kind}:${item.slug}`;
  // A plugin group starts folded, where every other heading starts open, so
  // it is remembered the other way round: by whether it has been opened.
  const openedFolds: ContentFolds = {
    isFolded: key => !folds.isFolded(key),
    toggle: folds.toggle,
  };

  return (
    <>
      {withPluginItemHeadings(groups, all.plugin).map(group => {
        // The plugin menu items placed in Collections or Singles are listed
        // under that heading, as they always were.
        const pluginItems = (of: ContentMatches) =>
          group.kind === "collections" && available.collections
            ? of.plugin.collections
            : group.kind === "singles" && available.singles
              ? of.plugin.singles
              : 0;
        // A heading shows while the reader has anything under it, a search
        // matching none of it included: its count then says 0, as the
        // panel's headings always have.
        if (
          group.items.filter(i => held.has(key(i))).length +
            pluginItems(all) ===
          0
        ) {
          return null;
        }
        const items = group.items.filter(i => found.has(key(i)));
        const count = items.length + pluginItems(matched);
        // Final once every kind it lists has arrived whole.
        const final =
          (group.kind !== "collections" || complete.collections) &&
          (group.kind !== "singles" || complete.singles) &&
          // Only the kinds the reader may read: a kind they may not is never
          // read, so it never arrives.
          group.items.every(i =>
            i.kind === "collection"
              ? !available.collections || complete.collections
              : !available.singles || complete.singles
          );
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
