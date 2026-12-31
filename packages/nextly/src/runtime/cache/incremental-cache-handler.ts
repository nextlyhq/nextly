/**
 * nextly's incremental cache handler, Next.js's `cacheHandler`: the store for
 * `unstable_cache` reads and for rendered pages and route responses.
 *
 * Entries are kept in this instance's memory. Whether one may still be served
 * is asked of the tag expiry ledger every instance shares, so a write made on
 * another instance, or outside any request, expires it here too. Configured in
 * `next.config` with `cacheMaxMemorySize: 0`, so Next.js keeps no second copy.
 *
 * A tag a revalidate profile marked stale makes its entries stale rather than
 * gone. Next.js judges such an entry here only by its age against its
 * revalidate time, so a stale one is handed back dated past that time, and
 * Next.js serves it while it renders a fresh one in the background.
 *
 * @module runtime/cache/incremental-cache-handler
 */

import { awaitStartInFlight, startInFlight } from "../../init/start-in-flight";
import { getNextlyLogger } from "../../observability/logger";

import { sharedEntries } from "./bounded-entries";
import {
  buildOutputReader,
  type BuildOutputEntry,
  type CacheHandlerContext,
} from "./build-output";
import { retryFailedRecordsAtRead } from "./record-retry";
import { resumeDataTags, withoutExpiredReads } from "./resume-data-tags";
import {
  expireOrMarkStale,
  noteStaleReadExpiredAtOnce,
  type TagExpiryDurations,
} from "./revalidate-profile";
import {
  markIncrementalHandlerInUse,
  takeUnservedRemoteKind,
} from "./shared-handlers";
import {
  entryState,
  localNow,
  outlivesExpiries,
  recordedState,
  refreshTagExpiries,
  tagExpiryLedgerPublished,
  whenTagExpiryLedgerPublished,
} from "./tag-expiry-view";

interface StoredEntry {
  value: unknown;
  lastModified: number;
  /** When the fill that made it began, on `localNow`'s clock: what it is judged by. */
  begunAt: number;
  tags: readonly string[];
  /** The tags of the reads a page holds only for its resumption (`resume-data-tags`). */
  readTags: readonly string[];
  /**
   * For an empty shell whose reads can be read, when the first of them is past
   * its own time. Absent for anything else, which is judged whole by its tags.
   */
  readsDueAt?: number;
  // The lifetime Next.js derives a route's revalidation from, handed back as
  // given: an entry without it would revalidate after a second.
  cacheControl?: unknown;
}

interface CacheContext {
  cacheControl?: unknown;
  tags?: readonly string[];
  softTags?: readonly string[];
  /** The kind of entry asked for: a page, a route response, a fetch. */
  kind?: unknown;
  /** A cached fetch's revalidate time, as the read asks for it. */
  revalidate?: unknown;
}

/** An entry `freshEntry` found servable: as it is, or stale, to be refreshed. */
interface Servable {
  stored: StoredEntry;
  stale: boolean;
}

/**
 * The revalidate time Next.js stores for a cached fetch with none
 * (`unstable_cache` with `revalidate: false`), in seconds: no age it can
 * judge stale by.
 */
const NEXT_INFINITE_CACHE_SECONDS = 0xfffffffe;

/**
 * The revalidate time handed back with a stale page or route response, in
 * seconds, and how far back its time is dated, in milliseconds, so Next.js
 * finds that time passed even for an entry stored a moment ago.
 */
const STALE_RESPONSE_REVALIDATE_SECONDS = 1;
const STALE_RESPONSE_AGE_MS = 2_000;

/** Whether `value` is a cached fetch (`unstable_cache`, a cached `fetch`). */
function isFetch(value: unknown): boolean {
  return (value as { kind?: unknown } | null)?.kind === "FETCH";
}

/**
 * The revalidate time Next.js judges a cached fetch's age by, computed as it
 * does (the read's own, else the stored one), when it is one an age can pass:
 * a positive number short of {@link NEXT_INFINITE_CACHE_SECONDS}. Otherwise
 * `undefined`, and such a fetch cannot be served stale.
 */
function fetchRevalidateSeconds(
  stored: StoredEntry,
  ctx: CacheContext | undefined
): number | undefined {
  const asked = typeof ctx?.revalidate === "number" ? ctx.revalidate : 0;
  const seconds = asked || revalidateOf(stored.value);
  return typeof seconds === "number" &&
    Number.isFinite(seconds) &&
    seconds > 0 &&
    seconds < NEXT_INFINITE_CACHE_SECONDS
    ? seconds
    : undefined;
}

/**
 * What a stale entry is handed back as. A cached fetch is dated past its
 * revalidate time, which is all Next.js reads for one. A page or route
 * response gets a one-second revalidate time and is dated past it, with no
 * passed `expire`: Next.js serves it and renders it afresh in the background,
 * even where it carries no time of its own (`revalidate: false`). Next.js
 * keeps that lifetime for the route in this process until the refreshed entry
 * is read, which hands back its own.
 */
function staleResponse(
  stored: StoredEntry,
  ctx: CacheContext | undefined
): { lastModified: number; value: unknown; cacheControl?: unknown } {
  if (isFetch(stored.value)) {
    // Never undefined here: `freshEntry` refuses such a fetch.
    const seconds = fetchRevalidateSeconds(stored, ctx) ?? 0;
    return {
      lastModified: Math.min(
        stored.lastModified,
        Date.now() - (seconds + 1) * 1000
      ),
      value: stored.value,
      cacheControl: stored.cacheControl,
    };
  }
  const own: { expire?: unknown } =
    typeof stored.cacheControl === "object" && stored.cacheControl !== null
      ? stored.cacheControl
      : {};
  const lastModified = Math.min(
    stored.lastModified,
    Date.now() - STALE_RESPONSE_AGE_MS
  );
  // Next.js expires a response at `lastModified + expire`: dated back, its
  // `expire` is lengthened by as much, so the hard expiry it was stored with
  // stays where it was rather than coming forward and making a visitor wait.
  const expire =
    typeof own.expire === "number"
      ? { expire: own.expire + (stored.lastModified - lastModified) / 1000 }
      : {};
  return {
    lastModified,
    value: stored.value,
    cacheControl: {
      ...own,
      ...expire,
      revalidate: STALE_RESPONSE_REVALIDATE_SECONDS,
    },
  };
}

/** The tags a stored page or response carries in its cache-tags header. */
/**
 * How Next.js begins the tags it derives from a page's path (`_N_T_/admin`),
 * as against the tags its reads name.
 */
const NEXT_IMPLICIT_TAG_PREFIX = "_N_T_";

function headerTags(value: unknown): string[] {
  const header = (value as { headers?: Record<string, unknown> } | null)
    ?.headers?.["x-next-cache-tags"];
  return typeof header === "string" ? header.split(",") : [];
}

/**
 * A rough size for the bound, walking the value rather than serialising it:
 * a page's `segmentData` is a Map of Buffers, which JSON writes as `{}`, so a
 * serialised length would let a large prerender pass as a few bytes. Bytes are
 * counted for buffers, characters for strings and keys, and a few bytes for
 * anything else; a value seen twice is counted once.
 */
function sizeOf(value: unknown, seen = new WeakSet<object>()): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return value.length;
  if (typeof value !== "object") return 8;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  let bytes = 0;
  if (value instanceof Map) {
    for (const [key, part] of value) {
      bytes += sizeOf(key, seen) + sizeOf(part, seen);
    }
    return bytes;
  }
  if (value instanceof Set || Array.isArray(value)) {
    for (const part of value) bytes += sizeOf(part, seen);
    return bytes;
  }
  for (const [key, part] of Object.entries(value)) {
    bytes += key.length + sizeOf(part, seen);
  }
  return bytes;
}

/**
 * Whether `value` is an empty shell: the page of a route that waits for its
 * address before it draws anything, stored with no HTML and the state to resume
 * it from. Nothing in it can be out of date but the reads it holds for that,
 * and Next.js can't draw it again outside a build unless the route says it may
 * wait (`instant = false`): the page then answers 500. A shell with HTML is
 * drawn again like any page, so it is judged by all its tags together.
 */
function isEmptyShell(value: unknown): boolean {
  const page = value as { html?: unknown; postponed?: unknown } | null;
  return page?.html === "" && typeof page.postponed === "string";
}

/** Whether `tag` names content, not a path Next.js derives a tag from. */
const isContentTag = (tag: string) => !tag.startsWith(NEXT_IMPLICIT_TAG_PREFIX);

/**
 * What is stored of `value`, and the tags of the reads it holds only to be
 * resumed from. An empty shell is stored without the reads that name no tags
 * (`withoutExpiredReads`), since it outlives the writes that expire them.
 */
function asStored(
  value: unknown
): Pick<StoredEntry, "value" | "readTags" | "readsDueAt"> {
  if (isEmptyShell(value)) {
    try {
      const shell = withoutExpiredReads(value, () => false, Date.now());
      return {
        value: shell.value,
        readTags: shell.tags,
        readsDueAt: shell.dueAt,
      };
    } catch {
      // In a form not known here: judged by its own tags, as below.
    }
  }
  return { value, readTags: resumeDataTags(value) };
}

/** Whether a shell whose reads could not be taken out was reported in this process. */
let unwrittenReported = false;

/**
 * `shell` without the reads `expired` says of, or undefined where they can't be
 * taken out: such a shell is not served, since it would show them.
 */
function withoutReads(
  shell: StoredEntry,
  expired: (tags: readonly string[]) => boolean
): StoredEntry | undefined {
  try {
    const { value, tags, dueAt } = withoutExpiredReads(
      shell.value,
      expired,
      Date.now()
    );
    return { ...shell, value, readTags: tags, readsDueAt: dueAt };
  } catch (error) {
    if (!unwrittenReported) {
      unwrittenReported = true;
      getNextlyLogger().warn({
        kind: "resume-data-not-rewritten",
        message:
          "The expired reads could not be taken out of a route's stored shell, so the shell is made again. Where the route's page waits for its address, export `instant = false` from its page file.",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return undefined;
  }
}

/** Stored pages, routes and fetches, shared by every handler Next.js makes. */
// Looked up on each use, so the store a test resets is the one read.
const entries = () => sharedEntries<StoredEntry>("incremental");

/**
 * How long after a read of its key a `set` is taken as that read's fill. A
 * fill longer than this is stamped when it is stored, as one with no read.
 */
const FILL_WINDOW_MS = 60_000;

/** At most this many reads are remembered before the old ones are dropped. */
const MAX_REMEMBERED_READS = 10_000;

/**
 * A remembered read of a key: when it was made, and what it answered so far.
 * `reading` until the handler answers it; `missed` when it answered nothing,
 * so Next.js renders the key; `served` when it answered a stored entry.
 */
interface RememberedRead {
  at: number;
  answer: "reading" | "missed" | "served";
}

const globalForReads = globalThis as unknown as {
  __nextly_cache_reads?: Map<string, RememberedRead>;
};

/**
 * When each key was last read, by any handler Next.js makes. Next.js fills a
 * key after a read misses it or finds it stale, so the read marks when the
 * fill began: an expiry recorded while it ran then judges what it stores,
 * instead of the fill passing for fresh because it finished later.
 */
function reads(): Map<string, RememberedRead> {
  globalForReads.__nextly_cache_reads ??= new Map();
  return globalForReads.__nextly_cache_reads;
}

/**
 * Remembers a read of `key`, and answers the record to mark with what the
 * read answers (`undefined` when it could not be remembered).
 */
function rememberRead(key: string): RememberedRead | undefined {
  const remembered = reads();
  const now = localNow();
  // A render of this key that a missed read within the window started is
  // still the one being filled: a later read of the same key is served that
  // render, so it does not move when the render began. Moved, a render begun
  // before an expiry and stored after it would be dated after the expiry, and
  // kept. A read still being answered may yet miss, so it holds too. A read
  // answered from the store started no render, so a later read starts afresh:
  // kept, it would date a render begun after an expiry from before it, and
  // refuse it once more than the expiry needs.
  const earlier = remembered.get(key);
  const read =
    earlier !== undefined &&
    earlier.answer !== "served" &&
    now - earlier.at <= FILL_WINDOW_MS
      ? earlier
      : { at: now, answer: "reading" as const };
  remembered.delete(key);
  if (remembered.size >= MAX_REMEMBERED_READS) {
    // Reads past the window mark no fill still running, so they go first.
    // Not in time order: a read that holds an earlier one's start is put
    // back last with that start, so every entry is looked at.
    for (const [old, { at }] of remembered) {
      if (now - at > FILL_WINDOW_MS) remembered.delete(old);
    }
  }
  if (remembered.size >= MAX_REMEMBERED_READS) {
    // Still full, of reads whose fills may be running: none is dropped, since
    // that fill would lose when it began. This read is not remembered, and
    // its fill is judged as one begun at the window's start (`fillBegan`).
    return undefined;
  }
  remembered.set(key, read);
  return read;
}

/**
 * Whether Next.js will fill `stored` again in the background as it serves it:
 * its revalidate time (the route's cache control, or a cached fetch's own) has
 * passed. When that time cannot be read it is taken as passed, so the read
 * holds its start: at worst one render more after an expiry, never a stale
 * one kept.
 */
function dueForRevalidation(stored: StoredEntry): boolean {
  const seconds =
    revalidateOf(stored.cacheControl) ?? revalidateOf(stored.value);
  if (seconds === false) return false;
  if (seconds === undefined) return true;
  return Date.now() - stored.lastModified >= seconds * 1000;
}

/** The `revalidate` an object carries: seconds, `false` for never, or `undefined`. */
function revalidateOf(holder: unknown): number | false | undefined {
  if (typeof holder !== "object" || holder === null) return undefined;
  if (!("revalidate" in holder)) return undefined;
  const { revalidate } = holder;
  return typeof revalidate === "number" || revalidate === false
    ? revalidate
    : undefined;
}

/**
 * Marks what a remembered read answered. A read that another read of the
 * same key has since joined is marked as missed if either missed, since a
 * render either started is still the one being filled.
 */
function markAnswer(
  read: RememberedRead | undefined,
  answer: "missed" | "served"
): void {
  if (read === undefined || read.answer === "missed") return;
  read.answer = answer;
}

/**
 * When the fill being stored for `key` began: its read; else the window's
 * start, so a fill no kept read dates is judged stale by any expiry recorded
 * within the window, which it may have run across.
 *
 * A fill with no read is not rare. Next.js serves a path no build listed from
 * its route's fallback shell, then renders that path's own page in the
 * background and stores it without asking for its key first. Dated when it
 * was stored, a page drawn before a write that landed while it rendered was
 * kept, and its previous version served. Dated at the window's start, such a
 * page is kept only once no write to its tags is that recent; until then the
 * next request renders it again.
 */
function fillBegan(key: string): number {
  const remembered = reads();
  const readAt = remembered.get(key)?.at;
  remembered.delete(key);
  const now = localNow();
  if (readAt !== undefined && now - readAt <= FILL_WINDOW_MS) return readAt;
  return now - FILL_WINDOW_MS;
}

/**
 * Whether what expired can be asked of the ledger: at once when it is
 * published; when a start is under way, once that start publishes it (as soon
 * as its database connects) or ends without it; otherwise not.
 */
async function expiriesCanBeAsked(): Promise<boolean> {
  if (tagExpiryLedgerPublished()) return true;
  if (startInFlight() === null) return false;
  await Promise.race([whenTagExpiryLedgerPublished(), awaitStartInFlight()]);
  return tagExpiryLedgerPublished();
}

/**
 * What an empty shell made at `begunAt` is by its `own` tags. Older than an
 * expiry is kept for, it stays only while they name no content, which could
 * have changed unseen, and no expiry still on record is of one of them.
 */
function shellState(own: readonly string[], begunAt: number) {
  return outlivesExpiries(begunAt) && own.some(isContentTag)
    ? "gone"
    : recordedState(own, begunAt);
}

/**
 * The empty shell `stored` without each read it holds for its resumption that
 * is past its own time, or a tag of which expired or went stale; `stored`
 * itself where it holds none. Older than an expiry is kept for, nothing says
 * any more whether a read that names a tag expired, so all of those go.
 */
function withFreshReads(stored: StoredEntry): StoredEntry | undefined {
  const { begunAt, readTags, readsDueAt = 0 } = stored;
  const isFresh = (tags: readonly string[]) =>
    tags.length === 0 || entryState(tags, begunAt) === "fresh";
  return Date.now() < readsDueAt && isFresh(readTags)
    ? stored
    : withoutReads(stored, named => entryState(named, begunAt) !== "fresh");
}

export default class NextlyIncrementalCacheHandler {
  /** The pages and responses the build wrote to disk, read on a miss. */
  private readonly fromBuild: ReturnType<typeof buildOutputReader>;

  // Next.js constructs the configured handler for each request and build
  // before it renders, so reads this process caches keep their lifetimes.
  constructor(ctx?: CacheHandlerContext) {
    markIncrementalHandlerInUse();
    // Next.js constructs this only once every `cacheHandlers` entry is
    // registered, and before it renders: the point where `"use cache:
    // remote"` can be given nextly's handler when nothing else serves it.
    takeUnservedRemoteKind();
    this.fromBuild = buildOutputReader(ctx);
  }

  async get(
    key: string,
    ctx?: CacheContext
  ): Promise<{
    lastModified: number;
    value: unknown;
    cacheControl?: unknown;
  } | null> {
    const read = rememberRead(key);
    const found = await this.freshEntry(key, ctx);
    // A miss sets off a render, and so does an entry served stale or past its
    // revalidate time (Next.js fills it again in the background): either read
    // holds its start, as the render's. One served within its time started
    // no render.
    markAnswer(
      read,
      found === undefined || found.stale || dueForRevalidation(found.stored)
        ? "missed"
        : "served"
    );
    if (found === undefined) return null;
    if (found.stale) return staleResponse(found.stored, ctx);
    const { stored } = found;
    return {
      lastModified: stored.lastModified,
      value: stored.value,
      cacheControl: stored.cacheControl,
    };
  }

  /**
   * The entry stored for `key` while none of its tags expired after it began,
   * and whether one was marked stale since. A cached fetch with no revalidate
   * time cannot be served stale, so a mark refuses it, as an expiry would.
   * An empty shell is judged apart (`freshShell`).
   */
  private async freshEntry(
    key: string,
    ctx: CacheContext | undefined
  ): Promise<Servable | undefined> {
    // Where a timer may never fire, a read retries what the ledger refused.
    const retrying = retryFailedRecordsAtRead();
    if (retrying !== undefined) await retrying;
    const stored = entries().get(key) ?? (await this.storedFromBuild(key, ctx));
    if (stored === undefined) return undefined;
    const own = [
      ...stored.tags,
      ...(ctx?.tags ?? []),
      ...(ctx?.softTags ?? []),
      ...headerTags(stored.value),
    ];
    const tags = [...own, ...stored.readTags];
    // Only the tags this entry carries are asked about, so a hit costs at
    // most one ledger read, and none while their answers are fresh.
    await refreshTagExpiries(tags);
    if (stored.readsDueAt !== undefined) {
      return this.freshShell(key, stored, own);
    }
    const state = entryState(tags, stored.begunAt);
    const refused =
      state === "gone" ||
      (state === "stale" &&
        isFetch(stored.value) &&
        fetchRevalidateSeconds(stored, ctx) === undefined);
    if (refused) {
      if (state === "stale") noteStaleReadExpiredAtOnce(tags);
      entries().deleteIf(key, stored);
      return undefined;
    }
    return { stored, stale: state === "stale" };
  }

  /**
   * An empty shell, gone by its `own` tags alone (`shellState`), without the
   * reads it may no longer be resumed with (`withFreshReads`).
   */
  private freshShell(
    key: string,
    stored: StoredEntry,
    own: readonly string[]
  ): Servable | undefined {
    const state = shellState(own, stored.begunAt);
    const kept = state === "gone" ? undefined : withFreshReads(stored);
    if (kept === undefined) {
      entries().deleteIf(key, stored);
      return undefined;
    }
    // Kept for the next visit, unless the shell was made anew meanwhile.
    if (kept !== stored && entries().get(key) === stored) {
      entries().set(key, kept, sizeOf(kept.value));
    }
    return { stored: kept, stale: state === "stale" };
  }

  /**
   * What the build wrote for `key`, kept here as an entry this process stored,
   * or `undefined`. Judged from when the build wrote it, so a write anywhere
   * since expires it as it expires any entry stored before the write.
   */
  private async storedFromBuild(
    key: string,
    ctx: CacheContext | undefined
  ): Promise<StoredEntry | undefined> {
    const built: BuildOutputEntry | null | undefined = await this.fromBuild?.(
      key,
      ctx?.kind,
      ctx
    );
    if (!built) return undefined;
    // The reads the copy holds for its resumption, which its own header can
    // miss: a route's fallback shell is filled from another page of the route.
    const held = asStored(built.value);
    const { value, readTags } = held;
    // A build copy naming a content tag is served only once what expired
    // since the build can be asked: before the ledger is published, a write
    // another process recorded would go unseen, and the stale page could be
    // kept by a shared cache too. A render on a miss waits for the start as it
    // always has. A copy carrying only its path tags read nothing tagged, so
    // it is served at once; every later read asks about those tags as well.
    // Where it can't be asked, an empty shell is served without its tagged
    // reads instead: Next.js may not be able to draw it (`isEmptyShell`).
    const named = [...headerTags(value), ...(ctx?.tags ?? [])].some(
      isContentTag
    );
    const unasked =
      (named || readTags.some(isContentTag)) && !(await expiriesCanBeAsked());
    if (unasked && (named || held.readsDueAt === undefined)) return undefined;
    // A page stored while the disk was read is newer than the build's copy
    // (a regeneration another request finished first), so it stands.
    const storedMeanwhile = entries().get(key);
    if (storedMeanwhile !== undefined) return storedMeanwhile;
    const whole: StoredEntry = {
      ...held,
      lastModified: built.lastModified,
      begunAt: built.lastModified,
      tags: [],
      cacheControl: built.cacheControl ?? ctx?.cacheControl,
    };
    const entry = unasked
      ? withoutReads(whole, tagsOfRead => tagsOfRead.some(isContentTag))
      : whole;
    if (entry !== undefined) entries().set(key, entry, sizeOf(entry.value));
    return entry;
  }

  // Synchronous work behind the promise Next.js expects from a handler.
  set(key: string, data: unknown, ctx?: CacheContext): Promise<void> {
    // `null` is a value: a not-found response, cached like any other so the
    // route is not run again on every request.
    if (data === undefined) {
      entries().delete(key);
    } else {
      // Read once here rather than on every get: a page's postponed state is
      // compressed, and its reads' tags never change.
      const held = asStored(data);
      entries().set(
        key,
        {
          ...held,
          lastModified: Date.now(),
          begunAt: fillBegan(key),
          tags: ctx?.tags ?? [],
          cacheControl: ctx?.cacheControl,
        },
        sizeOf(held.value)
      );
    }
    return Promise.resolve();
  }

  // A profile with a positive `expire` (`"max"`) marks the tags stale on
  // every instance; no profile and `{ expire: 0 }` expire them at once, as
  // every write Nextly makes does (see revalidate-profile).
  async revalidateTag(
    tags: string | string[],
    durations?: TagExpiryDurations
  ): Promise<void> {
    await expireOrMarkStale(Array.isArray(tags) ? tags : [tags], durations);
  }

  // No `resetRequestCache`: this handler keeps no per-request state, and
  // Next.js calls that method only when a handler has one.
}
