/**
 * Reading a plugin's holds on entries' built-in actions: one request for
 * every id asked, each answer checked rather than trusted, and no holds
 * where the read fails, takes too long or answers something else.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@admin/lib/api/protectedApi", () => ({ protectedApi: { get } }));

import {
  actionHoldsReadFor,
  holdsFrom,
  readActionHolds,
} from "../action-holds";

afterEach(() => {
  get.mockReset();
  vi.useRealTimers();
});

const read = { plugin: "@acme/site", path: "/holds" };

describe("actionHoldsReadFor", () => {
  it("finds the read a plugin declares on the collection, and none elsewhere", () => {
    const plugins = [
      { name: "@acme/site", actionHolds: [{ slug: "pages", path: "/holds" }] },
    ] as never;
    expect(actionHoldsReadFor(plugins, "pages")).toEqual(read);
    expect(actionHoldsReadFor(plugins, "posts")).toBeUndefined();
  });
});

describe("holdsFrom", () => {
  it("keeps the holds on the ids asked, by action, and drops malformed ones", () => {
    const holds = holdsFrom(
      {
        items: [
          { id: "a", action: "delete", reason: "No." },
          { id: "a", action: "unpublish", title: "T?", text: "X." },
          { id: "b", action: "delete" },
          { id: "c", action: "delete", reason: "Not asked." },
          "nonsense",
        ],
      },
      ["a", "b"]
    );
    expect([...holds]).toEqual([
      ["a", { delete: "No.", unpublish: { title: "T?", text: "X." } }],
    ]);
  });

  it("reads an answer that is not a list as no holds", () => {
    expect(holdsFrom({ items: "x" }, ["a"]).size).toBe(0);
    expect(holdsFrom(undefined, ["a"]).size).toBe(0);
  });
});

describe("readActionHolds", () => {
  it("asks once for every id, at the plugin's route", async () => {
    get.mockResolvedValue({
      items: [{ id: "a", action: "delete", reason: "No." }],
    });
    const holds = await readActionHolds(read, ["a", "b"]);
    expect(get).toHaveBeenCalledTimes(1);
    expect(String(get.mock.calls[0]?.[0])).toMatch(
      /\/plugins\/@acme\/site\/holds\?ids=a%2Cb$/
    );
    expect(holds.get("a")).toEqual({ delete: "No." });
  });

  it("reads a failed request as no holds", async () => {
    get.mockRejectedValue(new Error("down"));
    expect((await readActionHolds(read, ["a"])).size).toBe(0);
  });

  it("reads a request that takes too long as no holds", async () => {
    vi.useFakeTimers();
    get.mockImplementation(
      (_path: string, options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener("abort", () =>
            reject(new Error("aborted"))
          );
        })
    );
    const answer = readActionHolds(read, ["a"]);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await answer).size).toBe(0);
  });

  it("asks nothing for no ids", async () => {
    expect((await readActionHolds(read, [])).size).toBe(0);
    expect(get).not.toHaveBeenCalled();
  });
});
