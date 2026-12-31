/**
 * Which trash records a write that brings an entry back under its id finds,
 * and which life it goes on with: a unit test over a transaction that keeps
 * trash rows in memory and answers the where clause the read names.
 *
 * What would separate a sound read from a broken one: a media file's record
 * of the same id, or a record kept for another collection made under the
 * slug, taken as the entry's; a lock not asked for, or taken in another order
 * than an emptying takes records in; a deletion that took others missed; and,
 * of two records, the life of the earlier deletion reopened because the two
 * were trashed within one second.
 *
 * @module domains/trash/__tests__/untrash-for-write.test
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { CONTENT_EVENTS_TABLE } from "../../../schemas/content-events";
import {
  findTrashedForWrite,
  IN_TRASH_WITH_OTHERS,
  refuseWriteOverOthers,
  untrashForWrite,
} from "../untrash-for-write";

type Clause = {
  and?: Clause[];
  or?: Clause[];
  column?: string;
  op?: string;
  value?: unknown;
};

/** Whether `row` meets `clause`, for the operators the read names. */
function meets(row: Record<string, unknown>, clause: Clause): boolean {
  if (clause.and) return clause.and.every(each => meets(row, each));
  if (clause.or) return clause.or.some(each => meets(row, each));
  const value = row[clause.column ?? ""];
  switch (clause.op) {
    case "=":
      return value === clause.value;
    case "IN":
      return (clause.value as unknown[]).includes(value);
    case "IS NULL":
      return value === null || value === undefined;
    default:
      throw new Error(`the fake does not answer ${clause.op}`);
  }
}

const AT = new Date("2026-11-01T00:00:00.000Z");

/** A trash row of `itemId`, as the table keeps it. */
function row(
  id: string,
  fields: Partial<Record<string, unknown>> = {}
): Record<string, unknown> {
  return {
    id,
    kind: "entry",
    scopeSlug: "notes",
    collectionId: "notes-now",
    itemId: "entry-1",
    deletedEventId: `deleted-${id}`,
    trashedAt: AT,
    stored: JSON.stringify({ tables: [], links: [], document: {} }),
    ...fields,
  };
}

/** A transaction over `rows`, noting each read's options, delete and update. */
function memoryTx(rows: Record<string, unknown>[]) {
  const reads: {
    where?: Clause;
    forUpdate?: boolean;
    orderBy?: { column: string; direction?: string }[];
  }[] = [];
  const deleted: unknown[] = [];
  const updated: { table: string; where: Clause }[] = [];
  const tx = {
    select: async (
      _table: string,
      options: { where?: Clause; forUpdate?: boolean }
    ) => {
      reads.push(options);
      return rows.filter(each => !options.where || meets(each, options.where));
    },
    delete: async (_table: string, where: Clause) => {
      deleted.push(where.and?.[0]?.value);
      return 1;
    },
    update: async (table: string, _data: unknown, where: Clause) => {
      updated.push({ table, where });
      return [];
    },
  } as unknown as TransactionContext;
  return { tx, reads, deleted, updated };
}

const hasTable = { tableExistsThrough: async () => true };

describe("findTrashedForWrite", () => {
  it("finds the entry's records of its collection now, locked, leaving a file's and another collection's", async () => {
    const { tx, reads } = memoryTx([
      row("kept-now"),
      // Kept before records named their collection: judged by the slug.
      row("kept-unnamed", { collectionId: null }),
      // A media file trashed under the same id.
      row("a-file", { kind: "media" }),
      // A collection deleted and made again under the slug kept this one.
      row("kept-before", { collectionId: "notes-before" }),
      row("another-slug", { scopeSlug: "pages" }),
      row("another-entry", { itemId: "entry-2" }),
    ]);

    const found = await findTrashedForWrite(tx, hasTable, {
      collection: "notes",
      collectionId: "notes-now",
      itemId: "entry-1",
    });

    expect(found?.records.map(record => record.id)).toEqual([
      "kept-now",
      "kept-unnamed",
    ]);
    expect(found?.tookOthers).toBe(false);
    expect(reads).toHaveLength(1);
    expect(reads[0].forUpdate).toBe(true);
    // Locked by id alone, the order an emptying and the daily clean-up take
    // records in, so neither crosses the write on one entry's records.
    expect(reads[0].orderBy).toEqual([{ column: "id", direction: "asc" }]);
  });

  it("judges by the slug alone a collection with no registry id", async () => {
    const { tx } = memoryTx([
      row("kept-before", { collectionId: "notes-before" }),
    ]);

    const found = await findTrashedForWrite(tx, hasTable, {
      collection: "notes",
      itemId: "entry-1",
    });

    expect(found?.records.map(record => record.id)).toEqual(["kept-before"]);
  });

  it("says where a record's deletion took other entries with it, and refuses a write over it", async () => {
    const { tx } = memoryTx([
      row("a-group", {
        stored: {
          tables: [],
          links: [],
          document: {},
          deletedWith: [{ collection: "books", entryId: "book-1" }],
        },
      }),
    ]);

    const found = await findTrashedForWrite(tx, hasTable, {
      collection: "notes",
      itemId: "entry-1",
    });

    expect(found?.tookOthers).toBe(true);
    let refusal: unknown;
    try {
      refuseWriteOverOthers(found);
    } catch (error: unknown) {
      refusal = error;
    }
    expect(NextlyError.isValidation(refusal)).toBe(true);
    const issues = (refusal as NextlyError).publicData as {
      errors: { path: string; code: string; message: string }[];
    };
    expect(issues.errors).toEqual([
      { path: "id", code: IN_TRASH_WITH_OTHERS, message: expect.any(String) },
    ]);
    expect(issues.errors[0].message).not.toContain("books");
  });

  it("finds nothing, reading nothing, where the trash table is not there yet", async () => {
    const { tx, reads } = memoryTx([row("kept-now")]);

    const found = await findTrashedForWrite(
      tx,
      { tableExistsThrough: async () => false },
      { collection: "notes", itemId: "entry-1" }
    );

    expect(found).toBeUndefined();
    expect(reads).toEqual([]);
    expect(() => refuseWriteOverOthers(found)).not.toThrow();
  });
});

describe("untrashForWrite", () => {
  it("removes every record and goes on with the life of the latest deletion, whatever order they were read in", async () => {
    const { tx, deleted, updated } = memoryTx([]);
    // Event ids are time-ordered: the second deletion's is the greater. Read
    // in the list's order, a tie on `trashedAt` can put it second.
    const earlier = "01a2a2bc-cdae-7000-8000-000000000001";
    const later = "01a2a2bc-cdb4-7000-8000-000000000002";

    await untrashForWrite(tx, {
      item: { collection: "notes", itemId: "entry-1" },
      records: [
        { id: "first-record", deletedEventId: earlier },
        { id: "second-record", deletedEventId: later },
        { id: "unnamed-record", deletedEventId: null },
      ],
      tookOthers: false,
    });

    expect(deleted).toEqual([
      "first-record",
      "second-record",
      "unnamed-record",
    ]);
    // The deletion first stops ending the entry: the later one, only.
    expect(updated[0]).toEqual({
      table: CONTENT_EVENTS_TABLE,
      where: { and: [{ column: "id", op: "=", value: later }] },
    });
    expect(
      updated.flatMap(update => update.where.and?.map(each => each.value))
    ).not.toContain(earlier);
  });
});
