/**
 * What a save answers its caller with: the document as the caller's own read of it shows it.
 *
 * Who may change a document and who may read it are decided apart. A read rule may limit a caller to
 * the documents a filter matches, and such a read shows no held change, since the filter is judged
 * on the live document alone; a caller may also hold the update right and no read right. So the
 * read right is asked once the save is made, by the one gate every read asks:
 *
 * - a read of the whole collection or Single shows what the save stored, held or live, and the
 *   save's own answer stands;
 * - a read limited to some documents, or to what is published for anyone but staff, is made as that
 *   caller, and is the answer;
 * - a refused read, or one that answers nothing or another document, leaves the id alone, beside
 *   the version the save made.
 *
 * Decided here for entries and Singles alike, before anything shapes the answer. The save is kept
 * either way, so nothing here refuses it: a read that fails is logged, and answers as a refused one.
 * A save made inside a transaction its caller opened (`madeInCallersTransaction`) keeps its own
 * answer, and neither the read right nor a read is asked: the code that opened the transaction works
 * on with what it wrote there, which a read on another connection can't see before the commit.
 *
 * @module domains/versions/answer-as-read
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { errorFromServiceEnvelope } from "../../errors/from-service-envelope";
import type { AdvisoryNotice } from "../../hooks/side-effect-warnings";

/** How far a caller's read right reaches: every document, some of them, or none. */
export type ReadReachOfCaller = "every" | "some" | "none";

/** What the saves of one call, made as one caller in one collection, share of their answers. */
export interface AnswersTogether {
  /** How far the caller's read right reaches, asked once for them all. */
  reach?: Promise<ReadReachOfCaller>;
  /** Whether a save's answer is its caller's own read in place of what it stored. */
  asRead?: boolean;
  /** Set by a call that takes the id alone from each answer, for which nothing is read. */
  idsAlone?: boolean;
}

/**
 * Whether a save was made inside a transaction its caller opened, asked once the save's own has
 * ended: whichever is still open in the calling flow is then the caller's. `within` says whose it is
 * where the save is asked inside one: the `caller`'s, handed to the save, or a `dry run`'s own.
 */
export function madeInCallersTransaction(
  adapter: Pick<DrizzleAdapter, "transactionOpenInFlow">,
  within?: "caller" | "dry run"
): boolean {
  return within === undefined
    ? adapter.transactionOpenInFlow()
    : within === "caller";
}

/** The caller's own read of the document just saved. */
export interface OwnRead {
  /** The document's id, as the save knows it. */
  id: unknown;
  /** Whether the save was made inside its caller's transaction (`madeInCallersTransaction`). */
  inCallersTransaction: boolean;
  /**
   * How far the caller's read right reaches, asked of the read gate, never of the route. Throws
   * where it could not be asked, as `read` does where the document could not be read.
   */
  reach: () => Promise<ReadReachOfCaller>;
  /** The document as the caller reads it, or undefined where that read answers none. */
  read: () => Promise<Record<string, unknown> | undefined>;
  /** Told of a read that failed. */
  failed: (error: unknown) => void;
  /** What this save's answer shares with those of the same call, where it is one of several. */
  together?: AnswersTogether;
}

/**
 * The document to answer in place of the one the save would answer with, or undefined where that one
 * stands: where the caller's read shows it, and inside the caller's transaction.
 */
export async function answerAsRead(
  own: OwnRead
): Promise<Record<string, unknown> | undefined> {
  if (own.together?.idsAlone) return { id: own.id };
  if (own.inCallersTransaction) return undefined;
  try {
    const reach = await (own.together
      ? reachOnce(own.together, own.reach)
      : own.reach());
    if (reach === "every") return undefined;
    const read = reach === "some" ? await own.read() : undefined;
    return read ?? { id: own.id };
  } catch (error) {
    own.failed(error);
    return { id: own.id };
  }
}

/** One answer for the saves of a call; a question that failed is forgotten, so the next save asks. */
function reachOnce(
  together: AnswersTogether,
  ask: OwnRead["reach"]
): Promise<ReadReachOfCaller> {
  together.reach ??= ask().catch((error: unknown) => {
    together.reach = undefined;
    throw error;
  });
  return together.reach;
}

/** The statuses a read answers with, as opposed to those of one that did not run. */
const ANSWERS: ReadonlySet<number> = new Set([401, 403, 404]);

/**
 * Throws the failure a service answered a read with, where it is one: a refusal and a missing
 * document are answers.
 */
export function throwIfNotAnswered(
  result: Parameters<typeof errorFromServiceEnvelope>[0] & {
    statusCode: number;
  }
): void {
  if (ANSWERS.has(result.statusCode)) return;
  throw errorFromServiceEnvelope(result, { reason: "answer-as-read-failed" });
}

/** The code of the notice beside an answer that shows no change waiting to be published. */
const WAITING_CHANGES_NOT_SHOWN = "WAITING_CHANGES_NOT_SHOWN";

/**
 * What a caller answered with their own read is told where the collection or Single keeps changes
 * waiting: that the save is kept, and that this answer shows no such change. Said after every one
 * of their saves in the same words, whether it went live or waits, so it tells nothing of what is
 * held. `entryId` names the entry of a save of one; a save of several says so.
 */
export function waitingChangesNotShown(
  collection: string,
  saved: { entryId: string } | "several" | "single"
): AdvisoryNotice {
  return {
    phase: "waiting-changes",
    collection,
    code: WAITING_CHANGES_NOT_SHOWN,
    message:
      saved === "several"
        ? "Your changes are saved. Changes that wait to be published aren't shown to you here."
        : "Your change is saved. A change that waits to be published isn't shown to you here.",
    ...(typeof saved === "object" ? { entryId: saved.entryId } : {}),
  };
}
