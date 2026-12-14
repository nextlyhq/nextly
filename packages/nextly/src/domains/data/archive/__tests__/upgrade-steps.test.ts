/**
 * Older archives are brought up to this format version step by step.
 *
 * Version 1 is the first, so the real list is empty. The framework is shown
 * with a fixture step from a pretend version 0, whose manifest and entry
 * lines spell two things differently from version 1: the archive written in
 * it is opened, and the reader answers version 1's manifest and lines.
 */
import { Readable } from "node:stream";

import { describe, expect, it } from "vitest";

import {
  ARCHIVE_FORMAT_VERSION,
  contentPartPath,
  MANIFEST_PATH,
} from "../format";
import { openArchive } from "../read-archive";
import {
  ARCHIVE_UPGRADE_STEPS,
  upgradeFrom,
  type ArchiveUpgradeStep,
} from "../upgrade-steps";

import {
  entry,
  fixtureArchive,
  sha256Of,
  tarFiles,
  tarOf,
} from "./helpers/fixture-archive";

/** Version 0 called `madeAt` `exportedAt`, and an entry's `values` `fields`. */
const FROM_ZERO: ArchiveUpgradeStep = {
  from: 0,
  manifest: ({ exportedAt, ...rest }) => ({
    ...rest,
    madeAt: exportedAt,
    formatVersion: 1,
  }),
  value: (kind, value) => {
    if (kind !== "content" || typeof value !== "object" || value === null) {
      return value;
    }
    const { fields, ...rest } = value as Record<string, unknown>;
    return { ...rest, values: fields };
  },
};

/** The fixture archive as version 0 would have written it. */
async function versionZeroArchive(): Promise<Buffer> {
  const { bytes } = await fixtureArchive();
  const path = contentPartPath("posts", 1);
  const files = await tarFiles(bytes);
  const { values, ...line } = entry("p1", "Hello");
  const body = Buffer.from(`${JSON.stringify({ ...line, fields: values })}\n`);
  return tarOf(
    files.map(file => {
      if (file.name === path) return { ...file, body };
      if (file.name !== MANIFEST_PATH) return file;
      const { madeAt, ...manifest } = JSON.parse(
        file.body.toString("utf8")
      ) as Record<string, unknown>;
      return {
        ...file,
        body: Buffer.from(
          JSON.stringify({
            ...manifest,
            formatVersion: 0,
            exportedAt: madeAt,
            parts: (manifest.parts as Array<Record<string, unknown>>).map(
              part =>
                part.path === path
                  ? { ...part, sha256: sha256Of(body), bytes: body.length }
                  : part
            ),
          })
        ),
      };
    })
  );
}

describe("the upgrade steps", () => {
  it("has a step for every version before this one", () => {
    for (let version = 1; version < ARCHIVE_FORMAT_VERSION; version++) {
      expect(
        ARCHIVE_UPGRADE_STEPS.some(step => step.from === version),
        `from ${version}`
      ).toBe(true);
    }
    expect(() => upgradeFrom(1)).not.toThrow();
  });

  it("opens an archive of an earlier version as this version reads it", async () => {
    const opened = await openArchive(
      Readable.from([await versionZeroArchive()]),
      {
        steps: [FROM_ZERO],
      }
    );
    expect(opened.writtenIn).toBe(0);
    expect(opened.manifest.formatVersion).toBe(ARCHIVE_FORMAT_VERSION);
    expect(opened.manifest.madeAt).toBe("2026-12-01T09:30:00.000Z");
    const lines: unknown[] = [];
    for await (const each of opened.entries()) {
      if (each.type === "lines")
        for await (const line of each.lines) lines.push(line);
    }
    expect(lines).toEqual([entry("p1", "Hello")]);
  });

  it("refuses an earlier version no chain of steps reaches", async () => {
    await expect(
      openArchive(Readable.from([await versionZeroArchive()]))
    ).rejects.toMatchObject({
      logContext: expect.objectContaining({
        reason: "archive-version-no-step",
      }),
    });
  });

  it("runs the steps in order, each on what the one before wrote", () => {
    const seen: number[] = [];
    const step = (from: number): ArchiveUpgradeStep => ({
      from,
      manifest: manifest => {
        seen.push(from);
        return { ...manifest, formatVersion: from + 1 };
      },
    });
    const upgrade = upgradeFrom(0, [step(2), step(0), step(1)], 3);
    expect(upgrade.manifest({ formatVersion: 0 })).toEqual({
      formatVersion: 3,
    });
    expect(seen).toEqual([0, 1, 2]);
  });

  it("refuses a version newer than this release reads", () => {
    expect(() => upgradeFrom(ARCHIVE_FORMAT_VERSION + 1)).toThrow(
      expect.objectContaining({ code: "INVALID_INPUT" })
    );
  });
});
