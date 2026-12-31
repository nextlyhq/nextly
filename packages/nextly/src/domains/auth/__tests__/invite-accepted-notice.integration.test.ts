/**
 * An accepted invite gives the person who sent it a For-you item, on every
 * dialect: one item, linked to the new account's page, naming the account as
 * it is now.
 *
 * The sender is kept with the invite when it is minted: a person, or for an
 * API key the person who made the key. An invite minted without one (the
 * app's own code, or before the sender was kept) tells nobody, nor does one
 * whose sender has been deleted since, or one a person sent themselves. A
 * sender who may not read the users list is not shown it. The item is written
 * once the acceptance has committed; a failure to write it is logged and
 * loses only the item, never the acceptance.
 *
 * Items are read back through the notices service's own list, the one the
 * Inbox reads.
 */
process.env.NEXTLY_SECRET =
  process.env.NEXTLY_SECRET ??
  "test-secret-must-be-at-least-32-characters-long!!";

import { afterEach, describe, expect, it, vi } from "vitest";

import { container } from "../../../di/container";
import {
  createTestNextly,
  getConfiguredTestDialects,
  type TestDialect,
  type TestNextly,
} from "../../../plugins/test-nextly";
import type { RequestActor } from "../../../auth/request-actor";
import { NOTICES_TABLE } from "../../../schemas/notices/table-name";
import { ServiceContainer } from "../../../services/index";
import type { NoticesService } from "../../notices/notices-service";
import { person } from "../../workflows/__tests__/helpers/step-harness";
import type { AuthService } from "../services/auth-service";

/** An origin to read a path-only invite link against: the site has no address set. */
const SITE = "http://site.invalid";

const PASSWORD = "Str0ng!Passw0rd-for-tests";

let current: TestNextly | undefined;

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.destroy();
  current = undefined;
});

const app = (): TestNextly => {
  if (current === undefined) throw new Error("not booted");
  return current;
};

async function boot(dialect: TestDialect): Promise<TestNextly> {
  current = await createTestNextly({ dialect });
  expect(current.adapter.getCapabilities().dialect).toBe(dialect);
  return current;
}

const auth = (): AuthService =>
  app().getService("authService") as unknown as AuthService;

/** The service's logger, which it keeps to itself, for a test to watch. */
const loggerOf = (
  service: AuthService
): { warn: (...args: unknown[]) => void } =>
  (service as unknown as { logger: { warn: (...args: unknown[]) => void } })
    .logger;

/** Invite `name` as `actor` would, returning the new account's id and the link's token. */
async function invite(
  name: string,
  actor?: RequestActor
): Promise<{ userId: string; token: string }> {
  const created = await new ServiceContainer(
    app().adapter
  ).users.createLocalUser(
    { email: `${name.toLowerCase()}@example.test`, name },
    actor
  );
  const link = created.invite?.link;
  if (link === undefined) throw new Error("no invite was minted");
  const token = new URL(link, SITE).searchParams.get("token");
  if (token === null) throw new Error(`no token in ${link}`);
  return { userId: String(created.id), token };
}

/** Who the stored invite for `userId` names as its sender. */
async function senderOf(userId: string): Promise<unknown> {
  const [row] = await app().adapter.select<{ invitedBy: unknown }>(
    "user_invite_tokens",
    {
      columns: ["invitedBy"],
      where: { and: [{ column: "userId", op: "=", value: userId }] },
    }
  );
  return row?.invitedBy;
}

/** Whether the invite for `userId` has been spent. */
async function inviteUsed(userId: string): Promise<boolean> {
  const [row] = await app().adapter.select<{ usedAt: unknown }>(
    "user_invite_tokens",
    {
      columns: ["usedAt"],
      where: { and: [{ column: "userId", op: "=", value: userId }] },
    }
  );
  return row?.usedAt !== null && row?.usedAt !== undefined;
}

/** Whether the account `userId` has a password set. */
async function hasPassword(userId: string): Promise<boolean> {
  const [row] = await app().adapter.select<{ passwordHash: unknown }>("users", {
    columns: ["passwordHash"],
    where: { and: [{ column: "id", op: "=", value: userId }] },
  });
  return typeof row?.passwordHash === "string" && row.passwordHash !== "";
}

/** The person's Inbox, as the list shows it. */
async function inboxOf(userId: string) {
  return (
    await container.get<NoticesService>("noticesService").find({ userId })
  ).rows;
}

/** Every accepted-invite item stored, for anyone. */
async function storedAcceptances(): Promise<Array<{ userId: string }>> {
  return app().adapter.select<{ userId: string }>(NOTICES_TABLE, {
    columns: ["userId"],
    where: {
      and: [{ column: "kind", op: "=", value: "auth.invite-accepted" }],
    },
  });
}

/** An API key `id` made by `ownerId`, as a row of the keys table. */
async function apiKeyOf(id: string, ownerId: string): Promise<void> {
  const now = new Date();
  await app().adapter.insert("api_keys", {
    id,
    name: "Script",
    keyHash: `hash-${id}`,
    keyPrefix: "sk_test",
    tokenType: "full-access",
    userId: ownerId,
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
}

describe.each(getConfiguredTestDialects())(
  "an accepted invite's For-you item (%s)",
  dialect => {
    it("tells the person who sent it, once, linked to the new account", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      const { userId, token } = await invite("Lin", {
        type: "user",
        id: "sara",
      });
      expect(await senderOf(userId)).toBe("sara");

      await auth().acceptInvite(token, PASSWORD);

      const [shown, ...rest] = await inboxOf("sara");
      expect(rest).toEqual([]);
      expect(shown).toMatchObject({
        kind: "auth.invite-accepted",
        intent: "activity",
        title: "Lin accepted your invite",
        subject: { link: `/admin/users/edit/${userId}`, gone: false },
      });
      // The new person is told nothing of it.
      expect(await inboxOf(userId)).toEqual([]);
    });

    it("counts an API key's invite as its maker's", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      await apiKeyOf("key-sara", "sara");
      const { userId, token } = await invite("Lin", {
        type: "apiKey",
        id: "key-sara",
      });
      expect(await senderOf(userId)).toBe("sara");

      await auth().acceptInvite(token, PASSWORD);

      expect((await inboxOf("sara")).map(each => each.title)).toEqual([
        "Lin accepted your invite",
      ]);
    });

    it("tells nobody of an invite with no sender: the app's own, or one sent before senders were kept", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      const { userId, token } = await invite("Lin");
      expect(await senderOf(userId)).toBeNull();

      await auth().acceptInvite(token, PASSWORD);

      expect(await storedAcceptances()).toEqual([]);
    });

    it("does not show it to a sender who may not read the users list", async () => {
      await boot(dialect);
      await person(app(), "omar", []);
      const { token } = await invite("Lin", { type: "user", id: "omar" });

      await auth().acceptInvite(token, PASSWORD);

      // Recorded for Omar, and kept from him while he may not read users.
      expect(await storedAcceptances()).toEqual([{ userId: "omar" }]);
      expect(await inboxOf("omar")).toEqual([]);
    });

    it("tells nobody of an invite a person sent themselves", async () => {
      await boot(dialect);
      const { userId } = await invite("Lin");
      await person(app(), "sara", [["read", "users"]]);
      // Lin's invite minted again, naming Lin as its sender.
      const minted = await auth().generateInviteToken(userId, userId);

      await auth().acceptInvite(minted.token, PASSWORD);

      expect(await storedAcceptances()).toEqual([]);
    });

    it("tells nobody when the sender has been deleted since", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      const { token } = await invite("Lin", { type: "user", id: "sara" });
      await app().adapter.delete("users", {
        and: [{ column: "id", op: "=", value: "sara" }],
      });
      const warn = vi.spyOn(loggerOf(auth()), "warn");

      await auth().acceptInvite(token, PASSWORD);

      expect(await storedAcceptances()).toEqual([]);
      // Nobody to tell is not a failed write: nothing was attempted.
      expect(warn).not.toHaveBeenCalled();
    });

    it("accepts an invite before the schema step adds the sender, telling nobody", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      // An invite sent before the upgrade, accepted on the new code before its
      // schema step has run: the invites table has no sender column.
      const pending = await invite("Lin", { type: "user", id: "sara" });
      await app().adapter.executeQuery(
        "ALTER TABLE user_invite_tokens DROP COLUMN invited_by"
      );

      await expect(
        auth().acceptInvite(pending.token, PASSWORD)
      ).resolves.toEqual({ userId: pending.userId });

      expect(await inviteUsed(pending.userId)).toBe(true);
      expect(await hasPassword(pending.userId)).toBe(true);
      expect(await storedAcceptances()).toEqual([]);
    });

    it("keeps the acceptance when the item cannot be written, and logs it", async () => {
      await boot(dialect);
      await person(app(), "sara", [["read", "users"]]);
      const { userId, token } = await invite("Lin", {
        type: "user",
        id: "sara",
      });
      vi.spyOn(
        container.get<NoticesService>("noticesService"),
        "record"
      ).mockRejectedValue(new Error("notices are down"));
      const warn = vi.spyOn(loggerOf(auth()), "warn");

      await expect(auth().acceptInvite(token, PASSWORD)).resolves.toEqual({
        userId,
      });
      // The acceptance committed: the link is spent and the password set.
      expect(await inviteUsed(userId)).toBe(true);
      expect(await hasPassword(userId)).toBe(true);

      expect(warn).toHaveBeenCalledWith(
        "The inviter could not be told their invite was accepted",
        expect.objectContaining({
          event: "auth.invite_accepted.notice_failed",
          error: "notices are down",
        })
      );
      expect(await storedAcceptances()).toEqual([]);
    });
  }
);
