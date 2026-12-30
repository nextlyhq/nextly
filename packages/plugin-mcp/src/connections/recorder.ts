/**
 * The record of which person connected which AI app, in `mcp__connections`.
 *
 * Core holds a connection's pass, and this record decides whether it may be
 * used: a connection marked ended here is over at every address of the site,
 * whichever one it was made or ended at. Core ends a pass only for the address
 * that issued it, so a preview site on the same database could otherwise go on
 * serving an app the site has blocked. The token endpoint asks the record each
 * time an app renews (`oauth/sign-in/token.ts`), and the endpoint asks it
 * before every call ({@link connectionRecorder}`.stands`). So a connection is marked
 * ended first, in one statement for all it is about, and its passes are ended
 * after it.
 *
 * A connection is recorded before its pass is made, so none stands unlisted.
 *
 * @module connections/recorder
 */
import type { PluginContext, PluginRouteContext } from "@nextlyhq/plugin-sdk";
import {
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  or,
} from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";

import { allOf, clientKeyOf } from "../oauth/registry";
import type {
  ConnectionRecorder,
  ConnectionsToEnd,
} from "../oauth/sign-in/parts";
import { blockedApps, connections } from "../schema/tables";

type Condition = ReturnType<typeof eq>;
type SQLWrapper = Extract<Parameters<typeof inArray>[1], { getSQL(): unknown }>;
type Db = PluginContext["db"];

/** Either condition, as one. */
function anyOf(first: Condition, second: Condition): Condition {
  return or(first, second) ?? first;
}

/** Not ended at `now`: not by us, nor by the time its pass has. */
function standingAt(db: Db, now: Date): Condition {
  const table = db.table(connections);
  return allOf(
    isNull(table.endedAt),
    anyOf(isNull(table.endsAt), gt(table.endsAt, now)),
    anyOf(isNull(table.unusedEndsAt), gt(table.unusedEndsAt, now))
  );
}

/** How long the code of a connection just allowed can be exchanged. */
export const CODE_LIFETIME_MS: number = 10 * 60_000;

/**
 * The connections that count for people, at `now`: those that stand, but for
 * one that was allowed and never picked up once its code is over. The one rule
 * for whoever shows or counts connections.
 */
export function countingAt(db: Db, now: Date): Condition {
  const table = db.table(connections);
  return allOf(
    standingAt(db, now),
    anyOf(
      isNotNull(table.pickedUpAt),
      gt(table.createdAt, new Date(now.getTime() - CODE_LIFETIME_MS))
    )
  );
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
const builderOf = (db: Db) => db.raw as unknown as Builder;

/**
 * The client keys of every app with a connection that may still stand at
 * `now`, as a query to put in another one's condition. A connection never
 * noted as picked up may have been, so it counts for as long as any can last.
 */
export function clientsInUse(db: Db, now: Date): SQLWrapper {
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

/**
 * The connections `which` names. Those of a block are read off the block in
 * the same statement, so once it is lifted they are none: whoever read the
 * block a while ago ends nothing made since.
 */
function named(db: Db, which: ConnectionsToEnd): Condition {
  const { clientKey } = db.table(connections);
  if ("clientId" in which) return eq(clientKey, clientKeyOf(which.clientId));
  const block = db.table(blockedApps);
  return inArray(
    clientKey,
    builderOf(db)
      .select({ key: block.clientKey })
      .from(block)
      .where(eq(block.id, which.blockId))
  );
}

/**
 * How many passes are ended at core in the request that ends their
 * connections. The rest are over all the same: each is refused when it is next
 * used, and ends unused otherwise.
 */
const PASSES_AT_ONCE = 100;

/** The most connections one person may have to one app. */
export const MOST_PER_APP = 10;

/** When a connection was last renewed, or made where it never was. */
const lastRenewed = (row: InferRow<typeof connections>): number =>
  (row.renewedAt ?? row.createdAt).getTime();

/** Keeps the record of connections in the plugin's own table. */
export const connectionRecorder: ConnectionRecorder = {
  async record(
    ctx,
    { connectionId, userId, app, ceiling, resource, onThisComputer }
  ) {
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
      onThisComputer,
      createdAt: new Date(),
    });
  },

  async stands(ctx, connectionId) {
    const row = await rowOf(ctx, connectionId);
    return row !== null && row.endedAt === null;
  },

  async renewed(ctx, connectionId, { passEndsAt, unusedEndsAt }) {
    const row = await rowOf(ctx, connectionId);
    if (row === null || row.endedAt !== null) return "ended";
    const now = new Date();
    const table = ctx.db.table(connections);
    const changed = await ctx.db
      .update(connections, {
        pickedUpAt: row.pickedUpAt ?? now,
        renewedAt: now,
        endsAt: passEndsAt,
        unusedEndsAt,
      })
      .where(
        allOf(eq(table.connectionId, connectionId), isNull(table.endedAt))
      );
    // No row changed: it was ended since it was read, or a database that
    // counts only rows whose values differ was given the same ones again.
    if (
      changed === 0 &&
      !(await connectionRecorder.stands(ctx, connectionId))
    ) {
      return "ended";
    }
    return row.pickedUpAt === null ? "first" : "again";
  },

  async ended(ctx, connectionId, because) {
    const table = ctx.db.table(connections);
    const changed = await ctx.db
      .update(connections, { endedAt: new Date(), endedBecause: because })
      .where(
        allOf(eq(table.connectionId, connectionId), isNull(table.endedAt))
      );
    return changed > 0;
  },

  async endAll(ctx, which) {
    const { db } = ctx;
    const now = new Date();
    const theirs = named(db, which);
    const passes = await db
      .select(connections)
      .where(allOf(theirs, standingAt(db, now)))
      .orderBy(asc(db.table(connections).id))
      .limit(PASSES_AT_ONCE)
      .all();
    if ("blockId" in which) {
      // Named by the block only where someone lost a connection by it.
      await db
        .update(connections, {
          endedAt: now,
          endedBecause: "blocked",
          endedByBlock: which.blockId,
        })
        .where(allOf(theirs, countingAt(db, now)));
    }
    await db
      .update(connections, {
        endedAt: now,
        endedBecause: "blockId" in which ? "blocked" : "removed",
      })
      .where(allOf(theirs, isNull(db.table(connections).endedAt)));
    return passes.map(row => row.connectionId);
  },

  async endBeyondMost(ctx, connectionId) {
    const own = await rowOf(ctx, connectionId);
    if (own === null) return [];
    const table = ctx.db.table(connections);
    const held = await ctx.db
      .select(connections)
      .where(
        allOf(
          eq(table.userId, own.userId),
          eq(table.clientKey, own.clientKey),
          isNotNull(table.pickedUpAt),
          standingAt(ctx.db, new Date())
        )
      )
      .all();
    const longestUnused = held
      .filter(row => row.id !== own.id)
      .sort((a, b) => lastRenewed(a) - lastRenewed(b) || a.id - b.id);
    const over = longestUnused.slice(
      0,
      Math.max(0, held.length - MOST_PER_APP)
    );
    const ended = [];
    for (const row of over) {
      const { connectionId: id, userId } = row;
      try {
        // Whoever ends it first, of two at the same moment, answers for it.
        if (await connectionRecorder.ended(ctx, id, "replaced")) {
          ended.push({ connectionId: id, userId });
        }
      } catch (error) {
        // It is still over the most, so the next pick-up ends it. The caller
        // hears of the others, which are ended.
        ctx.logger.error("An AI app's connection over the most still stands", {
          reason: "mcp-connection-not-replaced",
          connectionId: id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return ended;
  },

  lastShown(ctx, userId, clientId) {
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
};

/**
 * The host that published the details of the app a connection is for, which was
 * checked when it signed in; null for an app added by hand, and for none.
 */
export async function appHostOf(
  ctx: PluginContext,
  connectionId: string
): Promise<string | null> {
  return (await rowOf(ctx, connectionId))?.appHost ?? null;
}

/** The row of a connection, ended or not; null for none. */
function rowOf(ctx: PluginContext, connectionId: string) {
  const table = ctx.db.table(connections);
  return ctx.db
    .select(connections)
    .where(eq(table.connectionId, connectionId))
    .first();
}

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
