/**
 * What a start keeps of the site's usage-data identity: its site ID, made by
 * the first start, and the install ID the project's environment names, kept
 * by the first start that finds one. The first start of a site with no
 * administrator also keeps the site notice version in force then, so the
 * people of a site made on a release are not told that release's notice as
 * news: its first administrator chose the switch on the setup screen.
 *
 * The first start of the release that sends milestones also starts their
 * record (`milestones`), marking what an existing site has already passed as
 * never to be sent; a site with no administrator yet has passed none.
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
import { USAGE_META_KEYS } from "./keys";
import { keepMilestoneBaseline, milestonesAlreadyPassed } from "./milestones";
import { siteNoticeVersionInForce } from "./notice-version";
import { ensureSiteId } from "./site-id";

/**
 * Whether the site has an administrator: the question setup asks, on the
 * site's own database. Loaded only when asked, which is only on a site's
 * first start while a notice version is in force.
 */
async function siteHasAdministrator(): Promise<boolean> {
  const [{ administratorExists }, { getService }, { getDialectTables }] =
    await Promise.all([
      import("../users/services/administrator-known"),
      import("../../di/service-access"),
      import("../../database/index"),
    ]);
  return administratorExists(getService("adapter"), getDialectTables());
}

/**
 * Keep the site notice version in force as the site's baseline, when this is
 * its first start (no site ID yet) and it has no administrator. Run before
 * the site ID is made, so a start that stops between the two leaves a first
 * start for the next one to finish rather than an ID with no baseline. An
 * existing site upgrading has an administrator and keeps none, so its people
 * are told. Nothing is kept while no version is in force.
 */
async function keepNoticeBaseline(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  hasAdministrator: () => Promise<boolean>
): Promise<void> {
  const inForce = await siteNoticeVersionInForce();
  if (inForce < 1) return;
  if ((await meta.getEntry(USAGE_META_KEYS.siteId)).present) return;
  if (await hasAdministrator()) return;
  await meta.insertIfAbsent(USAGE_META_KEYS.noticeBaseline, inForce);
}

/**
 * The site's counts, for an existing site's milestone record, through the
 * site's own adapter. Loaded only when the record is started.
 */
async function siteCounts(): Promise<{
  collections: number;
  publishedDocuments: number;
}> {
  const [{ readSiteCounts }, { getService }] = await Promise.all([
    import("./site-facts"),
    import("../../di/service-access"),
  ]);
  return readSiteCounts(getService("adapter"));
}

/**
 * Make the site ID if the database has none, and keep the install ID `env`
 * names if none is kept; on a site's first start with no administrator, keep
 * the notice version in force as its baseline first; start the milestones'
 * record where none is. Never throws.
 *
 * @experimental
 */
export async function recordUsageIdentity(
  meta: Pick<MetaService, "getEntry" | "insertIfAbsent">,
  env: Readonly<Record<string, string | undefined>>,
  hasAdministrator: () => Promise<boolean> = siteHasAdministrator,
  counts: () => Promise<{
    collections: number;
    publishedDocuments: number;
  }> = siteCounts
): Promise<void> {
  try {
    await keepNoticeBaseline(meta, hasAdministrator);
  } catch {
    // Its people are told at their next visit instead: the safe side.
  }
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
  try {
    // A test run records nothing of the site's milestones; the site's first
    // run after a request starts the record where a start did not.
    const { siteTestRun } = await import("@nextlyhq/telemetry");
    if (siteTestRun(env) === null) {
      await keepMilestoneBaseline(
        meta,
        () => milestonesAlreadyPassed(hasAdministrator, counts),
        new Date()
      );
    }
  } catch {
    // The next start, or the site's first run after a request, starts it.
  }
}
