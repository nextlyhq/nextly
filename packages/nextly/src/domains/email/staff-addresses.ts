/**
 * The addresses core's own emails to staff are sent to: the active accounts
 * among some people, with an address each. Shared by every email core sends
 * to the people an alert or a switch-off names, so each reads them one way.
 *
 * @module domains/email/staff-addresses
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { superAdmins } from "../auth/api-key-expiry-alerts";

/** Ids per statement: SQLite's lowest per-statement parameter limit is 999. */
const ID_CHUNK = 500;

/**
 * The active accounts among `ids`, with their address, read a statement
 * per 500. A deactivated account, or one with no address, is left out.
 */
export async function activeStaffAddresses(
  db: Pick<DrizzleAdapter, "select">,
  ids: readonly string[]
): Promise<Array<{ id: string; email: string }>> {
  const found: Array<{ id: string; email: string }> = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) {
    const rows = await db.select<{ id: unknown; email: unknown }>("users", {
      columns: ["id", "email"],
      where: {
        and: [
          { column: "id", op: "IN", value: ids.slice(at, at + ID_CHUNK) },
          { column: "isActive", op: "=", value: true },
        ],
      },
    });
    for (const row of rows) {
      if (typeof row.email === "string" && row.email !== "") {
        found.push({ id: String(row.id), email: row.email });
      }
    }
  }
  return found;
}

/**
 * The site's owners, as every email core sends to them reads them: each
 * active super admin (`superAdmins`) with an address (`activeStaffAddresses`).
 * The one answer to "who are the owners, and where do they get email", shared
 * by core's own owners' email about AI access and a plugin's email to the
 * owners, so the two can never reach different people.
 */
export async function ownerAddresses(
  adapter: DrizzleAdapter
): Promise<Array<{ id: string; email: string }>> {
  return activeStaffAddresses(adapter, await superAdmins(adapter));
}
