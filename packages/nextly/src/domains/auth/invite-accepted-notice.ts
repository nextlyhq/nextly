/**
 * "Invite accepted": the For-you item the person who sent an invite gets when
 * the invited person accepts it.
 *
 * Addressed to the inviter alone, and shown only while they may read the users
 * list (its audience): an inviter who loses that permission stops seeing it,
 * and sees it again if it returns. In the app by default, never emailed unless
 * the person turns its email on.
 *
 * The item keeps no name. The new account is named when the item is shown,
 * from the account as it is then, so an erased account leaves no name on the
 * inviter's item, and an account deleted since is said to be gone. Recorded by
 * the acceptance (`AuthService.acceptInvite`).
 *
 * @module domains/auth/invite-accepted-notice
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { container } from "../../di/container";
import { noticeReader } from "../../services/lib/document-notices";
import {
  defineNoticeKind,
  registeredNoticeKind,
  type NoticeToJudge,
} from "../notices/notice-kinds";
import type { NoticesService } from "../notices/notices-service";

/** What an accepted invite's item keeps: nothing beyond its subject, the new account. */
const inviteAcceptedData = z.object({
  /**
   * The new account's name, or its email address where it has none, filled in
   * when the item is shown; never stored.
   */
  name: z.string().optional(),
});

export type InviteAcceptedData = z.infer<typeof inviteAcceptedData>;

/** The accounts among `ids` that still exist, with what names each now. */
async function accountsNamed(
  ids: readonly string[]
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const adapter = container.get<DrizzleAdapter>("adapter");
  const rows = await adapter.select<{
    id: string;
    name: string | null;
    email: string;
  }>("users", {
    columns: ["id", "name", "email"],
    where: { and: [{ column: "id", op: "IN", value: wanted }] },
  });
  return new Map(
    rows.map(row => [String(row.id), row.name?.trim() || row.email])
  );
}

/**
 * The items among `notices` whose new account still exists, each with the
 * account named as it is now. None for a reader whose own account is gone or
 * deactivated.
 */
async function namedAcceptances(
  userId: string,
  notices: readonly NoticeToJudge<InviteAcceptedData>[]
): Promise<Map<string, InviteAcceptedData>> {
  if ((await noticeReader(userId)) === null) return new Map();
  const names = await accountsNamed(notices.map(notice => notice.subjectId));
  return new Map(
    notices.flatMap(notice => {
      const name = names.get(notice.subjectId);
      return name === undefined ? [] : [[notice.id, { name }] as const];
    })
  );
}

/** Each new account's page in the admin, while the account exists. */
async function userPages(
  subjectIds: readonly string[]
): Promise<Map<string, string>> {
  const existing = await accountsNamed(subjectIds);
  return new Map(
    [...existing.keys()].map(id => [id, `/admin/users/edit/${id}`])
  );
}

export const INVITE_ACCEPTED_NOTICE = defineNoticeKind<InviteAcceptedData>({
  key: "auth.invite-accepted",
  // What someone did that involves the reader: listed in For you.
  intent: "activity",
  label: "Invite accepted",
  subjectType: "user",
  // Only an inviter who may read the users list is told who joined.
  audience: { action: "read", resource: "users" },
  // In the app; its email is off until the person turns it on.
  channels: { inApp: true, email: false, emailTiming: "ifUnread" },
  data: inviteAcceptedData,
  render: data => ({
    title: `${data.name ?? "Someone"} accepted your invite`,
  }),
  link: userPages,
  readable: namedAcceptances,
  goneText: "The account has since been deleted.",
});

/**
 * The notices service, where an acceptance can be told: the service
 * registered, this kind registered, and the notices table there. Asked on the
 * pool, before anything is written. Null where nobody can be told, and the
 * acceptance goes ahead without it.
 */
export async function inviteAcceptedNotices(): Promise<NoticesService | null> {
  if (!container.has("noticesService")) return null;
  if (
    registeredNoticeKind(INVITE_ACCEPTED_NOTICE.key) !== INVITE_ACCEPTED_NOTICE
  ) {
    return null;
  }
  const service = container.get<NoticesService>("noticesService");
  return (await service.ready()) ? service : null;
}

/** One accepted invite: the invite row, the account it was for, and who sent it. */
export interface AcceptedInvite {
  inviteId: number;
  userId: string;
  invitedBy: string;
}

/**
 * Tell the person who sent `invite` that it was accepted, when their account
 * still exists: an item is a person's, and the inviter may have been deleted
 * since. The invite's row is the occurrence, so one acceptance is one item,
 * however often this runs. The new account is the actor: an inviter who
 * accepts their own invite is not told of it.
 *
 * Written on the pool once the acceptance has committed, never inside its
 * transaction, which is Drizzle's own and cannot carry the notices write.
 */
export async function tellInviter(
  adapter: Pick<DrizzleAdapter, "select">,
  notices: NoticesService,
  invite: AcceptedInvite
): Promise<void> {
  const inviter = await adapter.select<{ id: string }>("users", {
    columns: ["id"],
    where: { and: [{ column: "id", op: "=", value: invite.invitedBy }] },
    limit: 1,
  });
  if (inviter.length === 0) return;
  await notices.record({
    kind: INVITE_ACCEPTED_NOTICE,
    userId: invite.invitedBy,
    subjectId: invite.userId,
    occurrence: String(invite.inviteId),
    data: {},
    actor: invite.userId,
  });
}
