/**
 * The Activity log's filters by AI app and by connection.
 *
 * Core draws them, matches them and decides which rows a reader is shown; this
 * only offers the choices: an owner everybody's connections, anyone else their
 * own. An ended connection is offered too, since what came through it stays in
 * the log.
 *
 * A row names a connection by its credential's id, which core answers for the
 * connections asked about, and the app by the name it was allowed under.
 *
 * @module connections/log-filters
 */
import type {
  PluginAuditFilterDeclaration,
  PluginContext,
} from "@nextlyhq/plugin-sdk";
import { desc, eq } from "@nextlyhq/plugin-sdk/db";
import type { InferRow } from "@nextlyhq/plugin-sdk/schema";

import { passesOf } from "../oauth/sign-in/serving";
import { connections } from "../schema/tables";

/** The most connections offered, the newest of them. */
const MOST_OFFERED = 500;

type Connection = InferRow<typeof connections>;
type Viewer = Parameters<
  NonNullable<PluginAuditFilterDeclaration["choices"]>
>[0];

/** The connections `viewer` is offered, the newest first. */
function offered(
  { db }: PluginContext,
  { userId, owner }: Viewer
): Promise<Connection[]> {
  const table = db.table(connections);
  const found = db.select(connections);
  return (owner ? found : found.where(eq(table.userId, userId)))
    .orderBy(desc(table.id))
    .limit(MOST_OFFERED)
    .all();
}

/** "Menu assistant (menu.example.com), 2026-12-30 16:29 UTC": an app, and when it was allowed. */
function labelOf({ appName, appHost, createdAt }: Connection): string {
  const app = appHost === null ? appName : `${appName} (${appHost})`;
  const when = createdAt.toISOString().slice(0, 16).replace("T", " ");
  return `${app}, ${when} UTC`;
}

type Choices = Awaited<
  ReturnType<NonNullable<PluginAuditFilterDeclaration["choices"]>>
>;

/**
 * What `read` offers, or nothing where the connections can't be read: the log
 * asks for every filter's choices at once, and is read without these.
 */
async function offeredBy(
  ctx: PluginContext | null,
  read: (ctx: PluginContext) => Promise<Choices>
): Promise<Choices> {
  if (ctx === null) return [];
  try {
    return await read(ctx);
  } catch (error) {
    ctx.logger.warn("The Activity log's filters by AI app have no choices", {
      reason: "mcp-log-filters-unread",
      error: error instanceof Error ? error.name : typeof error,
    });
    return [];
  }
}

/** The two filters. `started` is the plugin's context, once the site has started. */
export function connectionFilters(
  started: () => PluginContext | null
): PluginAuditFilterDeclaration[] {
  return [
    {
      name: "app",
      label: "AI app",
      column: "agentName",
      choices: viewer =>
        offeredBy(started(), async ctx => {
          const names = new Set(
            (await offered(ctx, viewer)).map(({ appName }) => appName.trim())
          );
          return [...names]
            .sort((a, b) => a.localeCompare(b))
            .map(name => ({ value: name, label: name }));
        }),
    },
    {
      name: "connection",
      label: "Connection",
      column: "credentialId",
      choices: viewer =>
        offeredBy(started(), async ctx => {
          const found = await offered(ctx, viewer);
          const ids = await passesOf(ctx).credentialIds(
            found.map(({ connectionId }) => connectionId)
          );
          return found.flatMap(row => {
            const value = ids.get(row.connectionId);
            return value === undefined ? [] : [{ value, label: labelOf(row) }];
          });
        }),
    },
  ];
}
