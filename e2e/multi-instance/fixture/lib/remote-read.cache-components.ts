/**
 * The fixture's `"use cache: remote"` read, as a site caches data from
 * another system. Copied over `remote-read.ts` for the driver's Cache
 * Components leg only: Next.js refuses `"use cache"` in a build with Cache
 * Components off. The fixture's `next.config` names only
 * `cacheHandlers.default`, as Nextly's guide does, so the remote kind is
 * whatever serves it when no `cacheHandlers.remote` is set.
 */
import { cacheLife } from "next/cache";

import { fillRemoteRead } from "./remote-fill";

/** The token, cached for an hour through `"use cache: remote"`. */
export async function readRemote(): Promise<string> {
  "use cache: remote";
  cacheLife({ stale: 300, revalidate: 3600, expire: 86_400 });
  return fillRemoteRead();
}
