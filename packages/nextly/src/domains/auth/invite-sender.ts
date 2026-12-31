/**
 * Who sent an invite, kept with it (`user_invite_tokens.invited_by`) so they
 * can be told when it is accepted.
 *
 * The column arrives with the upgrade's schema step. Minting an invite needs
 * that step, as every insert into the table names every column the schema
 * declares; accepting one must not. An invite sent before the upgrade, accepted
 * on the new code before the schema step has run, is accepted exactly as
 * before: its sender is read on its own, apart from the token's lookup, and a
 * missing column reads as nobody to tell.
 *
 * @module domains/auth/invite-sender
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { missingSchemaObject } from "../../database/missing-column";

const INVITES_TABLE = "user_invite_tokens";

/** Whether `error` says the sender column is not there yet. */
function senderColumnMissing(error: unknown): boolean {
  return missingSchemaObject(error)?.object === "column";
}

/**
 * The person who sent the invite `inviteId`, or null: none was kept (the
 * app's own code, an invite minted before the sender was kept), or the column
 * is not there yet.
 */
export async function senderOfInvite(
  adapter: Pick<DrizzleAdapter, "select">,
  inviteId: number
): Promise<string | null> {
  let rows: Array<{ invitedBy: unknown }>;
  try {
    rows = await adapter.select<{ invitedBy: unknown }>(INVITES_TABLE, {
      columns: ["invitedBy"],
      where: { and: [{ column: "id", op: "=", value: inviteId }] },
      limit: 1,
    });
  } catch (error) {
    if (senderColumnMissing(error)) return null;
    throw error;
  }
  const sender = rows[0]?.invitedBy;
  return typeof sender === "string" && sender !== "" ? sender : null;
}
