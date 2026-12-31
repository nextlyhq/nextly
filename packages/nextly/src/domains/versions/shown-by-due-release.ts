/**
 * Whether a due release already shows a document whose row still says draft: a save that must stay
 * a draft (`./stays-draft`) is judged on what visitors see, not on the row alone.
 *
 * @module domains/versions/shown-by-due-release
 */
import {
  releaseVisibilityFor,
  type RevealQuery,
} from "../releases/release-visibility";
import type { ReleasesDbApi } from "../releases/releases-repository";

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
