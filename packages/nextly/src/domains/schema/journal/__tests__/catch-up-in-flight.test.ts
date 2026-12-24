/**
 * The catch-up a request starts in the background is handed to Next.js's
 * `after()`, so a serverless host keeps the invocation until it settles, and
 * is tracked for `startSettled`. Outside a request, where `after()` throws,
 * it still runs, and nothing reaches the request.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const next = vi.hoisted(() => ({
  after: vi.fn<(callback: () => Promise<void>) => void>(),
}));
vi.mock("../../../../runtime/next-api", () => ({
  loadNextModule: () => ({ after: next.after }),
  requireNextApi: (module: Record<string, unknown>, _s: string, name: string) =>
    module[name],
}));

const catchUp = vi.hoisted(() => ({
  release: () => {},
  calls: [] as string[],
}));
vi.mock("../schema-change-notice", () => ({
  catchUpSchemaChangeNotices: (reason: string) => {
    catchUp.calls.push(reason);
    return new Promise<void>(resolve => {
      catchUp.release = resolve;
    });
  },
}));

import {
  schemaChangeCatchUpsSettled,
  startSchemaChangeCatchUp,
} from "../catch-up-in-flight";

afterEach(() => {
  next.after.mockReset();
  catchUp.calls = [];
});

/** Whether `promise` has settled by the end of this turn of the event loop. */
async function settledNow(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  await new Promise(resolve => setImmediate(resolve));
  return settled;
}

describe("a catch-up a request starts", () => {
  it("is handed to after() and settles with the catch-up, for startSettled too", async () => {
    startSchemaChangeCatchUp("version-moved");
    expect(next.after).toHaveBeenCalledTimes(1);
    const kept = next.after.mock.calls[0]![0]();
    const settled = schemaChangeCatchUpsSettled();
    await vi.waitFor(() => expect(catchUp.calls).toEqual(["version-moved"]));
    // Still running: neither the invocation nor startSettled lets go yet.
    expect(await settledNow(kept)).toBe(false);
    expect(await settledNow(settled)).toBe(false);
    catchUp.release();
    await kept;
    await settled;
  });

  it("still runs outside a request, where after() throws, and never throws itself", async () => {
    next.after.mockImplementation(() => {
      throw new Error("`after` was called outside a request scope");
    });
    expect(() => startSchemaChangeCatchUp("start")).not.toThrow();
    await vi.waitFor(() => expect(catchUp.calls).toEqual(["start"]));
    catchUp.release();
    await schemaChangeCatchUpsSettled();
  });
});
