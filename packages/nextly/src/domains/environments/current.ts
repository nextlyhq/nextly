/**
 * The running site's environment, decided once for the database it runs on
 * and kept: the environment service as the site's own process reads it.
 *
 * Kept per database adapter, on `globalThis` (a Next.js server holds several
 * copies of a package's modules, and each must read the one answer), so a
 * process that connects again to another database decides again, and
 * nothing else ever does. A decision that fails is not kept: the next ask
 * tries again, and the failure is the asker's to handle.
 *
 * @module domains/environments/current
 * @experimental
 */

import { isNextBuildPhase } from "@nextlyhq/adapter-drizzle/build-phase";

import { getService } from "../../di/service-access";
import {
  savedDatabase,
  UNKNOWN_DATABASE,
} from "../schema/builder-save/saved-database";
import { USAGE_META_KEYS } from "../usage-data/keys";

import { ruleInputsOfThisProcess } from "./deploy";
import {
  decideSiteEnvironment,
  logSiteEnvironment,
  type SiteEnvironmentState,
} from "./service";
import { databaseFingerprint, storageFingerprint } from "./stamp/fingerprint";

// The name carries the shape's version (`_v1`), raised with any change to it:
// a dev server keeps `globalThis` across a module reload, and must not hand
// reloaded code what an older build left.
const globalForSiteEnvironment = globalThis as unknown as {
  __nextly_siteEnvironment_v1?: WeakMap<object, Promise<SiteEnvironmentState>>;
};

function decisions(): WeakMap<object, Promise<SiteEnvironmentState>> {
  globalForSiteEnvironment.__nextly_siteEnvironment_v1 ??= new WeakMap();
  return globalForSiteEnvironment.__nextly_siteEnvironment_v1;
}

/**
 * Forget every decision kept, so the next ask decides afresh: for a test
 * harness's simulated start, which may boot again on an adapter an earlier
 * start decided for, with another config.
 *
 * @internal
 */
export function forgetSiteEnvironmentDecisions(): void {
  globalForSiteEnvironment.__nextly_siteEnvironment_v1 = new WeakMap();
}

/**
 * The site ID to stamp beside: the stored one, or the one the usage-data
 * start makes now, which keeps its own order (its notice baseline before the
 * ID). Null where none can be made.
 */
async function siteIdOf(): Promise<string | null> {
  const meta = getService("metaService");
  const stored = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  if (!stored.present) {
    const { recordUsageIdentity } = await import("../usage-data/at-start");
    await recordUsageIdentity(meta, process.env);
  }
  const landed = await meta.getEntry<unknown>(USAGE_META_KEYS.siteId);
  return landed.present && typeof landed.value === "string"
    ? landed.value
    : null;
}

/** Where the site keeps its media, or null where storage is not registered. */
function storageLocationOf(): string | null {
  try {
    return getService("mediaStorage").locationDescription();
  } catch {
    return null;
  }
}

/**
 * The fingerprint of where the site keeps its media now, as a stamp records
 * it (`storageFingerprint`), or null where storage is not registered. Two
 * sites answering the same keep their media in the same storage and folder.
 *
 * @experimental
 */
export function thisStorageFingerprint(): string | null {
  const location = storageLocationOf();
  return location === null ? null : storageFingerprint(location);
}

/**
 * The fingerprint of the database the site runs on: the server's identity,
 * with where `DATABASE_URL` leads as a saved Builder change names it. Null
 * where an adapter was handed in and its address is its own. Held mode reads
 * it too, to tell a copy from the stamped database itself.
 *
 * @experimental
 */
export async function thisDatabaseFingerprint(): Promise<string | null> {
  const config = getService("config");
  const place = savedDatabase(
    config.adapter !== undefined,
    config.db?.postgres?.schema
  );
  return databaseFingerprint(
    getService("adapter"),
    place === UNKNOWN_DATABASE ? null : place
  );
}

/** Decide, stamp where owed, and log the start-up lines once. */
async function decideForThisProcess(): Promise<SiteEnvironmentState> {
  const state = await decideSiteEnvironment({
    meta: getService("metaService"),
    // The process's variables, its database's address and its run mode, read
    // as the Proxy and the robots and sitemap helpers read them, so a request
    // they answer and the site agree on its environment.
    ...ruleInputsOfThisProcess(),
    // `next build` writes nothing: the first start after it stamps.
    mayStamp: () => !isNextBuildPhase(),
    stampedBy: "start",
    siteId: siteIdOf,
    storageLocation: storageLocationOf,
    databaseFingerprint: thisDatabaseFingerprint,
    now: () => new Date(),
    // The config's changes to the safety defaults, read with the rest of the
    // decision: a change to them takes effect at the next start.
    defaultOverrides: getService("config").admin?.environment?.defaults,
  });
  logSiteEnvironment(state, getService("logger"));
  return state;
}

/**
 * The running site's environment, its stamp and whether it is held: decided at the
 * first ask on this database, and the same answer at every later one.
 * Read-only: nothing here or anywhere else sets it.
 *
 * @experimental
 */
export function currentSiteEnvironment(): Promise<SiteEnvironmentState> {
  const adapter = getService("adapter");
  const kept = decisions().get(adapter);
  if (kept !== undefined) return kept;
  const deciding = decideForThisProcess();
  decisions().set(adapter, deciding);
  // A failed decision is dropped, so the next ask tries again. Observed on a
  // branch of its own, so the rejection still reaches every caller.
  deciding.catch(() => {
    if (decisions().get(adapter) === deciding) decisions().delete(adapter);
  });
  return deciding;
}
