/**
 * How core asks a save to stay a draft: one that would change what visitors see is refused with
 * nothing written (`refuseSaveGoingLive`), whatever its hooks do to it.
 *
 * The Direct API's `create`, `update` and `updateSingle` read the request off a key that is a symbol
 * only this module makes. Nothing exports it from the package, so it is in no public type, and a
 * body or an argument that arrives as JSON can't hold it.
 *
 * It covers the save itself: neither another save its hooks make, nor a release that falls due
 * later.
 *
 * @module domains/versions/stays-draft
 */
import {
  releaseVisibilityFor,
  type RevealQuery,
} from "../releases/release-visibility";
import type { ReleasesDbApi } from "../releases/releases-repository";

const STAYS_DRAFT: unique symbol = Symbol("nextly.stays-draft");

/** A Direct API call's arguments, asking that what it saves stays a draft. */
export function stayingDraft<T extends object>(args: T): T {
  return { ...args, [STAYS_DRAFT]: true };
}

/** Whether a Direct API call's arguments ask that what it saves stays a draft. */
export function asksToStayDraft(args: object): boolean {
  return (args as { [STAYS_DRAFT]?: unknown })[STAYS_DRAFT] === true;
}

/**
 * Whether a release whose time has come shows this document to visitors though its row still says
 * draft, as every public read asks it. Read on the pool: asked before the save's transaction opens.
 */
export async function shownByDueRelease(
  db: ReleasesDbApi,
  document: Omit<RevealQuery, "now"> & { entryId: string }
): Promise<boolean> {
  const { entryId, ...scope } = document;
  const { reveal } = await releaseVisibilityFor(db).decisions({
    ...scope,
    now: new Date(),
  });
  return reveal.includes(entryId);
}
