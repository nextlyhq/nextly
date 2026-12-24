/**
 * The pages a run left for an error, gone back to once.
 *
 * A page is left for an error when its save broke, it could not be read, or it
 * kept changing under the walk (which is also how a save the database ended as
 * a conflict is answered). None of them is the site's own refusal, and most
 * have passed by the next time the removal job runs, so the job opens the run
 * again for them, with nobody asking. Once: an error that is the page's own
 * comes back each time, and a run opened for it at every pass would hold the
 * one open slot, and read the whole site, for nothing. A page saved since is
 * sent back with a fresh record (`after-commit`), so it has its second try
 * again.
 *
 * That a page has had it is kept in the reason of its row: pending as
 * `SECOND_TRY` while the run goes back to it, and left with `TRIED_TWICE`
 * after its reason where it fails again, in either of the run's two walks.
 *
 * @module breakpoint-removal/second-try
 */
import { and, eq } from "@nextlyhq/plugin-sdk/db";
import type { PluginDatabase } from "@nextlyhq/plugin-sdk/schema";

import type { LeftReason } from "../host-rewrite/contract";
import type { ProgressStore } from "../host-rewrite/progress";
import { componentDeletionHosts } from "../schema/tables";

import type { BreakpointRun, RemovalRunStore } from "./run-store";

/** The reasons that are an error's, rather than a refusal or a draft. */
const FOR_AN_ERROR: ReadonlySet<string> = new Set<LeftReason>([
  "save-failed",
  "unreadable",
  "changed",
]);

/** A pending page's reason while its run goes back to it. */
const SECOND_TRY = "second-try";

/** What a reason ends with once its page has had its second try. */
const TRIED_TWICE = ":tried-twice";

/**
 * Open a done run again for the pages it left for an error and has not gone
 * back to; `null` where there is none.
 */
export function reopenForSecondTry(
  store: RemovalRunStore
): Promise<BreakpointRun | null> {
  return store.reopenFor([...FOR_AN_ERROR], SECOND_TRY);
}

/**
 * `progress` recording a page left for an error a second time as one that has
 * had its second try.
 */
export function withSecondTry(
  progress: ProgressStore,
  db: Pick<PluginDatabase, "select" | "table">
): ProgressStore {
  const hadSecondTry = async (
    runId: string,
    documentKey: string
  ): Promise<boolean> => {
    const h = db.table(componentDeletionHosts);
    const where = and(eq(h.deletionId, runId), eq(h.hostKey, documentKey));
    if (where === undefined) return false;
    const row = await db.select(componentDeletionHosts).where(where).first();
    const reason = row?.reason ?? "";
    return reason === SECOND_TRY || reason.endsWith(TRIED_TWICE);
  };
  return {
    ...progress,
    record: async (runId, documentKey, state, reason) => {
      const twice =
        state === "left" &&
        reason !== undefined &&
        FOR_AN_ERROR.has(reason) &&
        (await hadSecondTry(runId, documentKey));
      await progress.record(
        runId,
        documentKey,
        state,
        twice ? `${reason}${TRIED_TWICE}` : reason
      );
    },
  };
}
