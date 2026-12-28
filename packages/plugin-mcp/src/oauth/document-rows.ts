/**
 * Forgetting the apps that publish their own details once nobody uses them.
 *
 * The site keeps a row for every such app a person looked at, connected or
 * not. It forgets one whose details it last fetched more than
 * {@link KEEP_DAYS} days ago, and where more than {@link MAX_DOCUMENTS} rows are
 * left then, the ones it has known longest, until that many are left. Forgetting costs a fetch: the
 * app is met again when someone connects it.
 *
 * Three kinds of row are never touched: one with a connection that may still
 * stand, which its app's tokens are looked up by; one fetched or connected
 * within the last hour, whose sign-in may be under way; and an app added by
 * hand, removed or not. A block is kept elsewhere and stands without the row.
 *
 * An app may be connected after its row was read here as unused. The row
 * itself settles that: a sign-in writes on it that the app is connected now,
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
import { asc, eq, gt, inArray, isNull, lt, or } from "@nextlyhq/plugin-sdk/db";
import { z } from "zod";

import { clientsInUse } from "../connections/recorder";
import { apps } from "../schema/tables";

import { allOf } from "./registry";

type Db = PluginContext["db"];
type Condition = ReturnType<typeof eq>;

/** How many days an app nobody uses is kept after its details were fetched. */
export const KEEP_DAYS = 30;

/** The most rows kept of apps that publish their own details. */
export const MAX_DOCUMENTS = 1_000;

const HOUR = 60 * 60_000;

/** Rows looked at in one step. */
const PAGE = 100;

/** Either condition, as one. */
function anyOf(first: Condition, second: Condition): Condition {
  return or(first, second) ?? first;
}

/** Where a run goes on from: which pass it is in, and after which row's id. */
export interface Place {
  readonly pass: "due" | "surplus";
  readonly after: string;
}

const PLACE: z.ZodType<Place> = z.object({
  pass: z.enum(["due", "surplus"]),
  after: z.string(),
});

/** The start of a run: first what is due, through all rows. */
const START: Place = { pass: "due", after: "" };

/**
 * Forget what `now` asks for, in two passes over the rows in the order of
 * their ids: first every one that is due, and then, only if more than
 * {@link MAX_DOCUMENTS} are left, the ones known longest, exactly the surplus.
 * It goes on from `from` a page at a time until both are done or `deadline`
 * comes, and always does at least one page. Answers the place it stopped at,
 * for the next run to go on from, or null when it is done.
 */
export async function forgetUnusedApps(
  db: Db,
  now: Date,
  deadline: Date,
  from: Place = START
): Promise<Place | null> {
  const table = db.table(apps);
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const documents = allOf(
    eq(table.kind, "metadata-document"),
    isNull(table.removedAt)
  );
  /** Not fetched since `time`, nor connected within the last hour. */
  const idleSince = (time: Date) =>
    allOf(
      documents,
      anyOf(
        lt(table.metadataFetchedAt, time),
        // One no copy is kept of is as old as its row.
        allOf(isNull(table.metadataFetchedAt), lt(table.createdAt, time))
      ),
      anyOf(isNull(table.lastConnectedAt), lt(table.lastConnectedAt, ago(HOUR)))
    );

  /**
   * Look at one page of the idle rows after the id `after`, and forget up to
   * `most` of those nobody uses: two reads and one delete. Answers how many
   * went, and the last id looked at, or null when there are no more rows.
   */
  async function forgetPage(
    idle: Condition,
    after: string,
    most: number
  ): Promise<{ gone: number; last: string | null }> {
    const page = await db
      .select(apps)
      .where(allOf(idle, gt(table.id, after)))
      .orderBy(asc(table.id))
      .limit(PAGE)
      .all();
    const inUse = await clientsInUse(
      db,
      page.map(row => row.clientKey),
      now
    );
    const going = page
      .filter(row => !inUse.has(row.clientKey))
      .slice(0, most)
      .map(row => row.id);
    const gone =
      going.length === 0
        ? 0
        : // The whole condition again: the module's comment says why.
          await db.delete(apps).where(allOf(inArray(table.id, going), idle));
    const last = page.length < PAGE ? null : (page.at(-1)?.id ?? null);
    return { gone, last };
  }

  let place = from;
  /** How many are over the limit, counted once the due ones are gone. */
  let over: number | null = null;
  for (;;) {
    if (place.pass === "due") {
      const idle = idleSince(ago(KEEP_DAYS * 24 * HOUR));
      const { last } = await forgetPage(idle, place.after, PAGE);
      place =
        last === null
          ? { pass: "surplus", after: "" }
          : { pass: "due", after: last };
    } else {
      over ??= (await db.select(apps).where(documents).count()) - MAX_DOCUMENTS;
      if (over <= 0) return null;
      const { gone, last } = await forgetPage(
        idleSince(ago(HOUR)),
        place.after,
        over
      );
      over -= gone;
      if (last === null || over <= 0) return null;
      place = { pass: "surplus", after: last };
    }
    if (Date.now() >= deadline.getTime()) return place;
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
 * What a run has no time for is queued as another, which goes on from there.
 */
export function forgetJob(started: () => PluginContext | null): JobDefinition {
  return defineJob({
    slug: FORGET_JOB,
    handler: async (input, { now, deadline }) => {
      const ctx = started();
      if (ctx === null) {
        throw NextlyError.serviceUnavailable({
          logContext: { reason: "mcp-not-started" },
        });
      }
      const rest = await forgetUnusedApps(
        ctx.db,
        now,
        deadline,
        PLACE.safeParse(input).data
      );
      if (rest !== null) {
        await ctx.services.jobs.queue({
          task: FORGET_JOB,
          input: { ...rest },
        });
      }
    },
  });
}
