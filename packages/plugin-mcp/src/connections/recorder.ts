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
import { NextlyError, type PluginRouteContext } from "@nextlyhq/plugin-sdk";
import { eq, gt, isNull, or } from "@nextlyhq/plugin-sdk/db";

import { allOf, clientKeyOf } from "../oauth/registry";
import type { ConnectionRecorder } from "../oauth/sign-in/parts";
import { connections } from "../schema/tables";

type Condition = ReturnType<typeof eq>;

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
      collections:
        ceiling.collections === undefined
          ? null
          : JSON.stringify(ceiling.collections),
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
    // Gone with the person's account, deleted since it was recorded.
    if (own === null) {
      throw NextlyError.internal({
        logContext: { reason: "mcp-connection-record-gone", connectionId },
      });
    }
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

  async ended(ctx, connectionId) {
    const table = ctx.db.table(connections);
    await ctx.db
      .update(connections, { endedAt: new Date() })
      .where(
        allOf(eq(table.connectionId, connectionId), isNull(table.endedAt))
      );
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
};
