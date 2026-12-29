import type { TransactionContext } from "@nextlyhq/adapter-drizzle/types";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NextlyError } from "../../../errors/nextly-error";
import { isWriteIntegrityFailure } from "../../../shared/write-integrity";

// Every type holds an address here, and each entry holds one in English, so
// the re-claim reaches its read of the entry and its record.
vi.mock("../address-phase", async importOriginal => ({
  ...(await importOriginal<typeof import("../address-phase")>()),
  typeHasAddress: () => Promise.resolve(true),
}));
vi.mock("../held-addresses", async importOriginal => ({
  ...(await importOriginal<typeof import("../held-addresses")>()),
  readEveryLanguage: () => Promise.resolve(new Map()),
  heldIn: () => Promise.resolve([{ locale: "en", path: "/go/x" }]),
}));

import { addParticipant, removeParticipant } from "../participants";
import { reclaimRestored } from "../trash-addresses";

const participant = {
  holderOf: vi.fn(() => Promise.resolve(null)),
  record: vi.fn(() => Promise.resolve()),
};
const tx = { getDrizzle: () => ({}) } as unknown as TransactionContext;

afterEach(() => {
  removeParticipant(participant);
  vi.clearAllMocks();
});

describe("a restore's re-claim of public addresses", () => {
  it("fails the restore, naming nothing, where an entry of a type that holds an address reads as nothing", async () => {
    addParticipant(participant, "plugin:test");
    // Read as holding nothing, the entry would come back live with its
    // address unclaimed; the re-claim refuses to judge it instead.
    const failure = await reclaimRestored(tx, [
      { collection: "links", id: "1", read: () => Promise.resolve(undefined) },
    ]).then(
      () => "restored",
      (error: unknown) => error
    );

    expect(NextlyError.is(failure)).toBe(true);
    expect(NextlyError.is(failure) && failure.code).toBe("INTERNAL_ERROR");
    expect(isWriteIntegrityFailure(failure)).toBe(true);
    expect(participant.record).not.toHaveBeenCalled();
  });

  it("records each restored entry by its title, as a save labels it", async () => {
    addParticipant(participant, "plugin:test");

    await reclaimRestored(tx, [
      {
        collection: "links",
        id: "1",
        read: () => Promise.resolve({ title: "Go somewhere" }),
      },
    ]);

    expect(participant.record).toHaveBeenCalledWith(
      [
        {
          holder: { collection: "links", id: "1", label: "Go somewhere" },
          holds: [{ locale: "en", path: "/go/x" }],
        },
      ],
      tx,
      expect.anything()
    );
  });
});
