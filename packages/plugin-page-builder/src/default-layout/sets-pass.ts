/**
 * One pass over the site's header & footer sets, as the start and every jobs
 * sweep run it: the default set's upkeep while the sets are still the site's,
 * then their carry-over to each page's own header and footer
 * (`carry-over`).
 *
 * The upkeep (the default set's repair and seed, and the move of pages off the
 * empty seed) runs only while the carry-over has never started. Once it has,
 * a set is no longer the site's default, and repairing a "missing" default
 * would make a new set the carry-over then removes. A fresh site still gets
 * its starter header and footer: the first start seeds them as the default set,
 * and the carry-over makes them the site's default header and footer.
 *
 * @module default-layout/sets-pass
 */
import { defineJob, type JobDefinition } from "@nextlyhq/plugin-sdk";

import { settleLayoutRemovals } from "../layout-removal/settle";

import {
  carryOverSets,
  setsCarryOverHeld,
  type CarryOverOutcome,
} from "./carry-over";
import type { CarryOverProblem } from "./carry-over-notice-contract";
import {
  carryOverProblemOf,
  type CarryOverProblemStore,
} from "./carry-over-problem";
import { moveEmptySeedPages } from "./empty-seed";
import {
  DEFAULT_LAYOUT_JOB,
  ensureDefaultLayout,
  type EnsureDefaultDeps,
} from "./ensure-default";

/** The words a pass that stopped part way leaves in the log. */
export const CARRY_OVER_UNFINISHED =
  "[page-builder] header & footer sets are not all carried over to each page's own header and footer yet. Every page draws as before, and the sets stay until it finishes; the next start or jobs sweep carries on.";

/**
 * One pass, by the rule in the module docblock. Answers what the carry-over
 * did, or null where the run carries none (a run built without its parts, as
 * the repair's own tests build one). Says in the log when it stopped part
 * way, and rethrows a failure after saying so; records why it stopped for
 * the admin's notice (`carry-over-problem`), and forgets that once it
 * finishes.
 */
export async function setsPass(
  deps: EnsureDefaultDeps
): Promise<CarryOverOutcome | null> {
  try {
    return await passOnce(deps);
  } catch (error) {
    // Whichever step failed, the upkeep's included: until a pass gets
    // through, the carry-over cannot finish, so the reason is this failure's.
    if (deps.carryOver !== undefined) {
      await recordProblem(deps.carryOver.problem, carryOverProblemOf(error));
    }
    throw error;
  }
}

/** {@link setsPass}, before a failure is recorded. */
async function passOnce(
  deps: EnsureDefaultDeps
): Promise<CarryOverOutcome | null> {
  const carry = deps.carryOver;
  const started = carry === undefined ? null : await carry.mark.read();
  // A Remove Layout someone started is finished either way.
  await settleLayoutRemovals({ ...deps, store: deps.removals });
  if (started === null) {
    await ensureDefaultLayout(deps);
    const { emptySeed } = deps;
    if (emptySeed !== undefined) {
      await moveEmptySeedPages({ ...deps, emptySeed });
    }
  }
  const { emptySeed } = deps;
  if (carry === undefined || emptySeed === undefined || setsCarryOverHeld()) {
    return null;
  }
  let outcome: CarryOverOutcome;
  try {
    outcome = await carryOverSets({
      nextly: deps.nextly,
      slugs: { ...deps.slugs, components: carry.components },
      pagesSlug: deps.pagesSlug,
      rewrite: emptySeed.rewrite,
      mark: carry.mark,
      removals: deps.removals,
      retirement: carry.retirement,
      warn: deps.warn,
      info: carry.info,
      ...(deps.now === undefined ? {} : { now: deps.now }),
    });
  } catch (error) {
    deps.warn(CARRY_OVER_UNFINISHED, {
      error: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
  if (outcome.kind === "unfinished") {
    deps.warn(CARRY_OVER_UNFINISHED, {
      carried: outcome.pages,
      waiting: outcome.waiting,
    });
    // Pages, the settings or the sets were changed under it: what the
    // pass left waiting is exactly that.
    await recordProblem(carry.problem, "changed-meanwhile");
  }
  if (outcome.kind === "carried") {
    // Finished: the admin's notice goes. A failure here leaves a reason the
    // notice no longer reads, since the record now says done.
    await carry.problem.clear().catch(() => undefined);
    carry.info(
      "[page-builder] header & footer sets are carried over: each page now chooses its own header and footer, and the site's default header and footer are set in Settings",
      { pages: outcome.pages, sets: outcome.sets }
    );
  }
  return outcome;
}

/**
 * Record why the pass stopped, for the admin's notice. A reason that cannot
 * be recorded (the database the pass failed on may be failing this too) is
 * dropped: the log already says what happened, and the pass's own outcome or
 * failure is what its caller acts on.
 */
async function recordProblem(
  store: CarryOverProblemStore,
  problem: CarryOverProblem
): Promise<void> {
  await store.record(problem).catch(() => undefined);
}

/**
 * The pass as a job, kept queued as a sweep so the jobs runner runs it on
 * every pass without a timer of its own: the default set's upkeep while the
 * sets are the site's, then the carry-over, which reads one row and asks
 * whether anything names a set again once it is done. The deps are resolved
 * per run, through the plugin's installed context: the Direct API is not
 * resolvable when the job is defined.
 */
export function defaultLayoutJob(
  deps: () => Promise<EnsureDefaultDeps>
): JobDefinition {
  return defineJob({
    slug: DEFAULT_LAYOUT_JOB,
    sweep: true,
    handler: async () => {
      await setsPass(await deps());
    },
  });
}
