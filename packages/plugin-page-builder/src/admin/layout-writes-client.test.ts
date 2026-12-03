/**
 * Taking back a page's own header & footer: the set goes, and its copied
 * header goes only while nothing else places it, so an Undo never turns
 * another document's copy of it into plain blocks.
 *
 * @module admin/layout-writes-client.test
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const writes = vi.hoisted(() => ({
  writePluginRoute: vi.fn(async () => ({ message: "ok", item: {} })),
}));
vi.mock("@nextlyhq/plugin-sdk/admin", () => writes);

const deletes = vi.hoisted(() => ({
  checkComponentDelete: vi.fn(),
  stepComponentDelete: vi.fn(),
  underWay: (result: { status: string }) =>
    result.status === "preflight" || result.status === "running",
}));
vi.mock("./component-delete-client", () => deletes);

import { undoOwnHeader } from "./layout-writes-client";

const MADE = {
  id: "own",
  title: "Pricing",
  header: { id: "own-h", title: "Pricing header" },
};

/** One answer of the delete route, as the client reads it. */
const answer = (status: string, plan?: { next: string | null }) => ({
  kind: "answer" as const,
  result: {
    componentId: "own-h",
    status,
    mayDelete: true,
    run: null,
    ...(plan === undefined
      ? {}
      : {
          plan: {
            complete: plan.next === null,
            next: plan.next,
            convert: { named: [], unreadable: 0, more: 0 },
            drafts: { named: [], unreadable: 0, more: 0 },
          },
        }),
  },
});

beforeEach(() => {
  writes.writePluginRoute.mockClear();
  deletes.checkComponentDelete.mockReset();
  deletes.stepComponentDelete.mockReset();
});

describe("taking back a page's own header & footer", () => {
  it("deletes the set, then the copied header once nothing places it", async () => {
    deletes.checkComponentDelete
      .mockResolvedValueOnce(answer("counting", { next: "c1" }))
      .mockResolvedValueOnce(answer("none", { next: null }));
    deletes.stepComponentDelete.mockResolvedValueOnce(answer("done"));
    await expect(undoOwnHeader(MADE)).resolves.toBe("gone");
    expect(writes.writePluginRoute).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/layouts/own/remove" })
    );
    expect(deletes.checkComponentDelete).toHaveBeenLastCalledWith(
      "own-h",
      "c1"
    );
    expect(deletes.stepComponentDelete).toHaveBeenCalledTimes(1);
  });

  it("keeps the copied header, converting nothing, once something else places it", async () => {
    deletes.checkComponentDelete.mockResolvedValueOnce(
      answer("used", { next: null })
    );
    await expect(undoOwnHeader(MADE)).resolves.toBe("in-use");
    // The set is still taken back; the header's delete is never started.
    expect(writes.writePluginRoute).toHaveBeenCalledTimes(1);
    expect(deletes.stepComponentDelete).not.toHaveBeenCalled();
  });

  it("keeps the copied header where its uses cannot be checked", async () => {
    deletes.checkComponentDelete.mockResolvedValueOnce({
      kind: "failed",
      message: "no",
    });
    // Not a use found: the notice must not say another page uses it.
    await expect(undoOwnHeader(MADE)).resolves.toBe("unchecked");
    expect(deletes.stepComponentDelete).not.toHaveBeenCalled();
  });

  it("keeps the copied header, unchecked, where the check never reaches its end", async () => {
    for (let slice = 0; slice < 40; slice += 1) {
      deletes.checkComponentDelete.mockResolvedValueOnce(
        answer("counting", { next: `c${slice}` })
      );
    }
    await expect(undoOwnHeader(MADE)).resolves.toBe("unchecked");
    expect(deletes.stepComponentDelete).not.toHaveBeenCalled();
  });

  it("carries the delete on to its end however many steps it takes", async () => {
    deletes.checkComponentDelete.mockResolvedValueOnce(
      answer("none", { next: null })
    );
    // A site of a few hundred documents takes more steps than a fixed few.
    for (let step = 0; step < 60; step += 1) {
      deletes.stepComponentDelete.mockResolvedValueOnce(answer("preflight"));
    }
    deletes.stepComponentDelete.mockResolvedValueOnce(answer("done"));
    await expect(undoOwnHeader(MADE)).resolves.toBe("gone");
    expect(deletes.stepComponentDelete).toHaveBeenCalledTimes(61);
  });

  it("says the delete stopped part-way, not that the header was kept, when a step fails once it is under way", async () => {
    deletes.checkComponentDelete.mockResolvedValueOnce(
      answer("none", { next: null })
    );
    deletes.stepComponentDelete
      .mockResolvedValueOnce(answer("running"))
      .mockResolvedValueOnce({ kind: "failed", message: "offline" });
    await expect(undoOwnHeader(MADE)).resolves.toBe("unfinished");
  });

  it("says the header stayed, unused, where its delete is refused", async () => {
    deletes.checkComponentDelete.mockResolvedValueOnce(
      answer("none", { next: null })
    );
    deletes.stepComponentDelete.mockResolvedValueOnce({ kind: "forbidden" });
    await expect(undoOwnHeader(MADE)).resolves.toBe("kept");
  });
});
