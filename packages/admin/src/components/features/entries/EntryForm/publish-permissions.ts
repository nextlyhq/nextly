/**
 * Whether this person may publish and unpublish a collection's documents,
 * and whether the answer about publishing is in hand yet.
 *
 * @module components/features/entries/EntryForm/publish-permissions
 */
import { useCan } from "@admin/hooks/useCan";
import { usePermissionKnown } from "@admin/hooks/usePermissionKnown";

export function usePublishPermissions(collectionSlug: string): {
  canPublish: boolean;
  canUnpublish: boolean;
  /**
   * Whether `canPublish` is an answer: false while it is asked, when its
   * `false` means "not known yet" (see `publishPlace`).
   */
  publishAccessKnown: boolean;
} {
  return {
    canPublish: useCan(`publish-${collectionSlug}`),
    canUnpublish: useCan(`unpublish-${collectionSlug}`),
    publishAccessKnown: usePermissionKnown(`publish-${collectionSlug}`),
  };
}
