/**
 * The names people see for the site's collections and Singles, by slug, for
 * the Schema changes list to say "Posts collection" rather than "posts".
 * Read from the lists the Builders panel already reads, so nothing new is
 * fetched; until they arrive, or for one since deleted, a slug names itself.
 *
 * @module components/features/schema-changes/use-entity-names
 */

import { useMemo } from "react";

import { useEveryNavCollection } from "@admin/hooks/queries/useCollections";
import { useEverySingle } from "@admin/hooks/queries/useSingles";

import type { EntityNames } from "./schema-change-words";

export function useEntityNames(): EntityNames {
  const collections = useEveryNavCollection().data;
  const singles = useEverySingle().data;
  return useMemo(() => {
    const collectionLabels = new Map(
      (collections ?? []).map(c => [c.name, c.label] as const)
    );
    const singleLabels = new Map(
      (singles ?? []).map(s => [s.slug, s.label] as const)
    );
    return {
      collection: slug => collectionLabels.get(slug) || undefined,
      single: slug => singleLabels.get(slug) || undefined,
    };
  }, [collections, singles]);
}
