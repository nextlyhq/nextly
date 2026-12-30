/**
 * Asking a source, with nothing it does reaching past its own part of the
 * list: each ask has a time limit, and each answer is checked for its shape
 * and for whose rows it holds. A source that throws, hangs or answers
 * wrongly answers `null` here, and the log says which and why.
 *
 * @module domains/connected/asked
 */
import { z } from "zod";

import { getNextlyLogger } from "../../observability/logger";
import { withDeadline } from "../../storage/fetch-stored-bytes";

import {
  CONNECTION_LEVELS,
  type AskedSource,
  type ConnectionSource,
  type SourceRow,
  type StandingRow,
} from "./source";

/** How long a source may take, in milliseconds. */
export interface SourceTimes {
  read: number;
  end: number;
}

export const SOURCE_TIMES: SourceTimes = { read: 5_000, end: 15_000 };

/** The most connections one source is asked to count or end at a time. */
export const MOST_AT_ONCE = 5_000;

/** Characters an id may hold: those an address takes as they are. */
const Id = z.string().regex(/^[\w.:~-]{1,191}$/);
const Time = z.iso.datetime({ offset: true });

const Standing = z.object({
  id: Id,
  person: z.string().min(1),
  kind: z.string(),
});

const PlainRow = Standing.extend({
  name: z.string(),
  address: z.string().nullable(),
  may: z.object({
    level: z.enum(CONNECTION_LEVELS),
    role: z.string().optional(),
    collections: z.array(z.string()).nullable(),
  }),
  madeAt: Time,
  lastUsedAt: Time.nullable(),
  endsAt: Time.nullable(),
});

const Total = z.number().int().nonnegative();

const Listed = z.object({
  rows: z.array(
    PlainRow.extend({ through: z.array(PlainRow).max(MOST_AT_ONCE).optional() })
  ),
  total: Total,
});
const Stood = z.object({ rows: z.array(Standing), total: Total });
const Ended = z.object({ ended: z.array(Id) });

/** Why an answer of the right shape is still wrong, for the log alone. */
type Fault = string | null;

/**
 * What `work` answers within `limit`, or null once it has thrown, taken
 * longer, answered another shape than `schema`, or answered what `faultOf`
 * finds wrong.
 */
async function answerOf<T>(
  source: ConnectionSource,
  doing: "list" | "standing" | "end",
  limit: number,
  work: (signal: AbortSignal) => Promise<unknown>,
  schema: z.ZodType<T>,
  faultOf: (answer: T) => Fault = () => null
): Promise<T | null> {
  const failed = (reason: string) => {
    getNextlyLogger().warn({
      kind: "connection-source-failed",
      message: `The connections of "${source.name}" could not be read or ended.`,
      source: source.name,
      doing,
      reason,
    });
    return null;
  };
  const waiting = new AbortController();
  const timer = setTimeout(
    () => waiting.abort(new Error(`no answer within ${limit} ms`)),
    limit
  );
  try {
    const answer = await withDeadline(
      // Called inside a promise, so one that throws at once is caught too.
      Promise.resolve().then(() => work(waiting.signal)),
      waiting.signal
    );
    const read = schema.safeParse(answer);
    if (!read.success) {
      // Where it is wrong, never what it held there.
      const places = read.error.issues.map(issue => issue.path.join("."));
      return failed(`wrong shape at ${[...new Set(places)].join(", ")}`);
    }
    const fault = faultOf(read.data);
    return fault === null ? read.data : failed(fault);
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
  }
}

/** What is wrong with these rows for this ask, if anything is. */
function faultOfRows(
  source: ConnectionSource,
  rows: readonly StandingRow[],
  asked: { person: string | null; ids?: readonly string[] }
): Fault {
  const wanted = asked.ids === undefined ? null : new Set(asked.ids);
  const seen = new Set<string>();
  for (const row of rows) {
    if (!Object.hasOwn(source.kinds, row.kind)) return "an unknown kind";
    if (asked.person !== null && row.person !== asked.person) {
      return "a row of another person";
    }
    if (wanted !== null && !wanted.has(row.id)) return "a row not asked for";
    if (seen.has(row.id)) return "one id twice";
    seen.add(row.id);
  }
  return null;
}

/** One page of a source's connections, or null when it failed. */
export function listed(
  source: AskedSource,
  ask: { person: string | null; page: number; limit: number },
  times: SourceTimes = SOURCE_TIMES
): Promise<{ rows: SourceRow[]; total: number } | null> {
  return answerOf(
    source,
    "list",
    times.read,
    signal => source.list({ ...ask, signal }),
    Listed,
    ({ rows }) =>
      rows.length > ask.limit
        ? "more rows than asked for"
        : faultOfRows(
            source,
            rows.flatMap(row => [row, ...(row.through ?? [])]),
            ask
          )
  );
}

/**
 * A source's connections that stand, at most {@link MOST_AT_ONCE}, and how
 * many there are; with `ids`, only those of them. Null when it failed.
 */
export function stood(
  source: AskedSource,
  ask: { person: string | null; ids?: readonly string[] },
  times: SourceTimes = SOURCE_TIMES
): Promise<{ rows: StandingRow[]; total: number } | null> {
  return answerOf(
    source,
    "standing",
    times.read,
    signal => source.standing({ ...ask, limit: MOST_AT_ONCE, signal }),
    Stood,
    ({ rows, total }) =>
      rows.length > MOST_AT_ONCE || total < rows.length
        ? "a count that is not the rows'"
        : faultOfRows(source, rows, ask)
  );
}

/** The ids a source ended of these, or null when that is not known. */
export async function endedBy(
  source: AskedSource,
  ask: { ids: readonly string[]; by: { userId: string } },
  times: SourceTimes = SOURCE_TIMES
): Promise<string[] | null> {
  const answer = await answerOf(
    source,
    "end",
    times.end,
    signal => source.end({ ...ask, signal }),
    Ended
  );
  return answer?.ended ?? null;
}
