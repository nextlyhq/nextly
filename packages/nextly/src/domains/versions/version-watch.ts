/**
 * The versions one write recorded, as the write recorded them.
 *
 * A caller that must say something about the version its own save made (what
 * made it, who accepted it) can't find it afterwards by author and recency:
 * another save by the same person, or a second save running beside the first,
 * may have recorded the newest version by then. So the save runs inside
 * {@link watchVersions}, and every durable version recorded for its document
 * while it runs is noted ({@link noteVersionRecorded}, called where versions
 * are inserted) and handed back with its result.
 *
 * Only a version that stands is handed back. A write's transaction may be
 * tried again whole (a lost version-number race, a deadlock), and the attempt
 * that rolled back had inserted versions too, which a retry then takes again
 * or another write takes in its place. So a version is counted once the
 * transaction it was inserted in commits, never as it is inserted.
 *
 * @module domains/versions/version-watch
 */
import { AsyncLocalStorage } from "node:async_hooks";

import type { VersionRef } from "./versions-repository";

/** @experimental A durable version a write recorded: its number and language. */
export interface RecordedVersion {
  readonly versionNo: number;
  readonly locale: string | null;
}

/**
 * How a watch waits for the transaction a version was inserted in: the
 * database adapter's own commit hold and its question whether one is open.
 */
export interface VersionCommits {
  /**
   * Runs `effect` once the transaction enclosing the calling flow commits,
   * dropped with an attempt that rolls back; at once outside any transaction.
   */
  afterCommit(effect: () => unknown): Promise<void>;
  /** Whether the calling flow is inside a transaction that hasn't finished. */
  transactionOpenInFlow(): boolean;
}

interface Watch {
  readonly ref: VersionRef;
  readonly recorded: RecordedVersion[];
  /** Set where a version counts only once its own transaction commits. */
  readonly commits: VersionCommits | undefined;
}

const watching = new AsyncLocalStorage<Watch>();

/**
 * Runs `work`, and answers its result with every durable version recorded for
 * `ref` while it ran and kept: a write that fails recorded nothing that
 * stands, and an attempt of its transaction that rolled back and was tried
 * again counts for nothing either.
 *
 * `commits` is how a version waits for its transaction. Where the watch opens
 * outside any transaction, `work` runs its own, which may be tried again: a
 * version counts once its attempt commits, and the adapter's commit hold runs
 * before that transaction's call resolves, so before `work` does. Where it
 * opens inside one, `work` is a part of it and is never tried again by
 * itself (a retry is the outermost transaction's, which runs the caller's
 * work, and so a new watch, again): a version counts as it is inserted. With
 * no `commits`, every version counts as it is inserted.
 */
export async function watchVersions<T>(
  ref: VersionRef,
  work: () => Promise<T>,
  commits?: VersionCommits
): Promise<{ result: T; versions: readonly RecordedVersion[] }> {
  const watch: Watch = {
    ref: { ...ref },
    recorded: [],
    commits:
      commits === undefined || commits.transactionOpenInFlow()
        ? undefined
        : commits,
  };
  const result = await watching.run(watch, work);
  return { result, versions: Object.freeze([...watch.recorded]) };
}

/**
 * Notes a durable version recorded for `ref`, where a watch of it is open:
 * once the transaction it was inserted in commits, where the watch waits for
 * that ({@link watchVersions}).
 */
export async function noteVersionRecorded(
  ref: VersionRef,
  version: {
    versionNo: number | null;
    isAutosave: boolean;
    locale?: string | null;
  }
): Promise<void> {
  const watch = watching.getStore();
  if (
    watch === undefined ||
    version.isAutosave ||
    version.versionNo === null ||
    watch.ref.scopeKind !== ref.scopeKind ||
    watch.ref.scopeSlug !== ref.scopeSlug ||
    watch.ref.entryId !== String(ref.entryId)
  ) {
    return;
  }
  const recorded: RecordedVersion = Object.freeze({
    versionNo: version.versionNo,
    locale: version.locale ?? null,
  });
  if (watch.commits === undefined) {
    watch.recorded.push(recorded);
    return;
  }
  // Held until the insert's transaction commits, and dropped with an attempt
  // that rolls back, so a retried attempt's version is never handed back.
  await watch.commits.afterCommit(() => {
    watch.recorded.push(recorded);
  });
}
