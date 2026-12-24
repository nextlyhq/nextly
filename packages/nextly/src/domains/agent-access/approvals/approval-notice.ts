/**
 * "Approval waiting": the For-you item a person gets when a run waits for
 * their approval on the approval page, so they learn of it even when they
 * can't see the agent's chat or terminal.
 *
 * Addressed to the person the request is for, and recorded with no actor:
 * the asker is often that person's own sign-in or their agent, and a person
 * is never told of their own act, so naming them as the actor would leave
 * the item unwritten. Taken out once the request ends (decided, withdrawn or
 * expired), by the request's own end (`./approval-requests`). In the app
 * only: a request lasts an hour, and the email the Inbox sends an hour after
 * an unread item would arrive once it had ended.
 *
 * @module domains/agent-access/approvals/approval-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { container } from "../../../di/container";
import { APPROVAL_REQUESTS_TABLE } from "../../../schemas/approval-requests/table-name";
import { defineNoticeKind } from "../../notices/notice-kinds";

// The page's path lives with the request's view, which every reader of a
// request's link shares.
import { approvalPagePath } from "./request-view";

const approvalWaitingData = z.object({
  /** The request's one line: "Purge 3 posts". */
  title: z.string(),
  /** The agent that asked, or null for the person's own sign-in. */
  agent: z.string().nullable(),
});

export type ApprovalWaitingData = z.infer<typeof approvalWaitingData>;

/** Each request's page, for the requests that still wait. */
async function waitingPages(
  subjectIds: readonly string[]
): Promise<Map<string, string>> {
  const wanted = [...new Set(subjectIds)];
  if (wanted.length === 0) return new Map();
  const adapter = container.get<DrizzleAdapter>("adapter");
  const rows = await adapter.select<{ id: string; endsAt: unknown }>(
    APPROVAL_REQUESTS_TABLE,
    {
      columns: ["id", "endsAt"],
      where: {
        and: [
          { column: "id", op: "IN", value: wanted },
          { column: "state", op: "=", value: "waiting" },
        ],
      },
    }
  );
  const now = Date.now();
  // A request whose hour is over is ended, whether or not that is written.
  return new Map(
    rows
      .filter(row => Number(row.endsAt) > now)
      .map(row => [String(row.id), approvalPagePath(String(row.id))])
  );
}

export const APPROVAL_WAITING_NOTICE = defineNoticeKind<ApprovalWaitingData>({
  key: "approvals.waiting",
  // Something that involves the reader and waits for them: listed in For you.
  intent: "activity",
  label: "Approval waiting",
  subjectType: "approval-request",
  channels: { inApp: true, email: "never" },
  data: approvalWaitingData,
  render: (data, { subjectGone }) => ({
    title: `Approval waiting: ${data.title}`,
    body: subjectGone
      ? "This request has ended."
      : `${data.agent === null ? "Your command-line sign-in" : `${data.agent}, for you,`} asked for it. Open the approval page to approve it or not.`,
  }),
  link: waitingPages,
});
