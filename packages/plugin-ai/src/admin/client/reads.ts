/**
 * How the AI settings pages read the package's routes, and whether a read
 * in hand may be built on: a draft or a whole-set save starts only from a
 * finished, successful read.
 *
 * @module admin/client/reads
 */
import {
  usePluginRoute,
  type PluginRouteRead,
} from "@nextlyhq/plugin-sdk/admin";

import { AI_PACKAGE } from "../contract";

/** A route of the package's, read as the page takes it; `fresh` reads it again each time a page opens. */
export function useAIRead<T extends object>(
  path: string,
  options: { enabled?: boolean; fresh?: boolean } = {}
): PluginRouteRead<T> {
  return usePluginRoute<T>({
    plugin: AI_PACKAGE,
    path,
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
    ...(options.fresh ? { staleTime: 0 } : {}),
  });
}

/** Whether a read in hand is finished and succeeded: not being read again, not failed. */
export function isFresh(read: {
  data?: unknown;
  fetching: boolean;
  error: Error | null;
}): boolean {
  // Offline, a read waits (paused) rather than runs, and says it isn't
  // fetching: what is in hand may be older than the last save.
  return (
    read.data !== undefined &&
    !read.fetching &&
    read.error === null &&
    navigator.onLine !== false
  );
}
