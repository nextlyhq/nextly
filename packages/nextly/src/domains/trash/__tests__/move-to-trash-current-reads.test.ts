/**
 * A delete keeps the entry's rows as they stand when it removes them. On
 * MySQL, at REPEATABLE READ, a transaction's plain reads answer from the
 * snapshot its first plain read took, so a save another transaction committed
 * since would be missed by the copy while the delete removed the saved row.
 * The capture therefore reads through the locking view (`lockingReads`), whose
 * every read takes the latest committed rows; elsewhere it reads as it did.
 *
 * What would separate this from a plausibly broken capture: one that reads on
 * the transaction itself (no `forShare` on MySQL), and one that locks on a
 * dialect that does not need it.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({ tx: undefined as unknown }));

vi.mock("../capture-entry", async importOriginal => ({
  ...(await importOriginal<typeof import("../capture-entry")>()),
  // The capture is handed the reads it would make; it keeps nothing here.
  captureEntry: async (tx: unknown) => {
    seen.tx = tx;
    return undefined;
  },
}));

// No relationship deletes other entries with this one: the catalogue reads
// that ask are left to the integration suites, which have a database.
vi.mock(
  "../../collections/services/entry-still-referenced",
  async importOriginal => ({
    ...(await importOriginal<
      typeof import("../../collections/services/entry-still-referenced")
    >()),
    entriesDeletedWith: async () => [],
  })
);

vi.mock("../../../di/service-access", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../di/service-access")>()),
  getService: () => ({ getAllDefinitionsOn: async () => [] }),
}));

import { PgDialect } from "drizzle-orm/pg-core";

import { lockingReads } from "../../../database/locking-reads";
import { currentReadLock } from "../capture-incoming";
import { moveEntryToTrash } from "../move-to-trash";

/** A transaction whose reads are recorded with the options they were given. */
function recordingTx(): { tx: TransactionContext; reads: unknown[] } {
  const reads: unknown[] = [];
  const tx = {
    select: async (_table: string, options: unknown) => {
      reads.push(options);
      return [];
    },
    getDrizzle: () => ({}),
  } as unknown as TransactionContext;
  return { tx, reads };
}

async function captureReadOn(dialect: "mysql" | "postgresql") {
  const { tx, reads } = recordingTx();
  await moveEntryToTrash(
    tx,
    {
      tableExistsThrough: async () => true,
      getCapabilities: () => ({ dialect }),
    },
    {
      collection: "posts",
      tableName: "dc_posts",
      entryId: "p1",
      fields: [],
      sensitiveFields: [],
      document: {},
      actor: { type: "system" } as never,
    }
  );
  await (seen.tx as TransactionContext).select("dc_posts", {});
  return reads;
}

afterEach(() => {
  seen.tx = undefined;
});

describe("the trash's copy of a deleted entry", () => {
  it("reads the rows as they stand now on MySQL, through locking reads", async () => {
    expect(await captureReadOn("mysql")).toEqual([{ forShare: true }]);
  });

  it("reads as the transaction does where every read is current already", async () => {
    expect(await captureReadOn("postgresql")).toEqual([{}]);
  });
});

describe("the capture's built statements", () => {
  /** The text a lock clause renders to. */
  const textOf = (tx: TransactionContext) =>
    new PgDialect().sqlToQuery(currentReadLock(tx)).sql;

  it("end with a shared lock through MySQL's locking view, as its own reads do", () => {
    const { tx } = recordingTx();
    expect(textOf(lockingReads(tx, "mysql"))).toBe(" FOR SHARE");
  });

  it("end with none on a transaction read as it is", () => {
    const { tx } = recordingTx();
    expect(textOf(lockingReads(tx, "postgresql"))).toBe("");
    expect(textOf(tx)).toBe("");
  });
});
