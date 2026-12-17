/**
 * Needs attention's item for email that isn't sending: a system problem that
 * counts the emails not sent, by the rule the "Email isn't sending" alert is
 * raised and fixed by (`readEmailSending`), for the alert's audience. Kept
 * apart from the rule so the queue's own code, which checks the rule after
 * each attempt, does not load the access checks this item needs.
 *
 * @module domains/email/email-sending-attention
 */

import {
  callerIsSuperAdmin,
  readAccessCaller,
} from "../../auth/entity-read-access";
import type { ReadCaller } from "../../services/dashboard/readable-resources";
import { holdsAudience } from "../notices/notice-audience";
import type { DigestReader } from "../widgets/attention/digest";

import {
  EMAIL_SENDING_AUDIENCE,
  installedSendingDeps,
  readEmailSending,
  UNSENT_EMAILS_COUNTED,
} from "./email-not-sending";

/**
 * Whether `caller` may see that email isn't sending: a person in the alert's
 * audience, or an API key acting for a super admin. A key is never answered
 * as the person who made it: its own grants decide, and only a super admin's
 * reach this.
 */
async function maySeeEmailSending(caller: ReadCaller): Promise<boolean> {
  const access = readAccessCaller(caller);
  if (access.authMethod === "api-key") return callerIsSuperAdmin(access);
  if (!access.userId) return false;
  return holdsAudience(access.userId, EMAIL_SENDING_AUDIENCE);
}

/**
 * Needs attention's item for email that isn't sending: a system problem,
 * critical, counting the emails not sent, for the alert's audience. It reads
 * {@link readEmailSending}, the rule the alert is raised and fixed by.
 */
export function emailSendingReaders(caller: ReadCaller): DigestReader[] {
  let allowed: Promise<boolean> | undefined;
  return [
    {
      id: "core/email-not-sending",
      kind: "system",
      label: "Email isn't sending",
      reason: "These emails haven't been sent. Check the email settings.",
      severity: "critical",
      link: "settings/email/sending",
      owner: "core",
      visible: () => (allowed ??= maySeeEmailSending(caller)),
      read: async () => {
        const deps = installedSendingDeps();
        if (deps === null) return 0;
        const { notSending, unsent } = await readEmailSending(deps);
        if (!notSending) return 0;
        // An outage still open after its emails were cancelled or pruned:
        // at least the one that showed it was never sent, and the item is
        // listed as long as the alert is open.
        if (unsent === 0) return { count: 1, atLeast: true };
        return unsent > UNSENT_EMAILS_COUNTED
          ? { count: UNSENT_EMAILS_COUNTED, atLeast: true }
          : unsent;
      },
    },
  ];
}
