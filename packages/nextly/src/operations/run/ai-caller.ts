/**
 * Who a run acts as, for an operation of the plugin that provides AI: the one
 * place a door decides which operations are handed it, and how a person's
 * identity is made for it.
 *
 * Kept apart from the run path, which asks a door for it, so a command that
 * works on this machine alone loads none of this.
 *
 * @module operations/run/ai-caller
 * @experimental
 */
import { madeByAuthentication } from "../../auth/authenticated-caller";
import { AI_CAPABILITY } from "../../domains/ai/ai-contract";
import type { RunCredential } from "../../domains/data/runs/run-credential";
import { databaseRunAs, type UsersReadDb } from "../../domains/jobs/job-run-as";
import { NextlyError } from "../../errors/nextly-error";
import { capabilityProvider } from "../../plugins/capabilities";
import type { PluginRouteIdentity } from "../../plugins/routes/route-types";
import { resolveRunAs } from "../../shared/lib/resolve-run-as";
import type { OperationAICaller, OperationSource } from "../definition";

/**
 * `made`, for an operation of the plugin this start recorded as AI's provider;
 * nothing for core's or any other plugin's, which has no AI run to make.
 */
export function onlyForAI(
  source: OperationSource,
  made: Pick<OperationAICaller, "identity" | "agent">
): Pick<OperationAICaller, "identity" | "agent"> | undefined {
  return source.kind === "plugin" &&
    source.name === capabilityProvider(AI_CAPABILITY)
    ? made
    : undefined;
}

/**
 * The person `userId` as they stand now, read from their row with their roles,
 * as a job made as them is: an access rule that reads a role finds it. Refused
 * for an account that is gone or no longer active. `credential` is what the
 * door resolved them from, which a job they start is held to.
 */
export async function personIdentity(
  db: UsersReadDb,
  userId: string,
  credential: RunCredential
): Promise<PluginRouteIdentity> {
  const person = await resolveRunAs(databaseRunAs(db), userId);
  if (!person.ok || person.user === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "operation-ai-caller-no-longer-stands" },
    });
  }
  return madeByAuthentication({ user: person.user }, credential);
}
