/**
 * The trash ends the life of each entry a removed record's deletion took,
 * but not of one whose id an entry holds again now: that id lives a life of
 * its own. Whether it is held again is asked as the database compares ids.
 * MySQL compares text without case, so an entry made since under the id in
 * other case holds it, and its read answers the id in its own spelling.
 *
 * What would separate this from a plausibly broken check: one that compares
 * the stored spelling to the kept one as written, and so ends the history of
 * an entry that still exists on MySQL; and one that folds case on a database
 * that compares ids as written, where the two are different entries.
 */
import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { beforeEach, describe, expect, it, vi } from "vitest";

const recorded = vi.hoisted(() => ({ ids: [] as string[] }));

vi.mock("../../content-events/write-event", () => ({
  recordWriteEvent: async (
    _tx: unknown,
    _deps: unknown,
    event: { subject: { id: string } }
  ) => {
    recorded.ids.push(event.subject.id);
  },
}));

import { endMemberLives } from "../end-member-lives";
import type { DeletedWithEntry, TrashListItem } from "../trash-records";

/** A transaction whose table holds one row, under `storedId`. */
function txHolding(storedId: string): TransactionContext {
  return {
    select: async () => [{ id: storedId }],
  } as unknown as TransactionContext;
}

async function endOn(dialect: "mysql" | "postgresql", storedId: string) {
  const member: DeletedWithEntry = {
    collection: "books",
    collectionId: "c1",
    entryId: "book-a",
  };
  await endMemberLives(
    txHolding(storedId),
    { getCapabilities: () => ({ dialect }) } as never,
    [{ id: "t1" } as TrashListItem],
    {
      deletedWith: new Map([["t1", [member]]]),
      collectionsNow: new Map([
        [member, { slug: "books", tableName: "dc_books" }],
      ]),
    },
    { actor: { type: "system" } as never }
  );
  return recorded.ids;
}

beforeEach(() => {
  recorded.ids = [];
});

describe("ending the lives of the entries a removed record took", () => {
  it("leaves one whose id an entry holds again in other case on MySQL", async () => {
    expect(await endOn("mysql", "BOOK-A")).toEqual([]);
  });

  it("ends one whose id only another spelling holds where ids compare as written", async () => {
    expect(await endOn("postgresql", "BOOK-A")).toEqual(["book-a"]);
  });

  it("leaves one whose id an entry holds again as written", async () => {
    expect(await endOn("postgresql", "book-a")).toEqual([]);
  });
});
