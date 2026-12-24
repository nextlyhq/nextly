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
 * Says the editor may keep working, and promises nothing about unsaved work: an editor's form keeps
 * what is unsaved over a copy of the version it shows (`resetDecision`), but a change that takes the
 * editor's access away closes the screen.
 */
export const SCHEMA_REFRESH_MESSAGE =
  "This site's setup was updated. Fresh settings are loading, and you can keep working.";

/**
 * Tell the editor once, however many responses carry the change (one deploy can move the schema
 * version several times), and refresh what the change makes stale.
 */
export function announceSchemaRefresh(queryClient: QueryClient): void {
  toast.info(SCHEMA_REFRESH_MESSAGE, {
    // One toast: a repeat replaces it rather than stacking another.
    id: "schema-updated",
    // Never in the way: an editor's panels can sit under the corner it shows in, so a click
    // passes through it to them, and it leaves on its own rather than staying while hovered. It
    // has no close button or action that this would make unreachable.
    style: { pointerEvents: "none" },
  });
  invalidateContentCaches(queryClient);
}
