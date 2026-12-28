/**
 * The record of the connections people made with AI apps, in
 * `mcp__connections`.
 *
 * Core holds a connection's pass and is the one that refuses it. The record is
 * what a person or a site owner reads and ends connections by, so it errs one
 * way only: a connection is recorded before its pass is made and marked ended
 * after its pass has ended. One that failed part way is still listed as
 * standing, and ending it again finishes it; none stands unlisted.
 *
 * @module connections/recorder
 */
import type { PluginContext, PluginRouteContext } from "@nextlyhq/plugin-sdk";
import {
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  or,
} from "@nextlyhq/plugin-sdk/db";

import { allOf, clientKeyOf } from "../oauth/registry";
import type { ConnectionRecorder } from "../oauth/sign-in/parts";
import { blockedApps, connections } from "../schema/tables";

type Condition = ReturnType<typeof eq>;
type SQLWrapper = Extract<Parameters<typeof inArray>[1], { getSQL(): unknown }>;

/** The connections `which` names that still stand: not ended, by us or by time. */
function standing(ctx: PluginRouteContext, ...which: Condition[]) {
  const table = ctx.db.table(connections);
  const inTime = or(isNull(table.endsAt), gt(table.endsAt, new Date()));
  return ctx.db
    .select(connections)
    .where(
      allOf(
        isNull(table.endedAt),
        ...which,
        ...(inTime === undefined ? [] : [inTime])
      )
    )
    .all();
}

/** No connection outlasts this, as core ends each 90 days after its consent. */
const LONGEST_MS = 90 * 24 * 60 * 60_000;

/** The part of `ctx.db`'s query builder used here, as it is called. */
interface Builder {
  select(fields: Record<string, unknown>): { from(source: unknown): Query };
}
interface Query extends SQLWrapper {
  where(condition: Condition): Query;
  groupBy(...columns: unknown[]): Query & Promise<unknown[]>;
  as(alias: string): Record<string, unknown>;
}

/** What `ctx.db` itself has no words for: a count per group, a query in another. */
const builderOf = (db: PluginContext["db"]) => db.raw as unknown as Builder;

/**
 * The client keys of every app with a connection that may still stand at
 * `now`, as a query to put in another one's condition. A connection never
 * noted as picked up may have been, so it counts for as long as any can last.
 */
export function clientsInUse(db: PluginContext["db"], now: Date): SQLWrapper {
  const table = db.table(connections);
  const lasting = or(
    gt(table.endsAt, now),
    allOf(
      isNull(table.endsAt),
      gt(table.createdAt, new Date(now.getTime() - LONGEST_MS))
    )
  );
  return builderOf(db)
    .select({ key: table.clientKey })
    .from(table)
    .where(
      allOf(isNull(table.endedAt), ...(lasting === undefined ? [] : [lasting]))
    );
}

/** Keeps the record of connections in the plugin's own table. */
export const connectionRecorder: ConnectionRecorder = {
  async record(ctx, { connectionId, userId, app, ceiling, resource }) {
    await ctx.db.insert(connections, {
      connectionId,
      userId,
      clientId: app.clientId,
      clientKey: clientKeyOf(app.clientId),
      appName: app.name,
      appHost: app.host,
      detailsHash: app.detailsHash,
      level: ceiling.level,
      collections: JSON.stringify(ceiling.collections),
      resource,
      createdAt: new Date(),
    });
  },

  async othersOf(ctx, connectionId) {
    const table = ctx.db.table(connections);
    const own = await ctx.db
      .select(connections)
      .where(eq(table.connectionId, connectionId))
      .first();
    // Ended since it was recorded, or gone with the person's account.
    if (own === null || own.endedAt !== null) return null;
    const all = await standing(
      ctx,
      eq(table.userId, own.userId),
      eq(table.clientKey, own.clientKey)
    );
    return {
      earlier: all.filter(row => row.id < own.id).map(row => row.connectionId),
      later: all.some(row => row.id > own.id),
    };
  },

  async pickedUp(ctx, connectionId, endsAt) {
    const table = ctx.db.table(connections);
    await ctx.db
      .update(connections, { pickedUpAt: new Date(), endsAt })
      .where(
        allOf(eq(table.connectionId, connectionId), isNull(table.pickedUpAt))
      );
  },

  async ended(ctx, connectionId, blockId) {
    const table = ctx.db.table(connections);
    await ctx.db
      .update(connections, {
        endedAt: new Date(),
        endedByBlock: blockId ?? null,
      })
      .where(
        allOf(eq(table.connectionId, connectionId), isNull(table.endedAt))
      );
  },

  async lastShown(ctx, userId, clientId) {
    const table = ctx.db.table(connections);
    return ctx.db
      .select(connections)
      .where(
        allOf(
          eq(table.userId, userId),
          eq(table.clientKey, clientKeyOf(clientId))
        )
      )
      .orderBy(desc(table.id))
      .first();
  },

  async discard(ctx, connectionId) {
    const table = ctx.db.table(connections);
    await ctx.db
      .delete(connections)
      .where(eq(table.connectionId, connectionId));
  },

  async connectionsOf(ctx, clientId) {
    const table = ctx.db.table(connections);
    const rows = await standing(
      ctx,
      eq(table.clientKey, clientKeyOf(clientId))
    );
    return rows.map(row => row.connectionId);
  },

  async connectionsUnder(ctx, blockId) {
    const block = ctx.db.table(blockedApps);
    const blocked = builderOf(ctx.db)
      .select({ key: block.clientKey })
      .from(block)
      .where(eq(block.id, blockId));
    const rows = await standing(
      ctx,
      inArray(ctx.db.table(connections).clientKey, blocked)
    );
    return rows.map(row => row.connectionId);
  },
};

/**
 * How many different people each of these blocks disconnected: counted by the
 * database, in one statement for all of them, from the connections that name
 * the block. A block that disconnected nobody has no entry. A person whose
 * account is deleted isn't counted any more, since their connections go with
 * it.
 */
export async function peopleDisconnected(
  db: PluginContext["db"],
  blockIds: readonly string[]
): Promise<ReadonlyMap<string, number>> {
  if (blockIds.length === 0) return new Map();
  const table = db.table(connections);
  const raw = builderOf(db);
  const people = raw
    .select({ block: table.endedByBlock, person: table.userId })
    .from(table)
    .where(inArray(table.endedByBlock, [...blockIds]))
    .groupBy(table.endedByBlock, table.userId)
    .as("people");
  const rows = (await raw
    .select({ block: people.block, people: count() })
    .from(people)
    .groupBy(people.block)) as { block: string; people: unknown }[];
  // PostgreSQL answers a count as text.
  return new Map(rows.map(row => [row.block, Number(row.people)]));
}
