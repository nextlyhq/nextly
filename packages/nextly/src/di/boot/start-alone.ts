/**
 * A start belongs to no caller, however it is begun: by a request, by a script
 * inside `withTransactionBounds`, or by the server's own registration.
 *
 * @module di/boot/start-alone
 */
import { runDetachedFromRequest } from "../../auth/caller-scope";
import { outsideTransactionBounds } from "../../database/transaction-bounds";

/**
 * Run `start` outside the transaction bounds and the caller of whatever began
 * it, so what it leaves running for the life of the process, a plugin's timer
 * among it, is neither held to a first request's bounds nor to its API key.
 */
export function startAlone<T>(start: () => T): T {
  return runDetachedFromRequest(() => outsideTransactionBounds(start));
}
