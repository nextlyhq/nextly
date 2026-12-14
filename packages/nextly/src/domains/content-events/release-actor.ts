/**
 * The release a document's publish is recorded as, while a release's run
 * writes that document.
 *
 * A release's run writes each document through the ordinary publish path,
 * acting for the document's author, so the write is authorized and checked
 * exactly as that person's own publish would be. Only what the document's
 * history records as having made the publish differs: the release, by its id
 * and its name at that moment. That actor is carried beside the write rather
 * than through who the write acts as, so it can never widen what the write
 * may do.
 *
 * Pinned to one document: an event about any other document, such as one a
 * hook writes during the run, keeps its own actor. Every published or
 * unpublished event for the pinned document within the call is the release's,
 * a hook's further write to it included, because the run is what caused it.
 *
 * @module domains/content-events/release-actor
 */

import { AsyncLocalStorage } from "node:async_hooks";

import type { ContentEventSubject } from "./record";

/** The release a run's publish is recorded as. */
export interface PublishingRelease {
  id: string;
  /** The release's name as the run read it, kept with the event. */
  name: string | null;
}

/**
 * The actor a run's status-move events record: the release, by id and by its
 * name then: one of the shapes a content event's actor takes.
 */
export interface ReleaseContentEventActor {
  kind: "release";
  id: string;
  name: string | null;
}

/** The document the run is writing. */
export interface ReleaseEventTarget {
  scopeKind: "collection" | "single";
  scopeSlug: string;
  /** The entry, for a collection; a Single is matched on its slug. */
  entryId?: string;
}

interface PinnedRelease {
  release: PublishingRelease;
  target: ReleaseEventTarget;
}

const pinned = new AsyncLocalStorage<PinnedRelease>();

/**
 * Run `operation` with `release` recorded as the actor of the published and
 * unpublished events of `target` that it writes.
 */
export function runWithReleaseEventActor<T>(
  release: PublishingRelease,
  target: ReleaseEventTarget,
  operation: () => T
): T {
  return pinned.run({ release, target }, operation);
}

/**
 * The release `subject`'s status-move events are recorded as, or null when
 * no release run is writing that document here.
 */
export function releaseEventActorFor(
  subject: ContentEventSubject
): ReleaseContentEventActor | null {
  const pin = pinned.getStore();
  if (pin === undefined || subject.kind === "release") return null;
  const { target } = pin;
  if (subject.kind !== target.scopeKind) return null;
  if (subject.slug !== target.scopeSlug) return null;
  if (subject.kind === "collection" && subject.id !== target.entryId) {
    return null;
  }
  return { kind: "release", id: pin.release.id, name: pin.release.name };
}
