/**
 * Bringing an archive made by an earlier format version up to this one as it
 * is read.
 *
 * Each step reads one version and writes the next: it rewrites the manifest,
 * and each value of each part (a line, or a whole JSON part), as that version
 * wrote them. Reading an archive of version `n` runs the steps from `n` to
 * this release's version in order, so one step is written per change to the
 * format, and never one per pair of versions. A release that changes the
 * format adds its step here, with the archive its previous release wrote as
 * the step's test.
 *
 * Steps run on what the archive holds after its checksums are checked, and
 * before the values are checked against this version's schemas: the bytes
 * are checked as they were written, and the values as this release reads them.
 *
 * Version 1 is the first, so there are no steps yet.
 *
 * @module domains/data/archive/upgrade-steps
 */
import { NextlyError } from "../../../errors/nextly-error";

import { ARCHIVE_FORMAT_VERSION } from "./format";

/** A JSON object as an archive holds it, before it is checked. */
export type RawObject = Record<string, unknown>;

/** One change of the format: from version `from` to `from + 1`. */
export interface ArchiveUpgradeStep {
  /** The version this step reads. */
  readonly from: number;
  /** The manifest as `from` writes it, as `from + 1` writes it. */
  manifest(manifest: RawObject): RawObject;
  /**
   * One value of a part as `from` writes it, as `from + 1` writes it: a line
   * of an NDJSON part, or a whole JSON part. `kind` is the part's kind as the
   * `from` manifest names it. A step that leaves values as they are omits it.
   */
  value?(kind: string, value: unknown): unknown;
}

/** Every step, oldest first. */
export const ARCHIVE_UPGRADE_STEPS: readonly ArchiveUpgradeStep[] = [];

/** How an archive of one version is brought up to the current one. */
export interface ArchiveUpgrade {
  /** The version the archive was written in. */
  readonly from: number;
  /** The manifest as the current version writes it. */
  manifest(manifest: RawObject): RawObject;
  /**
   * A value of a part as the current version writes it, by the part's kind
   * as the archive's own manifest names it.
   */
  value(kind: string, value: unknown): unknown;
}

/**
 * The steps that take an archive of version `from` to `current`, chained.
 *
 * @throws {NextlyError} `INVALID_INPUT` for an archive newer than `current`,
 *   which an older release cannot know how to read, or one no chain of steps
 *   reaches.
 */
export function upgradeFrom(
  from: number,
  steps: readonly ArchiveUpgradeStep[] = ARCHIVE_UPGRADE_STEPS,
  current: number = ARCHIVE_FORMAT_VERSION
): ArchiveUpgrade {
  if (!Number.isInteger(from) || from < 0) {
    throw NextlyError.invalidInput({
      message: "This file names no archive format version Nextly knows.",
      logContext: { reason: "archive-version-invalid", from },
    });
  }
  if (from > current) {
    throw NextlyError.invalidInput({
      message: `This file was made by a newer release of Nextly (archive format ${from}; this release reads up to ${current}). Update Nextly to open it.`,
      logContext: { reason: "archive-version-newer", from, current },
    });
  }
  const chain: ArchiveUpgradeStep[] = [];
  for (let version = from; version < current; version++) {
    const step = steps.find(each => each.from === version);
    if (step === undefined) {
      throw NextlyError.invalidInput({
        message: `This release of Nextly cannot open archive format ${from}.`,
        logContext: {
          reason: "archive-version-no-step",
          from,
          missing: version,
        },
      });
    }
    chain.push(step);
  }
  return {
    from,
    manifest: manifest => chain.reduce((m, step) => step.manifest(m), manifest),
    value: (kind, value) => {
      let out = value;
      for (const step of chain) {
        // Each step is handed the value as the version before it wrote it.
        out = step.value ? step.value(kind, out) : out;
      }
      return out;
    },
  };
}
