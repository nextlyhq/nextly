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
 * @module domains/versions/version-watch
 */
import { AsyncLocalStorage } from "node:async_hooks";

import type { VersionRef } from "./versions-repository";

/** @experimental A durable version a write recorded: its number and language. */
export interface RecordedVersion {
  readonly versionNo: number;
  readonly locale: string | null;
}

interface Watch {
  readonly ref: VersionRef;
  readonly recorded: RecordedVersion[];
}

const watching = new AsyncLocalStorage<Watch>();

/**
 * Runs `work`, and answers its result with every durable version recorded for
 * `ref` while it ran. A write that fails recorded nothing that stands.
 */
export async function watchVersions<T>(
  ref: VersionRef,
  work: () => Promise<T>
): Promise<{ result: T; versions: readonly RecordedVersion[] }> {
  const watch: Watch = { ref: { ...ref }, recorded: [] };
  const result = await watching.run(watch, work);
  return { result, versions: Object.freeze([...watch.recorded]) };
}

/** Notes a durable version recorded for `ref`, where a watch of it is open. */
export function noteVersionRecorded(
  ref: VersionRef,
  version: {
    versionNo: number | null;
    isAutosave: boolean;
    locale?: string | null;
  }
): void {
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
  watch.recorded.push(
    Object.freeze({
      versionNo: version.versionNo,
      locale: version.locale ?? null,
    })
  );
}
