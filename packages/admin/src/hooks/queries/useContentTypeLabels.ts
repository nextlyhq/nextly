"use client";

/**
 * The names the admin shows for the reader's collections and Singles, keyed
 * `collection:<slug>` and `single:<slug>`: a collection by its plural label,
 * which names its list in the sidebar, and a Single by its label. The
 * cross-content lists (Waiting for my review, the Content panel's Views) name
 * where each row lives by it.
 *
 * @module hooks/queries/useContentTypeLabels
 */
import { useEveryNavCollection } from "@admin/hooks/queries/useCollections";
import { useEverySingle } from "@admin/hooks/queries/useSingles";

/** The key a type's label is held under. */
export const contentTypeKey = (
  kind: "collection" | "single",
  slug: string
): string => `${kind}:${slug}`;

export function useContentTypeLabels(): ReadonlyMap<string, string> {
  const collections = useEveryNavCollection();
  const singles = useEverySingle();
  return new Map<string, string>([
    ...(collections.data ?? []).map(
      each =>
        [
          contentTypeKey("collection", each.name),
          each.labels?.plural || each.label || each.name,
        ] as [string, string]
    ),
    ...(singles.data ?? []).map(
      each =>
        [contentTypeKey("single", each.slug), each.label] as [string, string]
    ),
  ]);
}
