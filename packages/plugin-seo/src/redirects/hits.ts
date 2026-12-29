/**
 * How often each redirect is used: the Proxy counts every request a redirect
 * answers, and when it last did, so the redirects screen can say which old
 * addresses still bring people in and which no one asks for any more.
 *
 * A request never waits on the count. The Proxy notes a hit in this process
 * and goes on; the notes are written in the background, one write per
 * redirect for every hit noted while the one before was being written, so a
 * busy redirect costs one write per batch rather than one per request. A
 * note lost with its process (a server stopped between a hit and its write)
 * leaves the count a little low, never wrong in the other direction.
 *
 * A write waits for the redirect's row, and may be left standing, only as long
 * as {@link COUNT_BOUNDS} says: a serverless host can suspend a server in the
 * middle of one, and every other server counting that redirect would wait for
 * it. Hits whose row was busy are kept and written with the next hit.
 *
 * @module redirects/hits
 */
import { NextlyError, type PluginContext } from "@nextlyhq/plugin-sdk";

import { redirectsSlug } from "./collection";
import { redirectOf } from "./store";

/** The hits noted on one redirect and not yet written. */
interface Noted {
  hits: number;
  /** The latest of them, as ISO text. */
  last: string;
}

/**
 * How long a count may stand with no statement running before the database
 * ends it, and how long one waits for a row another server is counting on.
 * The wait is short, since a server's Proxy may have one connection, which the
 * next visitor's request needs.
 */
const COUNT_BOUNDS = { idleMs: 5_000, lockWaitMs: 1_000 } as const;

/** Add `noted` to the redirect `id`'s count, under its row's lock. */
async function writeHits(
  ctx: PluginContext,
  id: string,
  noted: Noted
): Promise<void> {
  await ctx.db.withTransactionBounds(COUNT_BOUNDS, () =>
    addHits(ctx, id, noted)
  );
}

async function addHits(
  ctx: PluginContext,
  id: string,
  noted: Noted
): Promise<void> {
  const slug = redirectsSlug(ctx);
  await ctx.services.collections.withTransaction(async transaction => {
    const { data } = await ctx.services.ownCollections.listEntriesInTransaction(
      transaction,
      slug,
      {
        where: { id: { equals: id } },
        pagination: { limit: 1, page: 1 },
        depth: 0,
      },
      { lock: "update" }
    );
    const [entry] = data as unknown[];
    // Removed since the hit: nothing is left to count it on.
    if (entry === undefined) return;
    const row = redirectOf(entry);
    const lastHit =
      row.lastHit !== null && row.lastHit > noted.last
        ? row.lastHit
        : noted.last;
    await ctx.services.collections.updateEntryInTransaction(
      transaction,
      slug,
      id,
      { hits: row.hits + noted.hits, lastHit, _overwrite: true },
      { as: "system" }
    );
  });
}

/** The hit counter one server's Proxy notes on. */
export interface RedirectHits {
  /** Note that the redirect `id` answered a request at `at`; never waits. */
  note(ctx: PluginContext, id: string, at?: Date): void;
  /** Settles once every hit noted so far is written: for tests. */
  written(): Promise<void>;
}

/** How a batch's hits on one redirect are written. */
type HitWriter = (
  ctx: PluginContext,
  id: string,
  noted: Noted
) => Promise<void>;

/** `noted` added to what `held` keeps for the redirect `id`. */
function add(held: Map<string, Noted>, id: string, noted: Noted): void {
  const before = held.get(id);
  held.set(id, {
    hits: (before?.hits ?? 0) + noted.hits,
    last:
      before !== undefined && before.last > noted.last
        ? before.last
        : noted.last,
  });
}

/**
 * Whether a write failed for waiting, on the row or for a connection: then
 * nothing of it is stored, so writing its hits again counts none twice. After
 * any other failure that is not certain.
 */
function onlyWaited(error: unknown): boolean {
  return NextlyError.isCode(error, "DATABASE_BUSY");
}

/**
 * A counter for one server, writing its notes as described above; `write`
 * is replaced by tests.
 */
export function redirectHits(write: HitWriter = writeHits): RedirectHits {
  const pending = new Map<string, Noted>();
  /** Hits whose row was busy: written again with the next hit, never in a loop. */
  const waiting = new Map<string, Noted>();
  let writing: Promise<void> | undefined;
  /** Said once, until a write goes through again: a busy site has a hit every moment. */
  let failureSaid = false;

  const writeOne = async (
    ctx: PluginContext,
    id: string,
    noted: Noted
  ): Promise<void> => {
    try {
      await write(ctx, id, noted);
      failureSaid = false;
    } catch (error) {
      if (onlyWaited(error)) {
        add(waiting, id, noted);
        return;
      }
      // A count is worth less than the next request: it is let go.
      if (failureSaid) return;
      failureSaid = true;
      ctx.logger.warn("The SEO plugin could not count a redirect's hits", {
        error,
      });
    }
  };

  const start = (ctx: PluginContext): void => {
    if (writing !== undefined) return;
    writing = (async () => {
      while (pending.size > 0) {
        const batch = [...pending];
        pending.clear();
        for (const [id, noted] of batch) await writeOne(ctx, id, noted);
      }
    })().finally(() => {
      writing = undefined;
      // A hit noted as the last batch finished is written now.
      if (pending.size > 0) start(ctx);
    });
  };

  return {
    note(ctx, id, at = new Date()) {
      add(pending, id, { hits: 1, last: at.toISOString() });
      for (const [kept, noted] of waiting) add(pending, kept, noted);
      waiting.clear();
      start(ctx);
    },
    async written() {
      while (writing !== undefined) await writing;
    },
  };
}
