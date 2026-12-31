import { useCurrentUserPermissions } from "./useCurrentUserPermissions";

/**
 * Whether the answer that decides `permission` is in hand: `useCan`'s
 * `false` is then a refusal, and before that only "not known yet". For a
 * control that must keep its place while access is asked, rather than vanish
 * and come back where something else was.
 */
export function usePermissionKnown(permission: string): boolean {
  const { knows } = useCurrentUserPermissions();
  return knows(permission);
}
