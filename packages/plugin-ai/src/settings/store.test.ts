/**
 * The seen-set store's claim: a generation another start already added
 * answers false, and any other failure to add it is thrown, so it is
 * reported rather than read as a change recorded elsewhere.
 */
import type { PluginContext } from "@nextlyhq/plugin-sdk";
import { describe, expect, it } from "vitest";

import { seenSetStore } from "./store";

/** A database whose insert fails, and whose read finds the key or not. */
function failingInsert(found: boolean): PluginContext["db"] {
  // Not there when the claim looks, so it goes on to add it; read back after.
  let looks = 0;
  const chain = {
    where: () => chain,
    orderBy: () => chain,
    first: () =>
      Promise.resolve(looks++ > 0 && found ? { key: "provider-set:x" } : null),
  };
  const db = {
    table: () => ({ key: "key" }),
    select: () => chain,
    insert: () => Promise.reject(new Error("The connection dropped.")),
    delete: () => chain,
    transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
  };
  return db as unknown as PluginContext["db"];
}

const SET = { providers: [] };

describe("claiming a generation", () => {
  it("answers false when the generation is there: another start added it", async () => {
    await expect(seenSetStore(failingInsert(true)).claim(2, SET)).resolves.toBe(
      false
    );
  });

  it("throws any other failure to add it, so it is reported", async () => {
    await expect(
      seenSetStore(failingInsert(false)).claim(2, SET)
    ).rejects.toThrow("The connection dropped.");
  });
});
