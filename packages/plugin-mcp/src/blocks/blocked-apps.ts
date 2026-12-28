/**
 * The apps this site blocks, in `mcp__blocked_apps`. A block is by client ID,
 * compared exactly, and points at no other row, so it stands and keeps its
 * name whatever becomes of the app's own.
 *
 * @module blocks/blocked-apps
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { desc, eq } from "@nextlyhq/plugin-sdk/db";
import { isUniqueViolation, type InferRow } from "@nextlyhq/plugin-sdk/schema";

import { peopleDisconnected } from "../connections/recorder";
import { clientKeyOf } from "../oauth/registry";
import type { Page } from "../oauth/route-help";
import { apps, blockedApps, connections } from "../schema/tables";

type Db = PluginContext["db"];

/** An app the site blocks. */
export interface BlockedApp {
  readonly id: string;
  readonly clientId: string;
  /** The app's name and publisher as they were when it was blocked. */
  readonly name: string;
  readonly host: string | null;
  /** Who blocked it; null once their account is deleted. */
  readonly blockedBy: string | null;
  readonly blockedAt: Date;
}

/** A row as the block it is. */
function blockedAppOf(row: InferRow<typeof blockedApps>): BlockedApp {
  const { clientKey: _key, ...app } = row;
  return app;
}

/** The block of the app with this client ID, or null. */
export async function blockOf(
  db: Db,
  clientId: string
): Promise<BlockedApp | null> {
  const table = db.table(blockedApps);
  const row = await db
    .select(blockedApps)
    .where(eq(table.clientKey, clientKeyOf(clientId)))
    .first();
  return row === null ? null : blockedAppOf(row);
}

/** The block with `id`, or null. */
export async function blockById(
  db: Db,
  id: string
): Promise<BlockedApp | null> {
  const table = db.table(blockedApps);
  const row = await db.select(blockedApps).where(eq(table.id, id)).first();
  return row === null ? null : blockedAppOf(row);
}

/**
 * What the site calls the app: as its own row has it, or, where that row is
 * gone, as the last person to connect it was shown it. Null for an app the
 * site has never met.
 */
async function namedApp(
  db: Db,
  clientId: string
): Promise<{ name: string; host: string | null } | null> {
  const key = clientKeyOf(clientId);
  const known = await db
    .select(apps)
    .where(eq(db.table(apps).clientKey, key))
    .first();
  if (known !== null) return known;
  const table = db.table(connections);
  const last = await db
    .select(connections)
    .where(eq(table.clientKey, key))
    .orderBy(desc(table.id))
    .first();
  return last === null ? null : { name: last.appName, host: last.appHost };
}

/** The most tries at a block that others make and lift at the same moment. */
const TRIES = 3;

/**
 * Block the app with this client ID. One blocked already keeps its block, with
 * `created` false. Null for an app the site has never met, which has no name
 * to show.
 */
export async function blockApp(
  ctx: Pick<PluginContext, "db" | "dialect">,
  clientId: string,
  blockedBy: string
): Promise<{ app: BlockedApp; created: boolean } | null> {
  for (let attempt = 1; ; attempt += 1) {
    const held = await blockOf(ctx.db, clientId);
    if (held !== null) return { app: held, created: false };
    const named = await namedApp(ctx.db, clientId);
    if (named === null) return null;
    try {
      const row = await ctx.db.insertReturning(blockedApps, {
        clientId,
        clientKey: clientKeyOf(clientId),
        name: named.name,
        host: named.host,
        blockedBy,
        blockedAt: new Date(),
      });
      return { app: blockedAppOf(row), created: true };
    } catch (error) {
      // Someone else blocked it since it was looked for.
      if (!isUniqueViolation(ctx.dialect, error) || attempt >= TRIES) {
        throw error;
      }
    }
  }
}

/** Lift the block with `id`. False when it was lifted already. */
export async function liftBlock(db: Db, id: string): Promise<boolean> {
  const table = db.table(blockedApps);
  return (await db.delete(blockedApps).where(eq(table.id, id))) > 0;
}

/** A block as the routes answer it. */
export interface CountedBlock extends BlockedApp {
  /**
   * How many different people lost a connection by it, of those who still
   * have an account.
   */
  readonly peopleDisconnected: number;
}

/** These blocks with how many people each disconnected, in one read. */
export async function counted(
  db: Db,
  blocks: readonly BlockedApp[]
): Promise<CountedBlock[]> {
  const people = await peopleDisconnected(
    db,
    blocks.map(app => app.id)
  );
  return blocks.map(app => ({
    ...app,
    peopleDisconnected: people.get(app.id) ?? 0,
  }));
}

/** One page of the blocked apps, newest first; the id settles a tie. */
export async function listBlockedApps(
  db: Db,
  { page, limit }: Page
): Promise<{ items: CountedBlock[]; total: number }> {
  const table = db.table(blockedApps);
  const [rows, total] = await Promise.all([
    db
      .select(blockedApps)
      .orderBy(desc(table.blockedAt), desc(table.id))
      .limit(limit)
      .offset((page - 1) * limit)
      .all(),
    db.select(blockedApps).count(),
  ]);
  return { items: await counted(db, rows.map(blockedAppOf)), total };
}
