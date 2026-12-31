/**
 * The running site's approval requests, and what the server runs an
 * approved one with: its database, Inbox, credential store and data runs,
 * and the command door's own operation list, caller and rules.
 *
 * Built on each call from the site's services, so a reloaded site is the one
 * a request is held on and run against.
 *
 * @module api/approvals/live
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import {
  verifiedOf,
  type VerifiedCliCredential,
} from "../../auth/cli-credentials/service";
import { cliCredentialStore } from "../../auth/cli-credentials/store";
import { getService } from "../../di";
import { ApprovalRequests } from "../../domains/agent-access/approvals/approval-requests";
import { approvalLongRuns } from "../../domains/agent-access/approvals/approval-run-kind";
import type {
  ApprovedRunCaller,
  ApprovedRunDeps,
} from "../../domains/agent-access/approvals/run-approved";
import type { ApprovalRequestRow } from "../../domains/agent-access/approvals/types";
import type { PolicyEnvironment } from "../../domains/agent-access/policy/policy";
import { isApprovalPlace } from "../../domains/audit/attribution";
import { effectiveAIAccessLevel } from "../../domains/command-door/ai-access-setting";
import type { MetaService } from "../../domains/meta/services/meta-service";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationList } from "../../operations/list";
import type { OperationRunRecord } from "../../operations/long/runs";
import type { OperationRunCredential } from "../../operations/run/activity";
import type { CommandDoorCaller } from "../command-door/authenticate";
import {
  approvedRunApprovals,
  runCredentialOf,
  type CommandDoorActor,
} from "../command-door/run";
import type { CommandDoorSiteReads } from "../command-door/site-state";

/**
 * The approval requests kept in `adapter`'s database.
 *
 * @experimental
 */
export function approvalRequestsOn(
  adapter: DrizzleAdapter,
  runs?: () => {
    start: OperationRunRecord["start"];
    get: OperationRunRecord["get"];
    resume: OperationRunRecord["resume"];
    cancel: OperationRunRecord["cancel"];
  }
): ApprovalRequests {
  return new ApprovalRequests({
    db: adapter,
    notices: () => getService("noticesService"),
    credentials: cliCredentialStore(adapter),
    ...(runs === undefined ? {} : { longRuns: () => approvalLongRuns(runs) }),
    logger: getService("logger"),
  });
}

/**
 * What builds the runner's dependencies on a site: its database, how a caller
 * runs there, its operations, its AI access level, its environment and its
 * run record.
 *
 * @experimental
 */
export interface ApprovedRunSite {
  adapter: DrizzleAdapter;
  meta: Pick<MetaService, "getEntry">;
  operations: () => Promise<OperationList>;
  actorFor: (
    caller: CommandDoorCaller,
    approval?: OperationRunCredential["approval"]
  ) => Promise<CommandDoorActor>;
  siteState: Pick<CommandDoorSiteReads, "environment">;
  runs: () => OperationRunRecord;
}

/**
 * The credential a request was made with, as the door would have verified
 * it: read from its row, never from a token.
 */
async function credentialOf(
  adapter: DrizzleAdapter,
  request: ApprovalRequestRow
): Promise<VerifiedCliCredential> {
  const [row] = await cliCredentialStore(adapter).find([request.credentialId]);
  if (row === undefined) {
    throw NextlyError.notFound({
      logContext: { reason: "approval-caller-gone", id: request.id },
    });
  }
  // The same mapping the door uses, so a held request's caller carries every
  // field a verified credential has.
  return verifiedOf(row);
}

/**
 * The approval a request's run is made under, as its Activity rows name it:
 * the request, the person who approved it and where. None for a request with
 * no recorded approval, or one decided at a place no row records.
 */
function approvalOf(
  request: ApprovalRequestRow
): OperationRunCredential["approval"] {
  const { decidedBy, decidedVia } = request;
  if (decidedBy === null || !isApprovalPlace(decidedVia)) return undefined;
  return {
    requestId: request.id,
    approvedBy: decidedBy,
    via: decidedVia,
    decision: "approved",
  };
}

/**
 * The runner's dependencies on `site`, the door's own: its caller as the
 * door makes it, and the door's rules asked at the AI access level, lock and
 * environment read now.
 *
 * @experimental
 */
export function approvedRunDepsOn(site: ApprovedRunSite): ApprovedRunDeps {
  const requests = approvalRequestsOn(site.adapter, site.runs);
  return {
    requests,
    credentials: cliCredentialStore(site.adapter),
    operations: site.operations,
    runs: site.runs,
    longRuns: () => approvalLongRuns(site.runs),
    async callerFor(request): Promise<ApprovedRunCaller> {
      // The credential recorded on the request, whose standing its approval
      // recorded: the run acts as it, and its rows name the approval.
      const credential = await credentialOf(site.adapter, request);
      const caller: CommandDoorCaller = { kind: "cli", credential };
      const actor = await site.actorFor(caller, approvalOf(request));
      const { level, lockedBy } = await effectiveAIAccessLevel(site.meta);
      let environment: PolicyEnvironment;
      try {
        environment = await site.siteState.environment();
      } catch {
        environment = "unknown";
      }
      return {
        caller: actor.caller,
        site: actor.site,
        activity: actor.activity,
        // What a long operation's run is held to: the approval lets it start while the
        // credential that asked for it stands, and gives it no longer to run than that has.
        startedWith: runCredentialOf(caller),
        // The person's keys, made under this request's approval, for an item that hands one over.
        ...(actor.apiKeys === undefined ? {} : { apiKeys: actor.apiKeys }),
        // Only the plans this request's approval covers go ahead past the page.
        approval: approvedRunApprovals(
          actor.credential,
          { level, locked: lockedBy !== null },
          environment,
          request.items.map(item => item.fingerprint)
        ),
      };
    },
  };
}

/**
 * The runner's dependencies on the running site.
 *
 * @experimental
 */
export async function liveApprovedRunDeps(): Promise<ApprovedRunDeps> {
  const adapter = getService("adapter");
  const { siteActorFor, siteOperationList } = await import(
    "../command-door/site-actor"
  );
  const { commandDoorSiteReads } = await import("../command-door/site-state");
  return approvedRunDepsOn({
    adapter,
    meta: getService("metaService"),
    operations: siteOperationList,
    actorFor: siteActorFor(adapter),
    siteState: commandDoorSiteReads,
    runs: () => getService("dataRuns"),
  });
}
