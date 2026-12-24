/**
 * What the admin tells an editor when the site's schema changes under them (a deploy, a code-first
 * edit, an apply in another tab), and the refresh it starts.
 *
 * @module layout/schema-refresh-notice
 */
// `toast` comes from @nextlyhq/ui, not sonner directly: the Toaster the root layout mounts is ui's,
// and sonner keeps its queue in module state, so a toast published into admin's own bundled copy
// would never reach that Toaster.
import { toast } from "@nextlyhq/ui";
import type { QueryClient } from "@tanstack/react-query";

import { invalidateContentCaches } from "../hooks/schema-change-invalidation";

/**
 * Says the editor's work is safe, which it is: the refresh asks the content caches again, and an
 * editor's form keeps what is unsaved over a copy of the version it shows (`resetDecision`), with
 * access asked again in place so no open editor unmounts (`askAccessAgainInPlace`).
 */
export const SCHEMA_REFRESH_MESSAGE =
  "This site's setup was updated. Fresh settings are loading, and your unsaved changes stay as they are.";

/**
 * Tell the editor once, however many responses carry the change (one deploy can move the schema
 * version several times), and refresh what the change makes stale.
 */
export function announceSchemaRefresh(queryClient: QueryClient): void {
  toast.info(SCHEMA_REFRESH_MESSAGE, {
    // One toast: a repeat replaces it rather than stacking another.
    id: "schema-updated",
    // Never in the way: an editor's panels can sit under the corner it shows in, so a click
    // passes through it to them, and it leaves on its own rather than staying while hovered.
    style: { pointerEvents: "none" },
  });
  invalidateContentCaches(queryClient);
}
