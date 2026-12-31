/**
 * A `.nextly` archive never holds a site's stamp or its site ID, and a file
 * that does is refused rather than read.
 *
 * The writer reads a small site held in memory whose database keeps a stamp,
 * so the stamp is there for a writer to find: the control reads it back and
 * finds each of its values. The archive written from that site is then read
 * entry by entry, the manifest first, and none of the stamp's values is in
 * any of them, while the site's name, which moves with content, is.
 */
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import { beforeAll, describe, expect, it, vi } from "vitest";

import { loadDialectTables } from "../../../database/dialect-tables";
import { NextlyError } from "../../../errors/nextly-error";
import {
  bytesOf,
  fixtureArchive,
  tarFiles,
  tarOf,
} from "../../data/archive/__tests__/helpers/fixture-archive";
import { stubSite, T0 } from "../../data/archive/__tests__/helpers/stub-site";
import { MANIFEST_PATH } from "../../data/archive/format";
import { openArchive } from "../../data/archive/read-archive";
import type { ArchiveDb, Row } from "../../data/archive/site/core-rows";
import { writeSiteArchive } from "../../data/archive/site/site-archive";
import { findSeededSecrets } from "../../data/secrets/scan";
import { siteRecordSchema } from "../stamp/shape";

// The versions API resolves a collection's current schema through the
// service container, which a unit test does not start: here it answers the
// stub site's schema instead.
vi.mock("../../../api/versions-access", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  currentRedactionSchema: (
    await import("../../data/archive/__tests__/helpers/stub-site")
  ).stubRedactionSchema,
}));

beforeAll(async () => {
  await loadDialectTables("sqlite");
});

/** The stamp's values, each long and unique enough to be found only where it was put. */
const STAMP = {
  siteId: `site-${randomUUID()}`,
  storageFingerprint: `storage-${randomUUID()}`,
  databaseFingerprint: `database-${randomUUID()}`,
  hostProject: `project-${randomUUID()}`,
};

/** The stamp's row in `nextly_meta`, under the key its store writes. */
const STAMP_ROW: Row = {
  key: "site.stamp",
  value: JSON.stringify(
    siteRecordSchema.parse({
      v: 1,
      stamp: {
        environment: "production",
        environmentSource: "host",
        siteId: STAMP.siteId,
        stampedAt: T0,
        stampedBy: "migrate",
        hostProject: { host: "vercel", id: STAMP.hostProject },
        storageFingerprint: STAMP.storageFingerprint,
        databaseFingerprint: STAMP.databaseFingerprint,
        adoptedFrom: null,
      },
      developmentMark: null,
    })
  ),
  updatedAt: new Date(T0),
};

const SEEDS = Object.entries(STAMP).map(([label, value]) => ({ label, value }));

/** The stub site's database with the stamp's row in its `nextly_meta`. */
function withStamp(db: ArchiveDb): ArchiveDb {
  return {
    ...db,
    select: <T>(table: string, options?: Parameters<ArchiveDb["select"]>[1]) =>
      table === "nextly_meta"
        ? Promise.resolve([STAMP_ROW] as T[])
        : db.select<T>(table, options),
  };
}

describe("the stamp and a .nextly archive", () => {
  it("is never written into the archive's manifest or any of its parts", async () => {
    const { source } = stubSite();
    const db = withStamp(source.db);
    // The control: the stamp is in the site's database, where the scan
    // finds each of its values.
    const stored = await db.select<Row>("nextly_meta", {});
    expect(
      new Set(
        findSeededSecrets(
          [{ where: "nextly_meta", content: JSON.stringify(stored) }],
          SEEDS
        ).map(found => found.label)
      )
    ).toEqual(new Set(Object.keys(STAMP)));

    const written = await writeSiteArchive(
      { ...source, db },
      {
        history: true,
        mediaFiles: true,
        readAs: { overrideAccess: true },
        madeBy: null,
        madeFor: null,
      }
    );
    const bytes = await bytesOf(written.stream);
    const entries = await tarFiles(bytes);
    expect(entries[0]?.name).toBe(MANIFEST_PATH);
    // The source is named by its database alone: no site ID, no environment.
    expect(written.manifest.source).toEqual({ database: "sqlite" });
    const parts = entries.map(file => ({
      where: file.name,
      content: file.body,
    }));
    expect(findSeededSecrets(parts, SEEDS)).toEqual([]);
    // And the scan reads inside the archive: the schema part's hash, which
    // the manifest names, is there.
    expect(
      findSeededSecrets(parts, [
        { label: "schema hash", value: written.manifest.schemaHash },
      ])
    ).not.toEqual([]);
  });

  it("is refused when a file's manifest carries one, rather than read", async () => {
    const { bytes } = await fixtureArchive();
    const files = await tarFiles(bytes);
    for (const carried of [
      { siteId: STAMP.siteId },
      { environment: "production" },
    ]) {
      const tampered = files.map(file => {
        if (file.name !== MANIFEST_PATH) return file;
        const manifest = JSON.parse(file.body.toString("utf8")) as {
          source: Record<string, unknown>;
        };
        manifest.source = { ...manifest.source, ...carried };
        return { ...file, body: Buffer.from(JSON.stringify(manifest)) };
      });
      let refusal: unknown;
      try {
        await openArchive(Readable.from([await tarOf(tampered)]));
      } catch (error) {
        refusal = error;
      }
      expect(
        NextlyError.isCode(refusal, "INVALID_INPUT"),
        JSON.stringify(carried)
      ).toBe(true);
    }
  });
});
