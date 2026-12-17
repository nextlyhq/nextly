"use client";

/**
 * The tabs above the Components list: All, Headers, Footers and Other, each
 * with its count. A tab is a link to the same list filtered by "Use as", so
 * it opens in a new tab like any link, Back returns to the tab before, and
 * the list below reads the filter from the address it already reads.
 *
 * Drawn as the admin's page tabs (a labelled row of links, the open one
 * marked current) rather than an ARIA tablist: each tab changes the address,
 * and the list under them is the admin's own, not a panel these tabs hold.
 *
 * Each count is the server's count of the tab's own filter, read as the
 * reader with drafts included, as the list itself reads, so a tab's number is
 * how many rows clicking it shows. While the counts are on their way, or if
 * they can't be read, the tabs are drawn without numbers rather than wrong
 * ones.
 *
 * @module admin/components-list/ComponentUseAsTabs
 */
import { navigateTo, PageTab, PageTabs } from "@nextlyhq/plugin-sdk/admin";
import { useQuery } from "@tanstack/react-query";
import { useSyncExternalStore, type JSX } from "react";

import { navigateWithin } from "../plain-click";

import {
  COMPONENT_TABS,
  componentTabHref,
  componentTabLabel,
  componentTabOf,
  componentTabWhere,
  WHERE_PARAM,
  type ComponentTab,
} from "./use-as-tabs";

/** What the row is, for assistive technology. */
const TABS_LABEL = "Components by use";

/**
 * The count pill, as the admin's own tabbed lists draw theirs: at least two
 * digits wide, so a count landing does not widen its tab and move the rest.
 */
const COUNT_PILL =
  "ml-2 inline-flex min-w-[calc(2ch+0.75rem)] justify-center rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums leading-5 text-muted-foreground";

/** The moves the admin announces as its address changes. */
const ADDRESS_MOVES = ["locationchange", "popstate"] as const;

function subscribeToAddress(onChange: () => void): () => void {
  for (const move of ADDRESS_MOVES) window.addEventListener(move, onChange);
  return () => {
    for (const move of ADDRESS_MOVES) {
      window.removeEventListener(move, onChange);
    }
  };
}

/** The list's address now, path and query, kept in step with its moves. */
function useAddress(): string {
  return useSyncExternalStore(
    subscribeToAddress,
    () => `${window.location.pathname}${window.location.search}`,
    () => ""
  );
}

/** The total the entries count route answers for one filter. */
async function countOf(
  collectionSlug: string,
  tab: ComponentTab
): Promise<number> {
  // Drafts are counted, as the admin's list lists them.
  const params = new URLSearchParams({ status: "all" });
  const where = componentTabWhere(tab);
  if (where !== undefined) params.set(WHERE_PARAM, JSON.stringify(where));
  const response = await fetch(
    `/admin/api/collections/${encodeURIComponent(collectionSlug)}/entries/count?${params.toString()}`,
    { credentials: "include" }
  );
  if (!response.ok) throw new Error(`count ${response.status}`);
  const body: unknown = await response.json();
  const total =
    typeof body === "object" && body !== null && "total" in body
      ? body.total
      : undefined;
  if (typeof total !== "number") throw new Error("count missing");
  return total;
}

/**
 * Every tab's count, or `undefined` while unknown. Kept under the admin's own
 * key for this collection's counts (`["entries", "count", slug, …]`), so a
 * delete from the list, which asks the counts again, asks these too.
 */
function useTabCounts(
  collectionSlug: string
): Readonly<Record<ComponentTab, number>> | undefined {
  const { data } = useQuery({
    queryKey: ["entries", "count", collectionSlug, "use-as-tabs"],
    queryFn: async () => {
      const totals = await Promise.all(
        COMPONENT_TABS.map(tab => countOf(collectionSlug, tab))
      );
      return Object.fromEntries(
        COMPONENT_TABS.map((tab, index) => [tab, totals[index]])
      ) as Record<ComponentTab, number>;
    },
    // Read afresh each time the list is opened: "Use as" is changed on a
    // component's own screen, which knows nothing of these counts.
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  return data;
}

/**
 * A tab's accessible name: its label, and its count once known, after a
 * comma ("Headers, 2"), so the name holds every word the tab shows.
 */
function tabName(tab: ComponentTab, count: number | undefined): string {
  const label = componentTabLabel(tab);
  return count === undefined ? label : `${label}, ${count}`;
}

/**
 * What {@link ComponentUseAsTabs} receives, as a block added to a collection's
 * list: the list's ids, its collection among them. Exported so an app's
 * generated component map, which holds the registered block, can name its
 * props.
 *
 * @experimental New public surface: its shape may change before it is marked
 * stable.
 */
export interface ComponentUseAsTabsProps {
  readonly context: { readonly collection: string };
}

/**
 * The tabs above the list of the component store, added to that list alone,
 * so a host that renamed the store or keeps its own gets them on its list.
 */
export function ComponentUseAsTabs({
  context,
}: ComponentUseAsTabsProps): JSX.Element {
  const collectionSlug = context.collection;
  const here = useAddress();
  const open = componentTabOf(
    new URLSearchParams(here.split("?")[1] ?? "").get(WHERE_PARAM)
  );
  const counts = useTabCounts(collectionSlug);
  return (
    <PageTabs label={TABS_LABEL} className="mb-4">
      {COMPONENT_TABS.map(tab => {
        const href = componentTabHref(here, tab);
        const count = counts?.[tab];
        return (
          <PageTab
            key={tab}
            href={href}
            current={tab === open}
            aria-label={tabName(tab, count)}
            {...navigateWithin(href, navigateTo)}
          >
            {componentTabLabel(tab)}
            {count === undefined ? null : (
              <>
                {/* A space between the label and its count, so the tab's
                    words don't run together ("Headers2"). */}{" "}
                <span aria-hidden className={COUNT_PILL}>
                  {count}
                </span>
              </>
            )}
          </PageTab>
        );
      })}
    </PageTabs>
  );
}
