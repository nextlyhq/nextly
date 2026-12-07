/**
 * What a start keeps of the site's usage-data identity: its site ID, made by
 * the first start, and the install ID the project's environment names, kept
 * by the first start that finds one.
 *
 * Each is its own step and neither throws: a database whose `nextly_meta` is
 * not there yet, or a write that fails, leaves it for the next start, and
 * nothing here may stop a site starting. Nothing is sent.
 *
 * @module domains/usage-data/at-start
 * @experimental
 */

import type { MetaService } from "../meta/services/meta-service";

import { keepInstallId } from "./install-id";
import { ensureSiteId } from "./site-id";

/**
 * Make the site ID if the database has none, and keep the install ID `env`
 * names if none is kept. Never throws.
 *
 * @experimental
 */
export async function recordUsageIdentity(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  env: Readonly<Record<string, string | undefined>>
): Promise<void> {
  try {
    await ensureSiteId(meta);
  } catch {
    // The next start makes it.
  }
  try {
    await keepInstallId(meta, env);
  } catch {
    // The next start keeps it.
  }
}
