/**
 * Why a built-in action can't run on an entry now, and what the question
 * before one says, as a plugin answers it (`views[slug].actionHolds`).
 *
 * A collection's holds are read from the one route its plugin names, once
 * for the entries a list shows and once for a document on screen, never once
 * per row. A read that fails, takes too long or answers something else is
 * read as no holds: every action is offered as it is without a plugin, and
 * the write's own checks stay the guard.
 *
 * @module lib/plugins/action-holds
 */
import { useQuery } from "@tanstack/react-query";
import {
  ACTION_HOLDS_IDS_PARAM,
  pluginRouteFullPath,
  type PluginActionHold,
  type PluginRouteMount,
} from "nextly/config";
import { useMemo } from "react";

import { useBranding } from "@admin/context/providers/BrandingProvider";
import { protectedApi } from "@admin/lib/api/protectedApi";
import type { PluginMetadata } from "@admin/types/branding";

/** The route one collection's holds are read from. */
export interface ActionHoldsRead {
  readonly plugin: string;
  readonly path: string;
  readonly mount?: PluginRouteMount;
}

/** One entry's holds, by action. */
export interface EntryHolds {
  /** Why Delete can't run on it now. */
  readonly delete?: string;
  /** What the question before Unpublish says, in place of the admin's own. */
  readonly unpublish?: { readonly title: string; readonly text: string };
}

/** No holds: every action offered as it is without a plugin. */
const NO_HOLDS: ReadonlyMap<string, EntryHolds> = new Map();

/** How long a read may take before it is read as no holds, in ms. */
const HOLDS_READ_TIMEOUT_MS = 5000;

/** The route `slug`'s holds are read from, or undefined where none is. */
export function actionHoldsReadFor(
  plugins: readonly PluginMetadata[] | undefined,
  slug: string
): ActionHoldsRead | undefined {
  for (const plugin of plugins ?? []) {
    const holds = plugin.actionHolds?.find(each => each.slug === slug);
    if (holds !== undefined) {
      return {
        plugin: plugin.name,
        path: holds.path,
        ...(holds.mount === undefined ? {} : { mount: holds.mount }),
      };
    }
  }
  return undefined;
}

/** Whether `value` is a hold the admin can draw, checked rather than trusted. */
function isHold(value: unknown): value is PluginActionHold {
  if (typeof value !== "object" || value === null) return false;
  const hold = value as Record<string, unknown>;
  if (typeof hold.id !== "string") return false;
  if (hold.action === "delete") return typeof hold.reason === "string";
  return (
    hold.action === "unpublish" &&
    typeof hold.title === "string" &&
    typeof hold.text === "string"
  );
}

/** The holds an answer names, by entry, for the entries asked about alone. */
export function holdsFrom(
  answer: unknown,
  asked: readonly string[]
): ReadonlyMap<string, EntryHolds> {
  const items = (answer as { items?: unknown } | null | undefined)?.items;
  if (!Array.isArray(items)) return NO_HOLDS;
  const wanted = new Set(asked);
  const holds = new Map<string, EntryHolds>();
  for (const item of items) {
    if (!isHold(item) || !wanted.has(item.id)) continue;
    const earlier = holds.get(item.id) ?? {};
    holds.set(
      item.id,
      item.action === "delete"
        ? { ...earlier, delete: item.reason }
        : { ...earlier, unpublish: { title: item.title, text: item.text } }
    );
  }
  return holds;
}

/**
 * Ask `read` about the entries `ids`, in one request; no holds where it
 * fails or takes longer than {@link HOLDS_READ_TIMEOUT_MS}.
 */
export async function readActionHolds(
  read: ActionHoldsRead,
  ids: readonly string[],
  signal?: AbortSignal
): Promise<ReadonlyMap<string, EntryHolds>> {
  if (ids.length === 0) return NO_HOLDS;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), HOLDS_READ_TIMEOUT_MS);
  const aborted = () => timeout.abort();
  signal?.addEventListener("abort", aborted);
  try {
    const query = new URLSearchParams({
      [ACTION_HOLDS_IDS_PARAM]: ids.join(","),
    });
    const answer = await protectedApi.get<unknown>(
      `${pluginRouteFullPath(read.plugin, read.path, read.mount)}?${query.toString()}`,
      { signal: timeout.signal }
    );
    return holdsFrom(answer, ids);
  } catch {
    return NO_HOLDS;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", aborted);
  }
}

/**
 * The holds on the entries `ids` of `collection`, read in one request for
 * all of them, and read again when the ids change. No holds while the read
 * is on its way, where it fails, and on a collection no plugin reads holds
 * for, which asks nothing.
 */
export function useActionHolds(
  collection: string,
  ids: readonly string[]
): ReadonlyMap<string, EntryHolds> {
  const { plugins } = useBranding();
  const read = useMemo(
    () => actionHoldsReadFor(plugins, collection),
    [plugins, collection]
  );
  // One key per set of ids, in one order, so the same rows in another order
  // are the same read.
  const key = useMemo(() => [...ids].sort(), [ids]);
  const answer = useQuery({
    // Under the plugin's route, as the admin keys a plugin's route reads, so
    // a plugin write naming this path among the reads it makes stale
    // (`usePluginRouteMutation`'s `invalidates`) reads the holds again. The
    // ids ride in their own entry, so no key here is a plain route read's.
    queryKey: [
      "plugin-route",
      read === undefined
        ? null
        : pluginRouteFullPath(read.plugin, read.path, read.mount),
      { [ACTION_HOLDS_IDS_PARAM]: key, collection },
    ],
    queryFn: ({ signal }) =>
      read === undefined ? NO_HOLDS : readActionHolds(read, key, signal),
    enabled: read !== undefined && key.length > 0,
    staleTime: 0,
  });
  return answer.data ?? NO_HOLDS;
}
