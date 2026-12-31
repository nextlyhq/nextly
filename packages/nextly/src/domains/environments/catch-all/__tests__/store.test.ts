/**
 * The catch-all address as stored: set, read back, removed, refused when it
 * is not one mailbox, and read as none when the stored value can't be read,
 * so a staging site then writes to the log rather than guessing.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../../../../errors";
import {
  isCatchAllAddress,
  readCatchAllAddress,
  setCatchAllAddress,
} from "../store";

/** A meta store kept in a map, as `MetaService` reads and writes it. */
function memoryMeta(initial: Record<string, unknown> = {}) {
  const rows = new Map<string, unknown>(Object.entries(initial));
  const executors: unknown[] = [];
  return {
    rows,
    executors,
    get: <T>(key: string): Promise<T | null> =>
      Promise.resolve((rows.has(key) ? rows.get(key) : null) as T | null),
    upsert: (key: string, value: unknown, executor?: unknown) => {
      executors.push(executor);
      // Stored as JSON and read back, as the table does.
      rows.set(key, JSON.parse(JSON.stringify(value)));
      return Promise.resolve();
    },
    delete: (key: string, executor?: unknown) => {
      executors.push(executor);
      rows.delete(key);
      return Promise.resolve();
    },
  };
}

describe("the catch-all address's store", () => {
  it("reads none where none is set", async () => {
    expect(await readCatchAllAddress(memoryMeta())).toBeNull();
  });

  it("reads back the address it set, trimmed, under one row", async () => {
    const meta = memoryMeta();
    expect(await setCatchAllAddress(meta, "  qa@harborcafe.com ")).toBe(
      "qa@harborcafe.com"
    );
    expect(await readCatchAllAddress(meta)).toBe("qa@harborcafe.com");
    expect([...meta.rows.keys()]).toEqual(["site.catch-all-address"]);
  });

  it("writes on the executor it is handed, so the change joins a transaction", async () => {
    const meta = memoryMeta();
    const tx = { transaction: true };
    await setCatchAllAddress(meta, "qa@harborcafe.com", tx);
    await setCatchAllAddress(meta, null, tx);
    expect(meta.executors).toEqual([tx, tx]);
  });

  it.each([null, "", "   "])("removes the address for %j", async value => {
    const meta = memoryMeta();
    await setCatchAllAddress(meta, "qa@harborcafe.com");
    expect(await setCatchAllAddress(meta, value)).toBeNull();
    expect(await readCatchAllAddress(meta)).toBeNull();
    // The row stays, holding nothing: a change locks it to take its turn.
    expect([...meta.rows]).toEqual([["site.catch-all-address", null]]);
  });

  it.each([
    "not an address",
    "QA <qa@harborcafe.com>",
    "qa@harborcafe.com, dev@harborcafe.com",
    "qa@harbor\r\ncafe.com",
    `${"a".repeat(250)}@x.io`,
  ])("refuses %j and keeps what was set", async value => {
    const meta = memoryMeta();
    await setCatchAllAddress(meta, "qa@harborcafe.com");
    const refused = await setCatchAllAddress(meta, value).catch(
      (error: unknown) => error
    );
    expect(NextlyError.is(refused)).toBe(true);
    expect((refused as NextlyError).code).toBe("VALIDATION_ERROR");
    expect(await readCatchAllAddress(meta)).toBe("qa@harborcafe.com");
  });

  it.each([
    ["a bare string", "qa@harborcafe.com"],
    ["no address", {}],
    ["an address that is not one", { address: "QA <qa@harborcafe.com>" }],
    ["an address of another type", { address: 42 }],
  ])("reads %s, as stored, as no address", async (_name, stored) => {
    expect(
      await readCatchAllAddress(
        memoryMeta({ "site.catch-all-address": stored })
      )
    ).toBeNull();
  });

  it("takes one plain mailbox, as an email can be sent to it", () => {
    expect(isCatchAllAddress("qa@harborcafe.com")).toBe(true);
    expect(isCatchAllAddress("dev@localhost")).toBe(true);
    expect(isCatchAllAddress(undefined)).toBe(false);
  });
});
