import { NextlyError } from "@nextlyhq/plugin-sdk";
import { describe, expect, it, vi } from "vitest";

import type { HostWrite } from "../host-rewrite/rewrite";

import { failedForAMoment, heldToItsPage } from "./one-page";

/** An error as a driver raises it: a code, and words that don't say it. */
function raised(code: string): Error {
  return Object.assign(new Error("the driver's words"), { code });
}

/** `error` as a save hands it on: wrapped twice, with no code of its own. */
function wrapped(error: Error): Error {
  return NextlyError.internal({
    cause: new Error("a failed query", { cause: error }),
  });
}

const write = {
  host: { kind: "entry", slug: "pages", id: "one", path: ["content"] },
} as unknown as HostWrite;

describe("a page's save that failed for a moment", () => {
  it.each([
    ["postgresql", "40P01"],
    ["postgresql", "40001"],
    ["postgresql", "57P01"],
    ["mysql", "ER_LOCK_DEADLOCK"],
    ["mysql", "ER_LOCK_WAIT_TIMEOUT"],
    ["mysql", "PROTOCOL_CONNECTION_LOST"],
    ["sqlite", "SQLITE_BUSY"],
    ["sqlite", "SQLITE_LOCKED"],
  ] as const)("is known by its code, on %s: %s", (dialect, code) => {
    expect(failedForAMoment(dialect, raised(code))).toBe(true);
    expect(failedForAMoment(dialect, wrapped(raised(code)))).toBe(true);
  });

  it("is not known by its words, nor is any other failure one", () => {
    for (const error of [
      new Error("deadlock detected; database is locked; lock wait timeout"),
      raised("23505"),
      wrapped(new Error("a broken hook")),
      "a thrown string",
    ]) {
      expect(failedForAMoment("postgresql", error)).toBe(false);
    }
  });

  it("is tried again, until it lands", async () => {
    const log = vi.fn();
    const save = vi
      .fn()
      .mockRejectedValueOnce(raised("SQLITE_BUSY"))
      .mockResolvedValue({ kind: "written" });
    const held = heldToItsPage(save, { dialect: "sqlite", log });

    expect(await held(write)).toEqual({ kind: "written" });
    expect(save).toHaveBeenCalledTimes(2);
    expect(log).not.toHaveBeenCalled();
  });

  it("says an earlier try may have landed, unless it was the one that did", async () => {
    const answers = [
      { kind: "changed" },
      { kind: "forbidden" },
      { kind: "refused", detail: "Not this page." },
    ] as const;
    for (const answer of answers) {
      const after = heldToItsPage(
        vi
          .fn()
          .mockRejectedValueOnce(raised("SQLITE_BUSY"))
          .mockResolvedValue(answer),
        { dialect: "sqlite", log: vi.fn() }
      );
      expect(await after(write)).toEqual({ ...answer, mayHaveLanded: true });

      const atOnce = heldToItsPage(vi.fn().mockResolvedValue(answer), {
        dialect: "sqlite",
        log: vi.fn(),
      });
      expect(await atOnce(write)).toEqual(answer);
    }
  });

  it("is left, and logged once, where it keeps failing", async () => {
    const log = vi.fn();
    const save = vi.fn().mockRejectedValue(raised("SQLITE_BUSY"));
    const held = heldToItsPage(save, { dialect: "sqlite", log });

    expect(await held(write)).toMatchObject({ kind: "failed" });
    expect(save).toHaveBeenCalledTimes(3);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("is not tried again past the walk's deadline, nor any other failure at all", async () => {
    const log = vi.fn();
    const busy = vi.fn().mockRejectedValue(raised("SQLITE_BUSY"));
    await heldToItsPage(busy, {
      dialect: "sqlite",
      log,
      deadline: new Date(Date.now() - 1),
    })(write);
    expect(busy).toHaveBeenCalledTimes(1);

    const broken = vi.fn().mockRejectedValue(new Error("a broken hook"));
    await heldToItsPage(broken, { dialect: "sqlite", log })(write);
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it("still stops the walk where what surrounds the save fails", async () => {
    const held = heldToItsPage(vi.fn(), {
      dialect: "sqlite",
      log: vi.fn(),
      within: () => () => Promise.reject(new Error("nothing was kept")),
    });
    await expect(held(write)).rejects.toThrow("nothing was kept");
  });
});
