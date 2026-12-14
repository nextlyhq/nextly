/**
 * What waits while a site is held, counted by kind: core's held emails and
 * held webhook deliveries. Each count is of what its own table keeps held,
 * read in the database, so the banner and System health count what the
 * gates hold and nothing else. Another kind (newsletters, search pings, a
 * plugin's own) joins the list with its own count.
 *
 * @module domains/environments/held/waiting
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { count, eq } from "drizzle-orm";

import { loadedDialect } from "../../../database/dialect-tables";
import { countHeldQueuedEmails } from "../../email/queued-send";

import { HELD_STATE } from "./gate";

/** A kind of send held mode keeps unsent. @experimental */
export type HeldKind = "email" | "webhook-delivery";

/** How many of one kind wait, held. @experimental */
export interface HeldWaiting {
  kind: HeldKind;
  count: number;
}

/** The Drizzle surface the delivery count reads through. */
interface CountDb {
  select(fields: Record<string, unknown>): {
    from(table: unknown): {
      where(condition: unknown): { limit(n: number): PromiseLike<unknown[]> };
    };
  };
}

/** How many webhook deliveries are held, counted in the database. */
async function countHeldDeliveries(adapter: DrizzleAdapter): Promise<number> {
  const table = loadedDialect(adapter.getCapabilities().dialect).tables
    .nextlyWebhookDeliveries;
  const [row] = (await adapter
    .getDrizzle<CountDb>()
    .select({ count: count() })
    .from(table)
    .where(eq(table.status, HELD_STATE))
    .limit(1)) as Array<{ count: number | string }>;
  return Number(row?.count ?? 0);
}

/** Each kind held mode keeps, in the order the banner lists them. */
const HELD_KINDS: ReadonlyArray<{
  kind: HeldKind;
  count: (adapter: DrizzleAdapter) => Promise<number>;
}> = [
  { kind: "email", count: countHeldQueuedEmails },
  { kind: "webhook-delivery", count: countHeldDeliveries },
];

/**
 * How many of each kind wait, held, every kind listed, a kind with none
 * held among them.
 *
 * @experimental
 */
export async function countHeldWaiting(
  adapter: DrizzleAdapter
): Promise<HeldWaiting[]> {
  return Promise.all(
    HELD_KINDS.map(async ({ kind, count: of }) => ({
      kind,
      count: await of(adapter),
    }))
  );
}
