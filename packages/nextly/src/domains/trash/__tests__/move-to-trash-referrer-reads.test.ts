/**
 * A delete drops the cached reads of every entry whose reference it clears,
 * judged from the rows as they stand when it removes them. On MySQL, at
 * REPEATABLE READ, a caller's transaction may have taken its snapshot before
 * another committed a new entry linking to one the delete takes: the capture
 * finds that link through the locking view, and the referrer reads must judge
 * the same committed rows, or the new entry's cached page keeps the link.
 *
 * What would separate this from a plausibly broken delete: one that hands the
 * referrer reads, or the registry lookup they ask, the transaction itself (no
 * `forShare` on MySQL), and one that locks on a dialect that does not need it.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  referrers: undefined as unknown,
  lookup: undefined as unknown,
}));

vi.mock("../capture-entry", async importOriginal => ({
  ...(await importOriginal<typeof import("../capture-entry")>()),
  // A captured entry that something refers to; its rows matter not here.
  captureEntry: async () => ({
    tables: [],
    incoming: [
      {
        sourceTable: "dc_notes",
        sourceIds: ["n1"],
        source: { kind: "collection", id: "c1" },
      },
    ],
  }),
}));

vi.mock("../capture-deleted-with", async importOriginal => ({
  ...(await importOriginal<typeof import("../capture-deleted-with")>()),
  captureDeletedWith: async () => ({ members: [], revalidation: undefined }),
}));

vi.mock("../referrers", async importOriginal => ({
  ...(await importOriginal<typeof import("../referrers")>()),
  // Each is handed the reads it would make; neither reads anything here.
  referrerIntents: async (reader: unknown) => {
    seen.referrers = reader;
    return [];
  },
  registryLookup: async (reader: unknown) => {
    seen.lookup = reader;
    return {};
  },
}));

vi.mock("../../../di/service-access", async importOriginal => ({
  ...(await importOriginal<typeof import("../../../di/service-access")>()),
  getService: () => ({ getAllDefinitionsOn: async () => [] }),
}));

import { moveEntryToTrash } from "../move-to-trash";

/** A transaction whose reads are recorded with the options they were given. */
function recordingTx(): { tx: TransactionContext; reads: unknown[] } {
  const reads: unknown[] = [];
  const tx = {
    select: async (_table: string, options: unknown) => {
      reads.push(options);
      return [];
    },
    insert: async () => undefined,
    getDrizzle: () => ({}),
  } as unknown as TransactionContext;
  return { tx, reads };
}

/** The options each of the referrer reads and the registry lookup reads with. */
async function referrerReadsOn(dialect: "mysql" | "postgresql") {
  const { tx, reads } = recordingTx();
  await moveEntryToTrash(
    tx,
    {
      tableExistsThrough: async () => true,
      getCapabilities: () => ({ dialect }),
    },
    {
      collection: "books",
      tableName: "dc_books",
      entryId: "b1",
      fields: [],
      sensitiveFields: [],
      document: {},
      actor: { type: "system" } as never,
    }
  );
  reads.length = 0;
  await (seen.referrers as TransactionContext).select("dc_notes", {});
  await (seen.lookup as TransactionContext).select("dynamic_collections", {});
  return reads;
}

afterEach(() => {
  seen.referrers = undefined;
  seen.lookup = undefined;
});

describe("the referrers a delete drops the cached reads of", () => {
  it("are read as they stand now on MySQL, through locking reads, registry included", async () => {
    expect(await referrerReadsOn("mysql")).toEqual([
      { forShare: true },
      { forShare: true },
    ]);
  });

  it("are read as the transaction reads where every read is current already", async () => {
    expect(await referrerReadsOn("postgresql")).toEqual([{}, {}]);
  });
});
