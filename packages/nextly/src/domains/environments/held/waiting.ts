/**
 * What waits while a site is held, counted by kind: core's held emails and
 * held webhook deliveries, then the held bulk and scheduled sends and each
 * kind of side effect a plugin holds itself (`bulk-sends/waiting`), named by
 * their declarers' words. Each count is of what its own store keeps held, so
 * the banner and System health count what is held and nothing else.
 *
 * @module domains/environments/held/waiting
 * @experimental
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { count, eq } from "drizzle-orm";

import { loadedDialect } from "../../../database/dialect-tables";
import { getService } from "../../../di/service-access";
import { countHeldQueuedEmails } from "../../email/queued-send";
import { declaredWaiting, type DeclaredWaiting } from "../bulk-sends/waiting";

import { HELD_STATE } from "./gate";

/** A kind of send held mode keeps unsent. @experimental */
export type HeldKind = "email" | "webhook-delivery";

/**
 * How many of one kind wait, held: one of core's own kinds, or one its
 * declarer names (`words`). @experimental
 */
export type HeldWaiting = { kind: HeldKind; count: number } | DeclaredWaiting;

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
 * How many of each kind wait, held: every one of core's kinds, a kind with
 * none held among them, then each declared kind with any.
 *
 * @experimental
 */
export async function countHeldWaiting(
  adapter: DrizzleAdapter
): Promise<HeldWaiting[]> {
  const [own, declared] = await Promise.all([
    Promise.all(
      HELD_KINDS.map(async ({ kind, count: of }) => ({
        kind,
        count: await of(adapter),
      }))
    ),
    declaredWaiting({
      meta: getService("metaService"),
      logger: getService("logger"),
    }),
  ]);
  return [...own, ...declared];
}
