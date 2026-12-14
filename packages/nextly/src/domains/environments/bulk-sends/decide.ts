/**
 * What a person does with a held bulk or scheduled send on Settings ›
 * Environments: release it or discard it.
 *
 * - **Release** sends it now, through its declarer's own release, so its
 *   email goes through core's email and follows the site's email rule: to
 *   the test inbox on staging, to the log on local, as addressed on
 *   production. Refused while the site is held: nothing is sent then. The
 *   send is claimed first, and stays claimed while it is sent, so two people
 *   releasing it at once, or its declarer declaring it again meanwhile, send
 *   it once; a release that fails returns it to held, and says so.
 * - **Discard** takes it off the list and tells its declarer, with the
 *   activity row in the same transaction. Allowed while held.
 *
 * Each is recorded in the activity log, naming who did it.
 *
 * @module domains/environments/bulk-sends/decide
 * @experimental
 */

import type { RequestActor } from "../../../auth/request-actor";
import { NextlyError } from "../../../errors";
import type { Logger } from "../../../shared/types";
import { recordHeldSendOutcome } from "../settings/activity";

import { bulkSendKind, type HeldSendForDeclarer } from "./registry";
import {
  claimHeldSend,
  endReleaseClaim,
  keepReleaseClaimed,
  takeHeldSend,
  type HeldSend,
  type HeldSendMeta,
  type ReleaseClaim,
} from "./store";

/** What releasing and discarding read and write through. */
export interface HeldSendDecisionDeps {
  meta: HeldSendMeta;
  /** Whether the site is held, as the held gate answers it. */
  held: () => Promise<boolean>;
  /** One transaction, run again by the adapter where it loses a deadlock. */
  transaction: <T>(work: (tx: unknown) => Promise<T>) => Promise<T>;
  logger: Pick<Logger, "warn">;
  /** The instant a release begins. */
  now?: () => Date;
}

/** The answer a missing send gets, the same whichever route asked. */
function notHeld(id: string): NextlyError {
  return NextlyError.notFound({
    message: "That send isn't held any more.",
    logContext: { heldSend: id },
  });
}

/** A held send as its declarer is handed it: nothing core keeps for itself. */
function forDeclarer(send: HeldSend): HeldSendForDeclarer {
  return Object.freeze({
    ref: send.ref,
    kind: send.kind,
    title: send.title,
    recipients: send.recipients,
    dueAt: send.dueAt,
  });
}

/** How often a sent send's row is tried for removal before it is left. */
const SENT_CLEANUP_ATTEMPTS = 3;

/**
 * End the claim of a send that was sent: its row goes. The send happened, so
 * a row that can't be removed never turns into a failed release, which would
 * invite the person to send it again: the removal is tried again, a moment
 * apart, then logged, and the row is left claimed until its lease lapses.
 */
async function endSentClaim(
  deps: HeldSendDecisionDeps,
  claim: ReleaseClaim
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await endReleaseClaim(deps.meta, claim, true);
      return;
    } catch (error) {
      if (attempt >= SENT_CLEANUP_ATTEMPTS) {
        deps.logger.warn(
          "A sent send's row could not be removed: it shows as held again once its claim lapses, and was sent already.",
          {
            heldSend: claim.send.id,
            error: error instanceof Error ? error.message : String(error),
          }
        );
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 100 * attempt));
    }
  }
}

/**
 * Release the held send `id` for `actor`: send it now through its declarer.
 *
 * @throws NextlyError (conflict) while the site is held, or when nothing
 *   running declared its kind; (not found) when it isn't held
 * @experimental
 */
export async function releaseHeldSend(
  deps: HeldSendDecisionDeps,
  id: string,
  actor: RequestActor
): Promise<HeldSend> {
  if (await deps.held()) {
    throw NextlyError.conflict({
      reason: "state",
      message: "Nothing can be released while the site is held.",
      logContext: { heldSend: id },
    });
  }
  const now = deps.now ?? (() => new Date());
  const claim = await claimHeldSend(deps.meta, id, now());
  if (claim === null) throw notHeld(id);
  const { send } = claim;
  const kind = bulkSendKind(send.owner, send.kind);
  if (kind === undefined) {
    await endReleaseClaim(deps.meta, claim, false);
    throw NextlyError.conflict({
      reason: "state",
      message: `It can't be sent now: ${send.owner === "nextly" ? "Nextly" : `the plugin ${send.owner}`} isn't running, or no longer sends ${send.kind} sends.`,
      logContext: { heldSend: id, owner: send.owner, kind: send.kind },
    });
  }
  // Renewed while it sends, however long that takes, so it is sent once.
  const stopRenewing = keepReleaseClaimed(deps.meta, claim, now, error => {
    deps.logger.warn("A running release's claim could not be renewed.", {
      heldSend: id,
      error: error instanceof Error ? error.message : String(error),
    });
  });
  try {
    await kind.release(forDeclarer(send));
  } catch (error) {
    await stopRenewing();
    // Held again, as it was: a send that failed is not lost.
    await endReleaseClaim(deps.meta, claim, false);
    throw NextlyError.internal({
      cause: error instanceof Error ? error : undefined,
      logContext: {
        reason: "held-send-release-failed",
        heldSend: id,
        owner: send.owner,
        kind: send.kind,
      },
    });
  }
  await stopRenewing();
  await endSentClaim(deps, claim);
  // The send happened outside the database, so its row is written after it:
  // a row that cannot be written now is logged, never turned into a refusal
  // of a send already made.
  try {
    await recordHeldSendOutcome({
      outcome: "held-send-released",
      send,
      actor,
    });
  } catch (error) {
    deps.logger.warn("A released send's activity row could not be written.", {
      heldSend: id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return send;
}

/**
 * Discard the held send `id` for `actor`: nothing of it is sent.
 *
 * @throws NextlyError (not found) when it isn't held
 * @experimental
 */
export async function discardHeldSend(
  deps: HeldSendDecisionDeps,
  id: string,
  actor: RequestActor
): Promise<HeldSend> {
  const send = await deps.transaction(async tx => {
    const taken = await takeHeldSend(deps.meta, id, tx);
    if (taken === null) throw notHeld(id);
    await recordHeldSendOutcome(
      { outcome: "held-send-discarded", send: taken, actor },
      tx
    );
    return taken;
  });
  // Told after it is gone: a declarer that fails to hear it changes nothing
  // the person decided.
  const kind = bulkSendKind(send.owner, send.kind);
  if (kind?.discard !== undefined) {
    try {
      await kind.discard(forDeclarer(send));
    } catch (error) {
      deps.logger.warn("A discarded send's declarer failed to hear it.", {
        heldSend: id,
        owner: send.owner,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return send;
}
