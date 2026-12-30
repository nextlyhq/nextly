/**
 * Forgetting the apps that publish their own details once nobody uses them.
 *
 * The site keeps a row for every such app a person looked at, connected or
 * not. It forgets one that nobody uses once its details were last fetched more
 * than {@link KEEP_DAYS} days ago, or once {@link MAX_DOCUMENTS} others that
 * aren't as old were met after it. That many is a place in the order apps were
 * met, not a number of rows to take away: two runs at once choose the same
 * rows. More are kept where older apps are in use. Forgetting costs a fetch:
 * the app is met again when someone connects it.
 *
 * Three kinds of row are never touched: one with a connection that may still
 * stand, which its app's tokens are looked up by; one fetched or connected
 * within the last hour, whose sign-in may be under way; and an app added by
 * hand, removed or not. A block is kept elsewhere and stands without the row.
 *
 * An app may be connected in the moment its row is found unused, and the
 * connections read then don't show it. The row itself settles that: a sign-in writes on it that the app is connected now,
 * and only then asks whether the app is known (`sign-in/grant.ts`), while the
 * delete here holds the row to the whole condition again. The database puts
 * the two in an order. With the write first, the delete finds the condition no
 * longer holds: PostgreSQL asks it again on the row's new version, MySQL
 * deletes by the newest committed row, and SQLite has one writer at a time.
 * With the delete first, the sign-in finds the app gone and takes the
 * connection back. The hour is counted from the start of the run, so it covers
 * every connection made while it lasts.
 *
 * It runs each night as a job, and after a sign-in fetched an app's details,
 * the one way a row is added, so a site that runs no jobs forgets them too.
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
import {
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  not,
  or,
} from "@nextlyhq/plugin-sdk/db";

import { clientsInUse } from "../connections/recorder";
import { apps } from "../schema/tables";

import { allOf } from "./registry";

type Db = PluginContext["db"];
type Condition = ReturnType<typeof eq>;

/** How many days an app nobody uses is kept after its details were fetched. */
export const KEEP_DAYS = 30;

/** How many of the apps met last are kept whether or not anybody uses them. */
export const MAX_DOCUMENTS = 1_000;

const HOUR = 60 * 60_000;

/** Rows forgotten in one step. */
const PAGE = 100;

/** Either condition, as one. */
function anyOf(first: Condition, second: Condition): Condition {
  return or(first, second) ?? first;
}

/**
 * Forget what is due at `now`, up to {@link PAGE} rows at a time, until no more
 * fit or `deadline` comes; at least one page is always done. A page is one read
 * and one delete. Answers whether it came to the end; if not, the next run
 * simply takes what still fits.
 */
export async function forgetUnusedApps(
  db: Db,
  now: Date,
  deadline: Date
): Promise<boolean> {
  const table = db.table(apps);
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const documents = allOf(
    eq(table.kind, "metadata-document"),
    isNull(table.removedAt)
  );
  /** Last fetched before `time`; one no copy is kept of is as old as its row. */
  const fetchedBefore = (time: Date) =>
    anyOf(
      lt(table.metadataFetchedAt, time),
      allOf(isNull(table.metadataFetchedAt), lt(table.createdAt, time))
    );
  const keepFrom = ago(KEEP_DAYS * 24 * HOUR);
  const old = fetchedBefore(keepFrom);
  // Said outright: SQL's "not" of a comparison with no fetch time is unknown.
  const recent = anyOf(
    gte(table.metadataFetchedAt, keepFrom),
    allOf(isNull(table.metadataFetchedAt), gte(table.createdAt, keepFrom))
  );

  // The oldest of the newest apps that are kept, if there are that many.
  const [kept] = await db
    .select(apps)
    .where(allOf(documents, recent))
    .orderBy(desc(table.id))
    .limit(1)
    .offset(MAX_DOCUMENTS - 1)
    .all();
  const goes = allOf(
    documents,
    kept === undefined ? old : anyOf(old, lt(table.id, kept.id)),
    fetchedBefore(ago(HOUR)),
    anyOf(isNull(table.lastConnectedAt), lt(table.lastConnectedAt, ago(HOUR))),
    not(inArray(table.clientKey, clientsInUse(db, now)))
  );

  for (;;) {
    const page = await db
      .select(apps)
      .where(goes)
      .orderBy(asc(table.id))
      .limit(PAGE)
      .all();
    if (page.length > 0) {
      const ids = page.map(row => row.id);
      // The whole condition again: the module's comment says why.
      await db.delete(apps).where(allOf(inArray(table.id, ids), goes));
    }
    if (page.length < PAGE) return true;
    if (Date.now() >= deadline.getTime()) return false;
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
      if (!(await forgetUnusedApps(ctx.db, now, deadline))) {
        await ctx.services.jobs.queue({ task: FORGET_JOB, input: {} });
      }
    },
  });
}
