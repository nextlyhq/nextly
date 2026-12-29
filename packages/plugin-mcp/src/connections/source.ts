/**
 * The AI apps people connected, for core's list "Connected apps and devices":
 * which connections stand, and an end to the ones core names.
 *
 * Core asks inside its own routes, once it has judged who may see and end
 * what, checks each answer, and records who ended what. So no access is
 * decided here and no log row written: an ask says one person's connections,
 * or everybody's.
 *
 * The record of connections decides (`./recorder.ts`), so an end is made
 * there first and holds at every address of the site: a renewal that comes
 * after it is given no tokens. The pass is ended at core after that.
 *
 * @module connections/source
 */
import type {
  ConnectionRow,
  PluginConnectionSource,
  PluginContext,
} from "@nextlyhq/plugin-sdk";
import { desc, eq, inArray } from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";
import { z } from "zod";

import { allOf } from "../oauth/registry";
import { LEVELS } from "../oauth/sign-in/ceiling";
import { endPass, type SignInServing } from "../oauth/sign-in/serving";
import { connections } from "../schema/tables";

import { CODE_LIFETIME_MS, countingAt } from "./recorder";

/** The one kind of connection there is. */
const APP = "app";

type Connection = InferRow<typeof connections>;

/** Which of the connections that stand an ask is about. */
interface Which {
  /** One person's, or everybody's. */
  readonly person: string | null;
  readonly ids?: readonly string[];
}

/** Some of the connections that stand, newest first, and how many there are. */
async function standing(
  { db }: PluginContext,
  { person, ids }: Which,
  { limit, offset }: { limit: number; offset: number }
): Promise<{ found: Connection[]; total: number }> {
  // None asked for: an empty list isn't valid SQL on every dialect.
  if (ids?.length === 0) return { found: [], total: 0 };
  const table = db.table(connections);
  const which = allOf(
    countingAt(db, new Date()),
    ...(person === null ? [] : [eq(table.userId, person)]),
    ...(ids === undefined ? [] : [inArray(table.connectionId, [...ids])])
  );
  const [found, total] = await Promise.all([
    db
      .select(connections)
      .where(which)
      .orderBy(desc(table.id))
      .limit(limit)
      .offset(offset)
      .all(),
    db.select(connections).where(which).count(),
  ]);
  if (ids === undefined) return { found, total };
  // MySQL takes two ids that differ in letter case alone for one.
  const asked = new Set(ids);
  const exact = found.filter(row => asked.has(row.connectionId));
  return { found: exact, total: total - (found.length - exact.length) };
}

const Level = z.enum(LEVELS);
const Collections = z.array(z.string());

/** `text` read as JSON, or undefined where it isn't. */
function json(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "") as unknown;
  } catch {
    return undefined;
  }
}

/**
 * What the person allowed. A record that can't be read shows the least there
 * is: no collection rather than all of them, which null would say.
 */
function allowed(row: Connection): ConnectionRow["may"] {
  const level = Level.safeParse(row.level);
  const collections = Collections.safeParse(json(row.collections));
  return level.success && collections.success
    ? { level: level.data, collections: collections.data }
    : { level: "read", collections: [] };
}

/** When a connection ends: with its pass, or, not picked up yet, its code. */
const endOf = (row: Connection): Date | null =>
  row.pickedUpAt === null
    ? new Date(row.createdAt.getTime() + CODE_LIFETIME_MS)
    : row.endsAt;

/** A connection as the list shows it. */
function rowOf(row: Connection): ConnectionRow {
  return {
    id: row.connectionId,
    kind: APP,
    person: row.userId,
    // Cleaned when the app was read, and shown on the consent page so.
    name: row.appName,
    // The host that published the app's details, which was checked. An app
    // added by hand has none, so its name is all there is, and not verified.
    address: row.appHost,
    may: allowed(row),
    madeAt: row.createdAt.toISOString(),
    // Its last renewal: an app in use renews every 15 minutes.
    lastUsedAt: row.renewedAt?.toISOString() ?? null,
    endsAt: endOf(row)?.toISOString() ?? null,
  };
}

/**
 * End these connections, and answer the ones this call ended. All are marked
 * ended first, and then their passes are ended. One that can't be marked keeps
 * none of the others from it, and none is marked any more once nobody waits
 * for the answer.
 */
async function endThese(
  ctx: PluginContext,
  serving: SignInServing,
  { ids, signal }: { ids: readonly string[]; signal: AbortSignal }
): Promise<string[]> {
  const ended: string[] = [];
  for (const connectionId of ids) {
    if (signal.aborted) break;
    try {
      const { recorder } = serving.parts;
      if (await recorder.ended(ctx, connectionId, "revoked")) {
        ended.push(connectionId);
      }
    } catch (error) {
      ctx.logger.error("An AI app's revoked connection still stands", {
        reason: "mcp-connection-not-revoked",
        connectionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  for (const connectionId of ended) await endPass(ctx, connectionId);
  return ended;
}

/** The connections people made with AI apps, as core lists and ends them. */
export function connectedAppsSource(
  serving: SignInServing
): PluginConnectionSource {
  return {
    name: "ai-apps",
    title: "Connected by web address",
    about:
      "AI apps you approved on the consent page. They reach your live site through the MCP plugin.",
    kinds: { [APP]: { one: "AI app", many: "AI apps" } },
    async list(ctx, { person, page, limit, signal }) {
      signal.throwIfAborted();
      const { found, total } = await standing(
        ctx,
        { person },
        { limit, offset: (page - 1) * limit }
      );
      return { rows: found.map(rowOf), total };
    },
    async standing(ctx, { person, ids, limit, signal }) {
      signal.throwIfAborted();
      const { found, total } = await standing(
        ctx,
        { person, ids },
        { limit, offset: 0 }
      );
      return {
        rows: found.map(({ connectionId, userId }) => ({
          id: connectionId,
          person: userId,
          kind: APP,
        })),
        total,
      };
    },
    async end(ctx, ask) {
      return { ended: await endThese(ctx, serving, ask) };
    },
  };
}
