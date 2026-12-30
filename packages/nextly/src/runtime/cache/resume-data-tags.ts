/**
 * The cached reads a stored page carries for its own resumption: their tags,
 * and the page without the ones that expired.
 *
 * Under Cache Components, a page Next.js prerenders with a part left to the
 * request is stored with its postponed state, and that state holds the cached
 * reads the prerender made, each with its tags. A path no build listed is
 * served from its route's fallback shell, and the build can fill that shell's
 * reads from another page of the route. The shell's own tags then miss them:
 * it can carry none of the site style's tags while it holds a read of the site
 * style. Next.js resumes a page from these reads before it asks any cache, so
 * one that expired would be shown until something else expired the shell.
 *
 * The shell itself is still good, since nothing in it was drawn from those
 * reads, and it may be one Next.js can't draw again: it refuses an empty shell
 * outside a build, and the page then answers 500. So the expired reads are
 * taken out and the shell is kept. A read it no longer holds is made afresh
 * when the page is resumed, as any read a cache misses is. A read made of other
 * cached reads names their tags too, so it leaves with any of them.
 *
 * Next.js doesn't look at the age of a read it resumes from either, so one past
 * its own time leaves too, though no write expired it.
 *
 * The postponed state is read as the installed Next.js writes it
 * (`serializePostponedState` and `stringifyResumeDataCache`):
 * `<length>:<postponed string><resume data>`, the resume data `null`, JSON, or
 * JSON compressed with zlib and written in base64. A page is written back in
 * the form it was read in. A state in any other form adds no tags, and the page
 * is judged by its own.
 *
 * @module runtime/cache/resume-data-tags
 */

import { deflateSync, inflateSync } from "node:zlib";

import { getNextlyLogger } from "../../observability/logger";

/**
 * The most the resume data may grow to when decompressed. Next.js allows five
 * times its 100 MB postponed state; the reads of one page are far smaller, so
 * a state past this is left unread rather than held in memory.
 */
const MAX_RESUME_DATA_BYTES = 64 * 1024 * 1024;

/** Whether an unreadable state has been reported in this process. */
let reported = false;

/** The reads kept for resuming, by kind and key, as Next.js names them. */
interface ResumeStore {
  cache?: unknown;
  fetch?: unknown;
}

/** A postponed state taken apart. */
interface ResumeData {
  /** What stands before the resume data: the postponed string and its length. */
  head: string;
  compressed: boolean;
  data: { store?: ResumeStore };
}

/**
 * `value`'s resume data, or undefined where it has none. Throws where the state
 * is in a form not known here. The length counts UTF-16 units, as Next.js
 * writes it from the string's own `length`.
 */
function readResumeData(value: unknown): ResumeData | undefined {
  const postponed = (value as { postponed?: unknown } | null)?.postponed;
  if (typeof postponed !== "string") return undefined;
  const length = /^([0-9]+):/.exec(postponed)?.[1];
  if (length === undefined) return undefined;
  const start = length.length + 1 + Number(length);
  const resumeData = postponed.slice(start);
  if (resumeData === "" || resumeData === "null") return undefined;
  const compressed = !resumeData.startsWith("{");
  const text = compressed
    ? inflateSync(Buffer.from(resumeData, "base64"), {
        maxOutputLength: MAX_RESUME_DATA_BYTES,
      }).toString("utf8")
    : resumeData;
  return {
    head: postponed.slice(0, start),
    compressed,
    data: JSON.parse(text) as ResumeData["data"],
  };
}

/** The tags a cached function's read names. */
const cacheReadTags = (read: unknown): string[] =>
  strings((read as { entry?: { tags?: unknown } } | null)?.entry?.tags);

/**
 * When a cached function's read may no longer be used without asking the cache
 * for it, in milliseconds: at its revalidate or its expire time, whichever is
 * first. Past the first, the cache still serves it, and makes it anew.
 */
function dueAt(read: unknown): number {
  const entry = (
    read as {
      entry?: { timestamp?: unknown; revalidate?: unknown; expire?: unknown };
    } | null
  )?.entry;
  // A time JSON could not write (Infinity) comes back as null: no bound.
  const bounds = [entry?.revalidate, entry?.expire].filter(
    (seconds): seconds is number => typeof seconds === "number"
  );
  if (typeof entry?.timestamp !== "number" || bounds.length === 0) {
    return Infinity;
  }
  return entry.timestamp + Math.min(...bounds) * 1000;
}

/** The tags a cached fetch's read names: none as Next.js 16.5.1 keeps it. */
const fetchReadTags = (read: unknown): string[] =>
  strings((read as { tags?: unknown } | null)?.tags);

/** Every tag the reads of `store` name, once each, in the order first named. */
function tagsOf(store: ResumeStore | undefined): string[] {
  return [
    ...new Set([
      ...Object.values(objectOr(store?.cache)).flatMap(cacheReadTags),
      ...Object.values(objectOr(store?.fetch)).flatMap(fetchReadTags),
    ]),
  ];
}

/**
 * The tags named by the cached reads in `value`'s postponed state: every tag
 * once, in the order first named. Empty where the value has no postponed
 * state, its state holds no reads, or the state is in a form not known here.
 */
export function resumeDataTags(value: unknown): string[] {
  try {
    return tagsOf(readResumeData(value)?.data.store);
  } catch (error) {
    if (!reported) {
      reported = true;
      getNextlyLogger().debug({
        kind: "resume-data-unreadable",
        message:
          "A stored page's postponed state could not be read, so it is judged by its own tags alone.",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return [];
  }
}

/** A page, and what is known of the reads it holds to be resumed from. */
export interface HeldReads<T> {
  value: T;
  /** Every tag they name. */
  tags: string[];
  /** When the first of them is due, in milliseconds; Infinity for none. */
  dueAt: number;
}

/**
 * `value` without the reads `expired` says of by the tags they name, and those
 * past their own time at `now`, and what is known of those left. A cached
 * function's read that names no tag stays until its time: no write expires it.
 * Every read of `unstable_cache` or a cached `fetch` goes: Next.js tells their
 * tags to the cache alone and keeps none here, so nothing would say that one
 * expired. Made again, a read is asked of the cache, which judges it. All else
 * in the state is kept as it was, and `value` is itself where nothing goes.
 *
 * Throws where the state can't be taken apart or written again, so a caller
 * never hands on a page that may hold an expired read.
 */
export function withoutExpiredReads<T>(
  value: T,
  expired: (tags: readonly string[]) => boolean,
  now: number
): HeldReads<T> {
  const read = readResumeData(value);
  if (read === undefined) return { value, tags: [], dueAt: Infinity };
  const cached = Object.entries(objectOr(read.data.store?.cache));
  const left = cached.filter(([, one]) => {
    const tags = cacheReadTags(one);
    return now < dueAt(one) && (tags.length === 0 || !expired(tags));
  });
  const known = {
    tags: [...new Set(left.flatMap(([, one]) => cacheReadTags(one)))],
    dueAt: Math.min(...left.map(([, one]) => dueAt(one))),
  };
  const fetched = Object.keys(objectOr(read.data.store?.fetch));
  if (left.length === cached.length && fetched.length === 0) {
    return { value, ...known };
  }
  const store = {
    ...read.data.store,
    cache: Object.fromEntries(left),
    fetch: {},
  };
  const text = JSON.stringify({ ...read.data, store });
  const resumeData = read.compressed
    ? deflateSync(text).toString("base64")
    : text;
  return { value: { ...value, postponed: read.head + resumeData }, ...known };
}

function objectOr(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((one): one is string => typeof one === "string")
    : [];
}
