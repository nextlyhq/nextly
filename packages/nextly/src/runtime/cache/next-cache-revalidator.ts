/**
 * The Next.js cache adapter for the framework-neutral {@link CacheRevalidator}
 * port. Maps a write's revalidation intents to `revalidateTag` / `revalidatePath`
 * from `next/cache`.
 *
 * `next/cache` is loaded through {@link loadNextModule}, so the package root
 * stays Node-safe and importing this module never forces `next` onto a
 * consumer. The adapter no-ops where Next.js is not installed (the CLI, a
 * script; a context, not a version), and a revalidation call that fails is
 * swallowed: a revalidation failure must not turn a committed write into an
 * error.
 *
 * `revalidateTag` is called with an explicit `{ expire: 0 }` cache-life profile:
 * a content write must invalidate the cached read immediately — an unpublished
 * or deleted document has to stop being served on the very next request, not
 * after a stale-while-revalidate pass. `{ expire: 0 }` is the immediate-expiry
 * form, and the bare single-argument call is deprecated.
 *
 * @module runtime/cache/next-cache-revalidator
 */
import { recordAdvisoryNotice } from "../../hooks/side-effect-warnings";
import {
  expiryHandoff,
  holdForNextFlush,
  holdForNextRequest,
  isPendingExpiryHandoff,
  takeHeldForNextRequest,
  takePendingExpiries,
  type ExpiryHandoff,
} from "../../revalidation/expiry-handoff";
import type {
  CacheRevalidator,
  FlushOutcome,
  RevalidationIntent,
} from "../../revalidation/types";
import { consoleLogger } from "../../shared/types";
import { loadNextModule, requireNextApi } from "../next-api";

import { MAX_TAGS_PER_READ } from "./nextly-tags";
import { holdFailedRecord } from "./record-retry";

/** A Next `cacheLife`-style profile: `{ expire: 0 }` means expire immediately. */
type CacheLifeProfile = string | { expire?: number };

/**
 * The profile passed to `revalidateTag`: expire the tag immediately so the next
 * request after a write gets fresh (or 404) content, not a stale copy.
 */
const REVALIDATE_PROFILE: CacheLifeProfile = { expire: 0 };

/** The subset of `next/cache` this adapter uses. */
export interface NextCacheModule {
  revalidateTag: (tag: string, profile?: CacheLifeProfile) => void;
  revalidatePath: (path: string, type?: "page" | "layout") => void;
  /**
   * Server Actions only: expires the tag so the acting user reads their own
   * write in the same response. Optional so a module without it, or a fake one,
   * still works through `revalidateTag`.
   */
  updateTag?: (tag: string) => void;
}

// Resolution is attempted once and memoised (including the null "not
// installed" result) so a non-Next runtime does not pay the failed require on
// every write.
let cached: NextCacheModule | null | undefined;

/** The two calls this adapter makes, from a loaded `next/cache`. */
export function nextCacheFrom(mod: Record<string, unknown>): NextCacheModule {
  return {
    revalidateTag: requireNextApi(mod, "next/cache", "revalidateTag"),
    revalidatePath: requireNextApi(mod, "next/cache", "revalidatePath"),
    updateTag:
      typeof mod.updateTag === "function"
        ? (tag: string) => (mod.updateTag as (tag: string) => void)(tag)
        : undefined,
  };
}

function loadNextCache(): NextCacheModule | null {
  if (cached !== undefined) return cached;
  const mod = loadNextModule("next/cache");
  cached = mod ? nextCacheFrom(mod) : null;
  return cached;
}

// Whether a failure to resolve `next/cache` was logged already: once is
// enough to name it, and every write after it would repeat the same line.
let resolveFailureLogged = false;

/**
 * `next/cache` from `loader`; null where Next.js is not installed (the CLI,
 * a script); or why it could not be loaded where it is. Resolving is inside
 * the best-effort boundary too: a traced bundle missing one of its modules, or
 * an export it lacks, must not turn the committed write this runs after into
 * an error, and must not pass for a runtime with nothing to expire either.
 * Logged once; an unsupported Next.js is refused at start, not here.
 */
function resolveNextCache(
  loader: () => NextCacheModule | null
): NextCacheModule | null | { unresolved: string } {
  try {
    return loader();
  } catch (error) {
    if (!resolveFailureLogged) {
      resolveFailureLogged = true;
      const reason = error instanceof Error ? error.message : String(error);
      consoleLogger.warn(
        `[nextly] cache expiry is deferred: next/cache could not be resolved (${reason})`
      );
    }
    return {
      unresolved: `next/cache could not be resolved (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

/**
 * Next.js keeps at most 128 tags on one cached read (`cacheTag`) and drops the
 * rest, so a read that names more than that may carry only its first 128. The
 * limit is per read, not per expiry: a write may expire any number of tags.
 * Its value is the read side's, so the two can never disagree.
 */
export const MAX_TAGS_PER_WRITE = MAX_TAGS_PER_READ;

/**
 * What Next.js says when `updateTag` is called anywhere but a Server Action: in
 * a Route Handler, or with no request at all. Only this falls back to
 * `revalidateTag`; any other failure is a failure.
 */
const OUTSIDE_SERVER_ACTION =
  /updateTag can only be called from within a Server Action/;

/**
 * Expires one tag: with `updateTag` in a Server Action, so the acting user
 * reads their own write, and with `revalidateTag(tag, { expire: 0 })`
 * everywhere else. In a Route Handler Next.js starts that expiry before the
 * response and completes it in the same invocation, so a read made after the
 * response sees the write; a request already in flight may not.
 */
function expireTag(next: NextCacheModule, tag: string): void {
  if (next.updateTag) {
    try {
      next.updateTag(tag);
      return;
    } catch (error) {
      if (
        !(error instanceof Error && OUTSIDE_SERVER_ACTION.test(error.message))
      ) {
        throw error;
      }
    }
  }
  next.revalidateTag(tag, REVALIDATE_PROFILE);
}

/**
 * What Next.js says when a tag is expired with no request to expire it in: a
 * script, a job, a test. Every expiry there fails the same way, so one says it
 * for all of them.
 */
const NO_REQUEST_STORE = /static generation store missing/;

// Whether a write outside any request was logged already: once is enough to
// say expiries wait for a request, and every write after it would repeat it.
let waitingLogged = false;

/** The tags `failed` holds, and every reason they failed for, as one line. */
function failureOf(failed: Map<string, string>): {
  deferredTags: string[];
  reason: string;
} {
  return {
    deferredTags: [...failed.keys()],
    reason: [...new Set(failed.values())].join("; "),
  };
}

/** Say once per process that a write outside a request leaves its expiry waiting. */
function logWaitingOnce(): void {
  if (waitingLogged) return;
  waitingLogged = true;
  consoleLogger.warn(
    "[nextly] cache expiry waits for a request: a write made outside one (a script, a job) leaves its tags pending until a write inside a request expires them"
  );
}

/** Runs `call` once; its error, or null. */
function attempt(call: () => void): string | null {
  try {
    call();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Runs `call`, once more if it throws; the error of the second try, or null. */
function withOneRetry(call: () => void): string | null {
  return attempt(call) === null ? null : attempt(call);
}

/**
 * Expires each tag, retrying one that fails once; the tags that still failed,
 * with why. The first is tried on its own: outside a request every expiry
 * fails the same way, so that answer stands for all of them and no other tag
 * is tried.
 */
function expireTags(
  next: NextCacheModule,
  tags: string[]
): Map<string, string> | { noRequest: string } {
  const failed = new Map<string, string>();
  const [first, ...rest] = tags;
  if (first !== undefined) {
    const error = attempt(() => expireTag(next, first));
    if (error !== null && NO_REQUEST_STORE.test(error)) {
      return { noRequest: error };
    }
    const retried =
      error === null ? null : attempt(() => expireTag(next, first));
    if (retried !== null) failed.set(first, retried);
  }
  for (const tag of rest) {
    const error = withOneRetry(() => expireTag(next, tag));
    if (error !== null) failed.set(tag, error);
  }
  return failed;
}

/**
 * Revalidates the paths a write names, and answers those it could not after a
 * retry. A path carries no tag to hand off: its failure is logged, and the
 * write's tags beside it still expire the reads.
 */
function revalidatePaths(
  next: NextCacheModule,
  intents: RevalidationIntent[]
): string[] {
  const failed: string[] = [];
  for (const target of intents.flatMap(intent => intent.paths ?? [])) {
    const error = withOneRetry(() =>
      next.revalidatePath(target.path, target.type)
    );
    if (error !== null) {
      consoleLogger.warn(
        `[nextly] could not revalidate the path ${target.path}: ${error}`
      );
      failed.push(target.path);
    }
  }
  return failed;
}

/**
 * The tags a write expires: every one it names, so a read cached under an
 * entry's own tag alone is expired. Past {@link MAX_TAGS_PER_WRITE}, each
 * collection's (`nextly:<collection>`) and Single's (`nextly:single:<slug>`)
 * own tag is added too, for a read whose exact tag fell past Next.js's limit
 * and was dropped from it.
 */
export function tagsToExpire(intents: RevalidationIntent[]): string[] {
  const tags = [...new Set(intents.flatMap(intent => intent.tags))];
  if (tags.length <= MAX_TAGS_PER_WRITE) return tags;
  return [...new Set([...tags, ...tags.map(broadestTag)])];
}

/** How long a write waits for the hand-off to take its tags before answering anyway. */
export const HANDOFF_TIMEOUT_MS = 5_000;

/** The notice code a response carries when a write's cache expiry was handed off. */
export const CACHE_EXPIRY_DEFERRED = "CACHE_EXPIRY_DEFERRED";

/**
 * What the response tells the writer: it names nothing they could not see, and
 * promises no time. The expiry is retried by a later flush, not on a clock.
 */
export const DEFERRED_EXPIRY_NOTICE =
  "The change is saved. Its public pages may show the previous version for a while.";

/**
 * The collections and Singles whose reads a set of tags belongs to, in the
 * notice's namespacing (`posts`, `single:header`). Tags of the app's own
 * name no collection, so a set of only those is reported once, unnamed.
 */
function ownersOf(tags: string[]): string[] {
  const owners = new Set<string>();
  for (const tag of tags) {
    const parts = broadestTag(tag).split(":");
    if (parts[0] === "nextly" && parts.length >= 2) {
      owners.add(parts.slice(1).join(":"));
    }
  }
  return owners.size > 0 ? [...owners] : [""];
}

function broadestTag(tag: string): string {
  const parts = tag.split(":");
  if (parts[0] !== "nextly" || parts.length < 2) return tag;
  return parts[1] === "single" && parts.length >= 3
    ? parts.slice(0, 3).join(":")
    : parts.slice(0, 2).join(":");
}

/**
 * Maps {@link RevalidationIntent}s to `next/cache` calls. Register it as the
 * `cacheRevalidator` so the write path flushes tag/path invalidations through
 * Next's ISR cache.
 */
export class NextCacheRevalidator implements CacheRevalidator {
  /**
   * @param loader Resolves the `next/cache` module. Defaults to the lazy
   *   `next/cache` loader; injectable so a test can supply a fake module
   *   without a real Next runtime.
   */
  constructor(
    private readonly loader: () => NextCacheModule | null = loadNextCache,
    private readonly handoff: () => ExpiryHandoff = expiryHandoff
  ) {}

  async flush(intents: RevalidationIntent[]): Promise<FlushOutcome | void> {
    const resolved = resolveNextCache(this.loader);
    // No Next.js in this runtime (the CLI, a script): nothing here to expire.
    if (resolved === null) return;
    const own = tagsToExpire(intents);
    // Expiries an earlier write handed to the in-process default go out with
    // this one, so a later request in the same process drains them.
    const pending = [...new Set([...takePendingExpiries(), ...own])];
    // Tags an installed hand-off already took, which Next.js's own cache has
    // still to expire. Outside a request they are only kept again: handing
    // them off once more would record them again with every such write.
    const handedOff = takeHeldForNextRequest();
    const tags = [...new Set([...pending, ...handedOff])];
    if ("unresolved" in resolved) {
      // Next.js is here but its cache could not be loaded: every tag waits
      // for the out-of-request path rather than being skipped.
      holdForNextRequest(handedOff);
      return this.defer(
        new Map(pending.map(tag => [tag, resolved.unresolved])),
        own
      );
    }
    const failed = expireTags(resolved, tags);
    if ("noRequest" in failed) {
      holdForNextRequest(handedOff);
      return this.waitForRequest(pending, own, failed.noRequest);
    }
    const failedPaths = revalidatePaths(resolved, intents);
    const outcome =
      failed.size === 0 ? undefined : await this.defer(failed, own);
    // Said beside the tags' outcome, so a caller that revalidated a path alone
    // can tell it did not happen.
    return failedPaths.length === 0
      ? outcome
      : { ...(outcome ?? { deferredTags: [] }), failedPaths };
  }

  /**
   * A write outside any request, where Next.js expires nothing: no tag is
   * tried again, and no path. With the in-process default the tags stay
   * pending, each once, for the next write that runs inside a request to
   * expire; retaking and retrying every pending tag on each such write made a
   * run of N of them O(N²) attempts and log. An installed hand-off expires
   * from outside a request, so there they are handed to it as a failure's
   * are, and kept, once each, for Next.js's own cache at the next request.
   * Either way nothing failed, so one line says it for the process, and no
   * error is logged: a server's start expires what it changed this way.
   */
  private async waitForRequest(
    tags: string[],
    own: string[],
    reason: string
  ): Promise<FlushOutcome | void> {
    logWaitingOnce();
    const handoff = this.handoff();
    if (!isPendingExpiryHandoff(handoff)) {
      return this.handOffAndNote(new Map(tags.map(tag => [tag, reason])), own);
    }
    await handoff.handOff(tags, reason);
    // Pending in this process only: nothing records them for another.
    return own.length > 0
      ? { deferredTags: own, keptInProcess: own }
      : undefined;
  }

  /**
   * What could not be expired: logged with its tags, handed off (and awaited,
   * so a serverless invocation does not end before the hand-off does), and
   * noted on this write's response for the tags that are its own.
   */
  private async defer(
    failed: Map<string, string>,
    own: string[]
  ): Promise<FlushOutcome | void> {
    // The write is committed: what failed twice goes to the out-of-request
    // path, and the outcome lets the response say it may take a moment.
    const { deferredTags, reason } = failureOf(failed);
    consoleLogger.error(
      `[nextly] cache expiry failed twice and was handed off (${reason}): ${deferredTags.join(", ")}`
    );
    return this.handOffAndNote(failed, own);
  }

  /**
   * Hands `failed` off, and notes on this write's response the tags that are
   * its own; what {@link defer} does once it has logged the failure.
   */
  private async handOffAndNote(
    failed: Map<string, string>,
    own: string[]
  ): Promise<FlushOutcome | void> {
    const { deferredTags, reason } = failureOf(failed);
    const recorded = await this.handOff(deferredTags, reason);
    // The response says so: the change is saved, and its public pages may
    // show the previous content until the hand-off runs. A no-op outside a
    // request, where there is no response to tell.
    const ownSet = new Set(own);
    const owned = deferredTags.filter(tag => ownSet.has(tag));
    for (const owner of owned.length > 0 ? ownersOf(owned) : []) {
      recordAdvisoryNotice({
        phase: "cache-expiry",
        collection: owner,
        code: CACHE_EXPIRY_DEFERRED,
        message: DEFERRED_EXPIRY_NOTICE,
      });
    }
    // This write's outcome names only its own tags: an earlier write's tag
    // that failed again is handed off and logged above, but is not this
    // response's to report. Unrecorded, they are this process's alone.
    if (owned.length === 0) return undefined;
    return recorded
      ? { deferredTags: owned }
      : { deferredTags: owned, keptInProcess: owned };
  }

  /**
   * Hands tags off through {@link handOffWithin}, to the installed hand-off,
   * and keeps them for Next.js's own cache at the next request: the in-process
   * default already keeps them for that, and an installed one records them
   * only where nextly's cache handlers read. Whether it recorded them where
   * every instance reads them.
   */
  private async handOff(tags: string[], reason: string): Promise<boolean> {
    const handoff = this.handoff();
    const recorded = await handOffWithin(handoff, tags, reason);
    if (!isPendingExpiryHandoff(handoff)) holdForNextRequest(tags);
    return recorded;
  }
}

/**
 * Hands tags to `handoff`, awaited but bounded by {@link HANDOFF_TIMEOUT_MS},
 * without letting the hand-off itself fail the write: one that does not answer
 * must not hold the response, or a committed write made outside a request.
 * Tags it refused, or did not take in time, are kept for this process's next
 * flush. Shared by every revalidator that hands off. Whether the hand-off
 * answered in time that it recorded them where every instance reads them.
 */
export async function handOffWithin(
  handoff: ExpiryHandoff,
  tags: string[],
  reason: string
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timedOut = new Promise<"timed-out">(resolve => {
      timer = setTimeout(() => resolve("timed-out"), HANDOFF_TIMEOUT_MS);
      timer.unref?.();
    });
    const answer = await Promise.race([
      Promise.resolve(handoff.handOff(tags, reason)),
      timedOut,
    ]);
    if (answer === "timed-out") {
      consoleLogger.error(
        `[nextly] the cache expiry hand-off did not answer within ${HANDOFF_TIMEOUT_MS} ms: ${tags.join(", ")}`
      );
      // It may still take them, but it may not: keep them for the next flush
      // too, and retry them, since a quiet process may make no next flush.
      holdFailedRecord(tags);
      return false;
    }
    return answer === true;
  } catch (error) {
    consoleLogger.error(
      `[nextly] the cache expiry hand-off failed: ${error instanceof Error ? error.message : String(error)}`
    );
    // Not lost with the hand-off: the next flush in this process drains them.
    holdForNextFlush(tags);
    return false;
  } finally {
    clearTimeout(timer);
  }
}
