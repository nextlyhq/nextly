/**
 * The email for plugins' Inbox items: one job for every plugin's kinds, so a
 * plugin declares its channels and core sends what they say.
 *
 * A plugin's item is emailed an hour after it was recorded, if it is still
 * unread then (a kind's `ifUnread`, the one timing a plugin's kind may
 * declare): not once the person has read it, marked it Done or, for an alert,
 * seen it fixed. Whether its person may see it, and their own Email setting
 * for the kind, are asked as it is sent, as for core's notices. A kind that
 * can never be emailed (`email: "never"`) queues nothing.
 *
 * The message is the item's own text, rendered by its kind as the Inbox
 * shows it, then its link. Nothing of the plugin's runs but its kind's
 * `render` and `link`.
 *
 * @module domains/notices/plugin-notice-email
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";

import type { JobDefinition } from "../jobs/job-registry";

import {
  createNoticeEmailJob,
  enqueueNoticeEmail,
  noticeEmailMessage,
  type NoticeEmail,
  type NoticeEmailDeps,
  type NoticeEmailJobInput,
} from "./notice-email";
import {
  noticeKindPlugin,
  registeredNoticeKind,
  type NoticeKind,
} from "./notice-kinds";

/** The job that sends plugins' Inbox items by email. */
export const PLUGIN_NOTICE_EMAIL_JOB = "notices:plugin-email";

/** How long after an item its email waits for it to be read: an hour. */
export const PLUGIN_NOTICE_EMAIL_DELAY_MS = 60 * 60 * 1000;

const PLUGIN_NOTICE_EMAIL: NoticeEmail = {
  slug: PLUGIN_NOTICE_EMAIL_JOB,
  name: "plugin",
  whileUnread: true,
  message: (notice, subject) => {
    // Only a plugin's kind: the job is never queued for core's, and a key
    // that is core's by now (its plugin removed) is not this job's to send.
    if (noticeKindPlugin(notice.kind) === undefined) return null;
    const kind = registeredNoticeKind(notice.kind);
    if (kind === undefined) return null;
    const parsed = kind.data.safeParse(notice.data);
    if (!parsed.success) return null;
    return noticeEmailMessage({
      text: kind.render(parsed.data, { subjectGone: subject.subjectGone }),
      url: subject.url,
      linkLabel: "Open it in the admin",
    });
  },
};

/** The job, registered with core's other jobs. */
export function createPluginNoticeEmailJob(
  deps: () => NoticeEmailDeps
): JobDefinition<NoticeEmailJobInput> {
  return createNoticeEmailJob(PLUGIN_NOTICE_EMAIL, deps);
}

/**
 * Queue a newly recorded plugin item's email, in the item's own transaction
 * so the job exists only if the item does, to run an hour from `now`.
 */
export async function enqueuePluginNoticeEmail(
  tx: Pick<TransactionContext, "insert">,
  kind: Pick<NoticeKind<unknown>, "channels">,
  noticeId: string,
  now: Date
): Promise<void> {
  // A person may turn a kind's email on for themselves where its default is
  // off, so only a kind that can never be emailed queues nothing.
  if (kind.channels?.email === "never") return;
  await enqueueNoticeEmail(
    tx,
    PLUGIN_NOTICE_EMAIL_JOB,
    noticeId,
    now,
    new Date(now.getTime() + PLUGIN_NOTICE_EMAIL_DELAY_MS)
  );
}
