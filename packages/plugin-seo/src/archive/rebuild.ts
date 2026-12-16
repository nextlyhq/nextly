/**
 * What the SEO plugin makes again once an import or restore has ended.
 *
 * An import or restore writes entries without running any of the plugin's
 * hooks, so what those hooks keep up to date as pages are saved is behind:
 * who holds each public address, the redirects' From addresses among them,
 * the problem list and each page's content date. The rebuild brings each up
 * to date as the hooks would have, had each entry been saved in turn.
 *
 * @module archive/rebuild
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import {
  forgetCatchUpFingerprint,
  lastCatchUp,
  startCatchUp,
} from "../address-record/catch-up";
import { checkSite, type ProblemChecks } from "../problems/check";
import { markOutOfDate } from "../problems/store";
import { reclaimRedirectAddresses } from "../redirects/reclaim";

import { adoptArchivedFingerprints } from "./archived-dates";

/**
 * Rebuild, in order:
 *
 * 1. the address record, by the whole catch-up a start runs, with its
 *    fingerprint forgotten so it walks every page whatever the fingerprint
 *    says. A page whose address the run moved lets go of the old one and
 *    leaves a redirect to the new, as its save would have;
 * 2. the redirects' From addresses in the record, which the redirects the
 *    run wrote never claimed;
 * 3. the content dates the run brought, each given its page's fingerprint
 *    here with its date kept, so the full check after it reads the content
 *    as unchanged (`archive/archived-dates`);
 * 4. the problem list and the pages' content dates, by the full check. It
 *    reads who holds each address, and forgets the date of a page holding
 *    none, so it comes last.
 *
 * Throws where the catch-up did not finish, so the run says the SEO
 * plugin's derived data is behind rather than reporting it rebuilt.
 */
export async function rebuildSeo(
  ctx: PluginContext,
  checks: ProblemChecks
): Promise<void> {
  // A catch-up a start began is waited for, so two never walk at once.
  await lastCatchUp();
  await forgetCatchUpFingerprint(ctx);
  const report = await startCatchUp(ctx);
  if (!report.finished) {
    throw NextlyError.internal({
      logContext: { reason: "seo-rebuild-catch-up-unfinished" },
    });
  }
  await reclaimRedirectAddresses(ctx);
  await adoptArchivedFingerprints(ctx);
  // Marked first: a full check already under way, which read the site as
  // it was before the run, is the one `checkSite` joins, and it then leaves
  // the list marked out of date for the next one rather than current.
  await markOutOfDate(ctx);
  await checkSite(ctx, checks);
}
