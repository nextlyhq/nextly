/**
 * Forgetting the apps that publish their own details once nobody uses them.
 *
 * The site keeps a row for every such app a person looked at, connected or
 * not. It forgets one whose details it last fetched more than
 * {@link KEEP_DAYS} days ago, and above {@link MAX_DOCUMENTS} rows the ones it
 * has known longest, until that many are left. Forgetting costs a fetch: the
 * app is met again when someone connects it.
 *
 * Three kinds of row are never touched: one with a connection that may still
 * stand, which its app's tokens are looked up by; one fetched within the last
 * hour, whose sign-in may be under way; and an app added by hand, removed or
 * not. A block is kept elsewhere and stands without the row.
 *
 * It runs each night as a job, and after a sign-in fetched an app's details,
 * the one way a row is added, so a site that runs no jobs keeps to it too.
 *
 * @module oauth/document-rows
 */
import {
  defineJob,
  NextlyError,
  type JobDefinition,
  type PluginContext,
  type PluginSchedule,
} from "@nextlyhq/plugin-sdk";
import { asc, eq, gt, isNull, lt, or } from "@nextlyhq/plugin-sdk/db";

import { clientsInUse } from "../connections/recorder";
import { apps } from "../schema/tables";

import { allOf } from "./registry";

type Db = PluginContext["db"];

/** How many days an app nobody uses is kept after its details were fetched. */
export const KEEP_DAYS = 30;

/** The most rows kept of apps that publish their own details. */
export const MAX_DOCUMENTS = 1_000;

const HOUR = 60 * 60_000;

/** Rows looked at in one step. */
const PAGE = 100;

/**
 * Forget what is due at `now`, a page at a time until all rows are looked at
 * or `deadline` comes, and always at least one page. Answers "more" when the
 * deadline came first; the next run starts over from what is left.
 */
export async function forgetUnusedApps(
  db: Db,
  now: Date,
  deadline: Date
): Promise<"done" | "more"> {
  const table = db.table(apps);
  const document = allOf(
    eq(table.kind, "metadata-document"),
    isNull(table.removedAt)
  );
  /** Not fetched since `time`; one never kept is as old as its row. */
  const notFetchedSince = (time: Date) =>
    or(
      lt(table.metadataFetchedAt, time),
      allOf(isNull(table.metadataFetchedAt), lt(table.createdAt, time))
    ) ?? lt(table.metadataFetchedAt, time);
  const unused = notFetchedSince(
    new Date(now.getTime() - KEEP_DAYS * 24 * HOUR)
  );
  const settled = notFetchedSince(new Date(now.getTime() - HOUR));

  let over = (await db.select(apps).where(document).count()) - MAX_DOCUMENTS;
  let after = "";
  for (;;) {
    const page = await db
      .select(apps)
      .where(allOf(document, over > 0 ? settled : unused, gt(table.id, after)))
      .orderBy(asc(table.id))
      .limit(PAGE)
      .all();
    const inUse = await clientsInUse(
      db,
      page.map(row => row.clientKey),
      now
    );
    for (const { id, clientKey } of page) {
      if (inUse.has(clientKey)) continue;
      // Asked again as it goes: a sign-in may have fetched it meanwhile.
      over -= await db
        .delete(apps)
        .where(allOf(eq(table.id, id), over > 0 ? settled : unused));
    }
    const last = page.at(-1);
    if (last === undefined || page.length < PAGE) return "done";
    if (Date.now() >= deadline.getTime()) return "more";
    after = last.id;
  }
}

/** The most a sign-in spends on forgetting other apps. */
const IN_A_SIGN_IN_MS = 2_000;

/** Forget what is due, after a sign-in's fetch. Never stops the sign-in. */
export async function forgetAfterFetch(
  ctx: Pick<PluginContext, "db" | "logger">
): Promise<void> {
  try {
    const now = new Date();
    await forgetUnusedApps(
      ctx.db,
      now,
      new Date(now.getTime() + IN_A_SIGN_IN_MS)
    );
  } catch (error) {
    ctx.logger.warn("AI apps nobody uses couldn't be forgotten", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

const FORGET_JOB = "mcp:forget-unused-apps";

/** The schedule that runs the job each night. */
export const FORGET_SCHEDULE: PluginSchedule = {
  slug: "mcp-forget-unused-apps-nightly",
  cron: "@daily",
  job: FORGET_JOB,
};

/**
 * The job, over the context `started` answers once the plugin has started.
 * What a run has no time for is queued as another.
 */
export function forgetJob(started: () => PluginContext | null): JobDefinition {
  return defineJob({
    slug: FORGET_JOB,
    handler: async (_input, { now, deadline }) => {
      const ctx = started();
      if (ctx === null) {
        throw NextlyError.serviceUnavailable({
          logContext: { reason: "mcp-not-started" },
        });
      }
      if ((await forgetUnusedApps(ctx.db, now, deadline)) === "more") {
        await ctx.services.jobs.queue({ task: FORGET_JOB, input: {} });
      }
    },
  });
}
