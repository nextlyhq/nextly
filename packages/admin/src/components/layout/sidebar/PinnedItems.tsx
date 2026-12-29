/**
 * The Content panel's "Pinned": the collections and Singles the person pinned,
 * in the order they pinned them, each drawn as the row its group draws it, and
 * not again in its group. Hidden when there are none.
 *
 * The pins are the person's own on the server, one store with the dashboard's
 * (`useDashboardPins`): a Single pinned on the dashboard shows here too. The
 * server leaves out what the person may no longer read, and a pin of something
 * the panel does not list for them is not drawn either.
 */
import { type JSX, useId, useMemo } from "react";

import { DynamicCollectionNav } from "@admin/components/features/dashboard/DynamicCollectionNav";
import { DynamicSingleNav } from "@admin/components/features/dashboard/DynamicSingleNav";
import { isRemovedFromCode } from "@admin/components/features/entries/removed-from-code-notice";
import { useDashboardPins } from "@admin/hooks/queries/useDashboardPins";
import type { ApiCollection, ApiSingle } from "@admin/types/entities";

import { SidebarMenu } from "./index";

/** A pinned item the panel lists, as its rows are drawn: its kind and slug. */
export interface PinnedItem {
  kind: "collection" | "single";
  slug: string;
}

/** The key an item is listed under in the panel (`everydayContentKeys`). */
export function pinnedKey(item: PinnedItem): string {
  return `${item.kind}:${item.slug}`;
}

/**
 * The person's panel pins the panel lists for them, oldest pin first: whole
 * collections and Singles, each once. A collection removed from code is left
 * out: the panel lists it under Removed, and View all pins still lists its pin.
 */
export function usePinnedItems(listed: {
  collections: readonly ApiCollection[];
  singles: readonly ApiSingle[];
}): PinnedItem[] {
  const pins = useDashboardPins();
  const shown = pins.data?.shown;
  const { collections, singles } = listed;
  return useMemo(() => {
    // Pinned and where Content lands both read this list, so a removed
    // collection is passed over by both, and never draws an empty Pinned.
    const collectionSlugs = new Set(
      collections.filter(c => !isRemovedFromCode(c)).map(c => c.name)
    );
    const singleSlugs = new Set(singles.map(s => s.slug));
    // The server answers newest first; Pinned lists them in pin order.
    return [...(shown ?? [])].reverse().flatMap((pin): PinnedItem[] => {
      if (
        pin.targetType === "collection-list" &&
        collectionSlugs.has(pin.targetSlug)
      ) {
        return [{ kind: "collection", slug: pin.targetSlug }];
      }
      if (pin.targetType === "single" && singleSlugs.has(pin.targetSlug)) {
        return [{ kind: "single", slug: pin.targetSlug }];
      }
      return [];
    });
  }, [shown, collections, singles]);
}

/** Consecutive pinned items of one kind, drawn together as their group draws them. */
function runsOf(items: readonly PinnedItem[]): PinnedItem[][] {
  const runs: PinnedItem[][] = [];
  for (const item of items) {
    const last = runs.at(-1);
    if (last?.[0]?.kind === item.kind) last.push(item);
    else runs.push([item]);
  }
  return runs;
}

export function PinnedItems({
  items,
  isActive,
}: {
  /** The pinned items, oldest pin first (`usePinnedItems`). */
  items: readonly PinnedItem[];
  isActive: (href?: string) => boolean;
}): JSX.Element | null {
  const labelId = useId();
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={labelId} className="space-y-1">
      {/* The panel's group heading, as Recent draws its own: Pinned does not
          fold, so it is a label rather than a button. */}
      <div
        id={labelId}
        className="flex h-10 items-center px-3 text-xs font-bold uppercase tracking-wider text-sidebar-foreground lg:h-8"
      >
        Pinned
      </div>
      <SidebarMenu>
        {runsOf(items).map(run => {
          const slugs = run.map(item => item.slug);
          return run[0]?.kind === "collection" ? (
            <DynamicCollectionNav
              key={`collection:${slugs[0]}`}
              isActive={isActive}
              slugs={slugs}
              removed="kept"
            />
          ) : (
            <DynamicSingleNav
              key={`single:${slugs[0]}`}
              isActive={isActive}
              slugs={slugs}
              markKind
            />
          );
        })}
      </SidebarMenu>
    </section>
  );
}
