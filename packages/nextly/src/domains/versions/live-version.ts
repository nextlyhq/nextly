/**
 * The live document kept as a version of its own, for a document whose history
 * does not hold it: one written while it kept no versions, or whose live
 * values a migration or a write outside Nextly has changed since its last
 * version. A pending change that begins over it needs a version to have begun
 * from (`shared-publish-base`), and an editor one to go back to.
 *
 * It records what is live and changes nothing: no part of the document is
 * written by it, nobody is its author, and it is no save, so no event, review
 * or delivery comes of it. Its time is when the live content was last written,
 * so history never shows it as published just now, and never before the
 * version it follows, since history lists versions by time. It carries no name, which are people's to give, so
 * once no change needs it, retention may remove it as any other.
 *
 * @module domains/versions/live-version
 */
import type { AssembleDocumentParts } from "./assemble-document";
import { captureInTx } from "./capture-in-tx";
import { NO_PART } from "./changed-parts";
import type { VersionsDbApi } from "./db-api";
import type { VersionCaptureService } from "./version-capture-service";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/** A stored time as a date, or undefined where it holds none. */
function writtenAt(value: unknown): Date | undefined {
  if (
    !(value instanceof Date) &&
    typeof value !== "string" &&
    typeof value !== "number"
  ) {
    return undefined;
  }
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/**
 * Record the live document as a version, inside `tx`, and answer its number.
 *
 * No retention runs here: the save it is recorded for captures its own version
 * next, whose pass trims once, with this one kept by its change's pin.
 *
 * @param args.contentStatus The status the document has in this language.
 * @param args.parts The live document's parts, as any version's are given.
 */
export async function captureLiveVersion(
  tx: VersionsDbApi,
  capture: VersionCaptureService,
  args: {
    ref: VersionRef;
    locale: string | null;
    contentStatus: unknown;
    parts: AssembleDocumentParts;
  }
): Promise<number | null> {
  const written = writtenAt(args.parts.parentRow.updatedAt);
  const newest = await new VersionsRepository(tx).findNewest(args.ref);
  const follows = writtenAt(newest?.createdAt);
  const createdAt = written && follows && follows > written ? follows : written;
  const { versionNo } = await captureInTx(tx, capture, {
    ref: args.ref,
    locale: args.locale,
    contentStatus: args.contentStatus,
    parts: args.parts,
    createdBy: null,
    ...(createdAt ? { createdAt } : {}),
    changedParts: NO_PART,
    // A pending change exists only under the Draft/Published lifecycle.
    lifecycle: true,
  });
  return versionNo;
}
