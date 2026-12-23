/**
 * How widely the rows on screen are used, read from a host's usage route and
 * kept as the reads answer: one machine for every Design tab that shows
 * counts, the Shared styles tab and the Variables tab, generic over what one
 * id's usage is.
 *
 * ## Reads
 *
 * Each id is asked about once, at most {@link USAGE_READ_SIZE} to a read, as
 * rows come on screen; a row already read is not asked again while the
 * counts are whole. While some pages are still being counted, every row on
 * screen is asked again each {@link USAGE_RECOUNT_MS}, until the counts are
 * whole or {@link USAGE_RECOUNT_IDLE_MAX} recounts in a row changed nothing.
 *
 * @module usage-reads
 */
import * as React from "react";

import { BACKGROUND_JOBS_DOCS_HREF } from "../../shell/docs-links";

/** The most ids one usage read asks about. */
const USAGE_READ_SIZE = 50;

/**
 * How long the rows on screen wait before their usage is asked again while
 * some pages are still being counted, so the counts become whole, and a
 * removal becomes possible, without reopening the tab.
 */
export const USAGE_RECOUNT_MS = 15_000;

/**
 * How many times in a row the rows are asked again with nothing changing:
 * five minutes of recounts. A site says it is counting when the backfill
 * still has pages to count, but only a scheduler running the site's jobs
 * counts them, so on a site with none it says so for ever; and a host
 * written before `counting` existed does not say at all. Either way the tab
 * stops asking rather than polling for as long as it stays open, and any
 * change in the counts, or an id not read before, renews it.
 */
export const USAGE_RECOUNT_IDLE_MAX = 20;

/** One read of how widely some ids are used, as the reads take it. */
export interface UsageRead<R> {
  /** Whether every page has been counted, so counts can be exact. */
  readonly whole: boolean;
  /**
   * Whether counts that are not whole may still become whole. Absent means
   * unknown, asked again as while counting.
   */
  readonly counting?: boolean;
  /** Each id asked about. */
  readonly values: ReadonlyMap<string, R>;
}

/** Where the reads come from: the host's usage read. */
export interface UsageSource<R, Read extends UsageRead<R> = UsageRead<R>> {
  readonly usage: (
    ids: readonly string[],
    signal: AbortSignal
  ) => Promise<Read>;
}

/**
 * A list of ids as one string an effect or a memo can depend on. JSON, since
 * an id is any string, a newline or a comma included, so no separator could
 * be told apart from an id.
 */
export function idsKey(ids: readonly string[]): string {
  return JSON.stringify(ids);
}

/** The ids a key made by {@link idsKey} holds. */
export function idsOf(key: string): string[] {
  const parsed: unknown = JSON.parse(key);
  return Array.isArray(parsed)
    ? parsed.filter((id): id is string => typeof id === "string")
    : [];
}

/**
 * Who counts the pages, under a note that some are still being checked. One
 * of the site's background jobs counts them, which nothing runs on a site
 * with no scheduler, so there the counts never finish; this says so, and
 * links to how the jobs are run, rather than promising a wait.
 */
export function CountedByJobs(): React.JSX.Element {
  return (
    <p className="nx-vars__note">
      {"Pages are counted by the site's background jobs. "}
      <BackgroundJobsLink />
    </p>
  );
}

/** The link to how the site's background jobs are run. */
function BackgroundJobsLink(): React.JSX.Element {
  return (
    <a
      className="nx-vars__link"
      href={BACKGROUND_JOBS_DOCS_HREF}
      target="_blank"
      rel="noreferrer"
    >
      How background jobs run
    </a>
  );
}

/** The health an id's usage was read under: its read's `whole` and `counting`. */
interface Reading {
  readonly whole: boolean;
  /** Undefined where the host did not say. */
  readonly counting: boolean | undefined;
}

/**
 * Whether the listed ids' floors are worth asking for again: "yes" when an
 * id read before the count was whole was read while the site was still being
 * counted, "unknown" when such a reading did not say, "no" otherwise. Per id,
 * like {@link wholeOf}, since one scan is several reads and the count can
 * finish between them: a later read saying it is done says nothing of the
 * floors an earlier read left.
 */
function countingOf(
  readings: ReadonlyMap<string, Reading>,
  ids: readonly string[]
): "yes" | "unknown" | "no" {
  const floors = ids.flatMap(id => {
    const reading = readings.get(id);
    return reading === undefined || reading.whole ? [] : [reading.counting];
  });
  if (floors.includes(true)) return "yes";
  return floors.includes(undefined) ? "unknown" : "no";
}

/**
 * Whether the rows on screen are due another read on the recount timer: while
 * their counts are floors the site is still counting, or may be, and fewer
 * than {@link USAGE_RECOUNT_IDLE_MAX} recounts have changed nothing.
 */
function recountDue(args: {
  readable: boolean;
  whole: boolean | undefined;
  counting: "yes" | "unknown" | "no";
  failed: boolean;
  recounts: number;
}): boolean {
  if (!args.readable || args.whole !== false || args.failed) return false;
  return args.counting !== "no" && args.recounts < USAGE_RECOUNT_IDLE_MAX;
}

/**
 * The usage of `ids` as one value, so a recount that moved any of it is told
 * from one that changed nothing. Each id's whole answer, not a summary of
 * it: a page use added as a component use goes keeps the total and changes
 * what the row says. JSON, for the reason {@link idsKey} is.
 */
function progressKey<R>(
  values: ReadonlyMap<string, R>,
  ids: readonly string[]
): string {
  return JSON.stringify(ids.map(id => values.get(id) ?? null));
}

/** What the reads kept: each id's usage, and the health it was read under. */
interface KeptReads<R, Read> {
  readonly values: ReadonlyMap<string, R>;
  /** Per id, the health of the read that counted it. */
  readonly readings: ReadonlyMap<string, Reading>;
  /** The latest read that answered, for what a tab reads beside the counts. */
  readonly latest: Read | undefined;
  readonly failed: boolean;
}

/**
 * Whether the counts of `ids` are whole: every one read so far was read under
 * a whole index. Derived per id rather than from the last read, since one
 * scan is several reads and the index can finish counting between them: an
 * earlier read's floors stay floors until that id is read again. Only the
 * ids listed now are asked, so an id since removed cannot hold it false.
 */
function wholeOf(
  readings: ReadonlyMap<string, Reading>,
  ids: readonly string[]
): boolean | undefined {
  const read = ids.flatMap(id => {
    const reading = readings.get(id);
    return reading === undefined ? [] : [reading.whole];
  });
  return read.length === 0 ? undefined : read.every(Boolean);
}

/** Usage for some ids, read at most a read's size at a time, each handed on. */
async function readUsage<R, Read extends UsageRead<R>>(
  source: UsageSource<R, Read>,
  ids: readonly string[],
  signal: AbortSignal,
  onRead: (read: Read) => void
): Promise<void> {
  for (let at = 0; at < ids.length; at += USAGE_READ_SIZE) {
    const read = await source.usage(
      ids.slice(at, at + USAGE_READ_SIZE),
      signal
    );
    if (signal.aborted) return;
    onRead(read);
  }
}

/** One read's answer folded into what the reads kept. */
function mergedReads<R, Read extends UsageRead<R>>(
  current: KeptReads<R, Read>,
  read: Read
): KeptReads<R, Read> {
  return {
    values: new Map([...current.values, ...read.values]),
    readings: new Map([
      ...current.readings,
      ...[...read.values.keys()].map(
        id => [id, { whole: read.whole, counting: read.counting }] as const
      ),
    ]),
    latest: read,
    failed: false,
  };
}

/**
 * Read some ids' usage into the kept reads, a failure marked; answers the
 * effect's cleanup, which drops a read the effect no longer wants.
 */
function readInto<R, Read extends UsageRead<R>>(
  source: UsageSource<R, Read>,
  ids: readonly string[],
  setState: React.Dispatch<React.SetStateAction<KeptReads<R, Read>>>
): () => void {
  const controller = new AbortController();
  readUsage(source, ids, controller.signal, read =>
    setState(current => mergedReads(current, read))
  ).catch(() => {
    if (!controller.signal.aborted) {
      setState(current => ({ ...current, failed: true }));
    }
  });
  return () => controller.abort();
}

/** The usage of the rows on screen, as the reads have answered so far. */
export interface UsageReads<R, Read> {
  /** Each id's usage, once read. */
  readonly values: ReadonlyMap<string, R>;
  /**
   * Whether every listed id's usage was read while every page had been
   * counted. Undefined until a read has answered.
   */
  readonly whole: boolean | undefined;
  /** Whether floors among them may still become whole; see `countingOf`. */
  readonly counting: "yes" | "unknown" | "no";
  /** The latest read that answered, for what a tab reads beside the counts. */
  readonly latest: Read | undefined;
  readonly failed: boolean;
  /** Ask about these ids again, as after a write the server refused. */
  readonly reread: (ids: readonly string[]) => void;
  /**
   * Ask about these ids again and settle once every answer is kept, for a
   * caller that acts on the fresh answer: a removal judged on counts read
   * earlier. Rejects when a read fails, the counts kept as they were.
   */
  readonly readAgain: (ids: readonly string[]) => Promise<void>;
}

/**
 * The recount timer: while the counts of `ids` are floors and the site may
 * still be counting, a recount each {@link USAGE_RECOUNT_MS}, its budget
 * renewed whenever the counts move. Answers the recount number.
 */
function useRecounts<R, Read>(
  readable: boolean,
  state: KeptReads<R, Read>,
  ids: readonly string[],
  whole: boolean | undefined,
  counting: "yes" | "unknown" | "no"
): {
  recount: number;
  /** Where the budget runs from, renewed when ids not read before are read. */
  budgetFrom: React.RefObject<number>;
} {
  const [recount, setRecount] = React.useState(0);
  // The recount the budget runs from: renewed whenever ids not read before
  // are read, so an id made after the budget was spent is still asked about
  // again, not only once, and whenever the counts change, so a site still
  // getting on with its counting is asked until it is done.
  const budgetFrom = React.useRef(0);
  const progress = progressKey(state.values, ids);
  const progressSeen = React.useRef(progress);
  // Before the timer's effect, which reads the budget this may renew.
  React.useEffect(() => {
    if (progressSeen.current === progress) return;
    progressSeen.current = progress;
    budgetFrom.current = recount;
  }, [progress, recount]);
  React.useEffect(() => {
    // Only while the site is still being counted, or may be: floors that
    // nothing will make whole (content the index cannot reach) are not asked
    // for again.
    const due = recountDue({
      readable,
      whole,
      counting,
      failed: state.failed,
      recounts: recount - budgetFrom.current,
    });
    if (!due) return;
    const timer = setTimeout(
      () => setRecount(count => count + 1),
      USAGE_RECOUNT_MS
    );
    return () => clearTimeout(timer);
  }, [readable, whole, counting, state, recount]);
  return { recount, budgetFrom };
}

/**
 * How widely the rows on screen are used: each id is read once, at most a
 * read's size at a time, as rows come on screen; a row already read is not
 * asked again while the counts are whole. While some pages are still being
 * counted, every row on screen is asked again each {@link USAGE_RECOUNT_MS},
 * until they are.
 *
 * `source` is read by identity, so a host's adapter around its access is
 * memoised by the caller.
 */
export function useUsageReads<R, Read extends UsageRead<R>>(
  source: UsageSource<R, Read> | undefined,
  ids: readonly string[]
): UsageReads<R, Read> {
  const [state, setState] = React.useState<KeptReads<R, Read>>({
    values: new Map(),
    readings: new Map(),
    latest: undefined,
    failed: false,
  });
  const known = React.useRef(state.values);
  known.current = state.values;
  const key = idsKey(ids);
  const whole = wholeOf(state.readings, ids);
  const counting = countingOf(state.readings, ids);
  const { recount, budgetFrom } = useRecounts(
    source !== undefined,
    state,
    ids,
    whole,
    counting
  );
  const recounted = React.useRef(recount);
  React.useEffect(() => {
    if (source === undefined) return;
    // A recount asks for every row on screen; otherwise only the rows that
    // have come on screen since the last read.
    const again = recounted.current !== recount;
    recounted.current = recount;
    // An empty id names nothing, and the routes refuse one.
    const unread = idsOf(key).filter(
      id => id !== "" && (again || !known.current.has(id))
    );
    if (unread.length === 0) return;
    if (!again) budgetFrom.current = recount;
    return readInto(source, unread, setState);
  }, [source, key, recount, budgetFrom]);
  // Ids asked about again on their own, after a write the server refused.
  const [asked, reread] = React.useState<readonly string[]>([]);
  React.useEffect(() => {
    if (source === undefined || asked.length === 0) return;
    return readInto(source, asked, setState);
  }, [source, asked]);
  const readAgain = React.useCallback(
    async (ids: readonly string[]): Promise<void> => {
      if (source === undefined) return;
      // Not dropped with the view: what it settles is the caller's to use.
      await readUsage(source, ids, new AbortController().signal, read =>
        setState(current => mergedReads(current, read))
      );
    },
    [source]
  );
  return {
    values: state.values,
    whole,
    counting,
    latest: state.latest,
    failed: state.failed,
    reread,
    readAgain,
  };
}
