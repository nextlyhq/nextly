/**
 * Watching one job: read as the page opens, then again every few seconds
 * while it can move. Whoever may steer it moves it along with each look, so
 * it goes on where nothing drains the site's jobs queue; anyone else only
 * reads, and so does whoever watches one that waits behind another. One that
 * stands until somebody resumes it is only read, and seldom: another page or the
 * command line may resume it. Nothing is asked while the page isn't in view, nor
 * once the job is over for good.
 *
 * @module admin/client/use-bulk-job
 */
import {
  apiErrorMessage,
  readPluginRoute,
  writePluginRoute,
} from "@nextlyhq/plugin-sdk/admin";
import { useCallback, useEffect, useRef, useState } from "react";

import { AI_PACKAGE, BULK_ROUTES, type JobDetail } from "../contract";

import { isLive } from "./bulk-words";
import { refusalOf } from "./writes";

/** How long after one look the next is taken. */
export const LOOK_AGAIN_MS = 4_000;
/** The same for a job that stands until somebody resumes it. */
export const STANDS_LOOK_MS = 15_000;

/** How long until the next look at a job seen as `last`, or null where it can't move again. */
function untilNext(last: JobDetail | null): number | null {
  if (last === null || isLive(last)) return LOOK_AGAIN_MS;
  return last.state === "paused" || last.state === "failed"
    ? STANDS_LOOK_MS
    : null;
}

/** A write to a job's route, answering the job as it then is. */
async function write(
  path: string,
  { body = {}, signal }: { body?: object; signal?: AbortSignal } = {}
): Promise<JobDetail | undefined> {
  const answer = await writePluginRoute<{ item: JobDetail }>({
    plugin: AI_PACKAGE,
    path,
    body,
    ...(signal === undefined ? {} : { signal }),
  });
  return answer?.item;
}

/** One look at the job: with `moves` it is moved along too, where it can move and the reader may steer it. */
function look(
  id: string,
  last: JobDetail | null,
  moves: boolean,
  signal: AbortSignal
): Promise<JobDetail | undefined> {
  return moves &&
    last !== null &&
    last.maySteer &&
    isLive(last) &&
    !last.stopping
    ? write(BULK_ROUTES.advance(id), { signal })
    : readPluginRoute<JobDetail>({
        plugin: AI_PACKAGE,
        path: BULK_ROUTES.job(id),
        signal,
      });
}

/** What a job's card is drawn from. */
export interface WatchedJob {
  readonly job: JobDetail | null;
  /** Why the last look failed; the job as last seen stays. */
  readonly unread: string | null;
  /**
   * Cancels or resumes it: null when that was taken, else why not. A resume of
   * a job that asks about a new price agrees to the one shown.
   */
  readonly steer: (verb: "cancel" | "resume") => Promise<string | null>;
  readonly lookAgain: () => void;
}

/** Watches the job `id`, moving it along with each look while `moves`. */
export function useBulkJob(id: string, moves: boolean): WatchedJob {
  const [job, setJob] = useState<JobDetail | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  // Raised to start watching afresh, from a job just steered.
  const [from, setFrom] = useState<{ last: JobDetail | null }>({ last: null });
  // Read at each look: a job that comes to be first is moved from the next one.
  const mayMove = useRef(moves);
  useEffect(() => {
    mayMove.current = moves;
  });

  /** Ends the looks under way, whose answers are then dropped. */
  const watching = useRef<AbortController | null>(null);
  useEffect(() => {
    const over = new AbortController();
    watching.current = over;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (last: JobDetail | null): void => {
      const ms = untilNext(last);
      if (ms !== null) timer = setTimeout(() => void next(last), ms);
    };
    const next = async (last: JobDetail | null): Promise<void> => {
      let seen = last;
      if (document.visibilityState !== "hidden") {
        try {
          seen = (await look(id, last, mayMove.current, over.signal)) ?? last;
          if (over.signal.aborted) return;
          setJob(seen);
          setUnread(null);
        } catch (error) {
          if (over.signal.aborted) return;
          setUnread(apiErrorMessage(error, "The job couldn’t be read."));
        }
      }
      later(seen);
    };
    if (from.last === null) void next(null);
    else later(from.last);
    return () => {
      over.abort();
      clearTimeout(timer);
    };
  }, [id, from]);

  const newPrice = job?.newPrice ?? null;
  const steer = useCallback(
    async (verb: "cancel" | "resume") => {
      try {
        const body =
          verb === "resume" && newPrice !== null
            ? { entryMicroUsd: newPrice.entryMicroUsd }
            : {};
        const last = (await write(BULK_ROUTES[verb](id), { body })) ?? null;
        // What was being looked at meanwhile is dropped at once: it is older,
        // and may be answered before this job is drawn.
        watching.current?.abort();
        setFrom({ last });
        if (last !== null) {
          setJob(last);
          setUnread(null);
        }
        return null;
      } catch (error) {
        return refusalOf(error);
      }
    },
    [id, newPrice]
  );
  const lookAgain = useCallback(() => setFrom({ last: null }), []);
  return { job, unread, steer, lookAgain };
}
