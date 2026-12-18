/**
 * How a short plan's request ends when its runner abandoned it, from the
 * results the run saved: nothing runs again. An item saved as started reads
 * as interrupted and is left out of the result; an item that stopped the run
 * ends it as its stop does; every item saved as gone on means the plan ran;
 * items never started read as interrupted.
 */
import { describe, expect, it } from "vitest";

import { abandonedEnd } from "../run-approved";
import type { ApprovalItem, ApprovalItemResult } from "../types";

const item = (operation: string) => ({ operation }) as ApprovalItem;
const ITEMS = [item("posts.star"), item("posts.publish")];
const done = (operation: string): ApprovalItemResult => ({
  operation,
  status: "done",
  exitCode: 0,
});

describe("the end of an abandoned short plan", () => {
  it("reads an item saved as started as interrupted, keeping the items before it", () => {
    expect(
      abandonedEnd({
        items: ITEMS,
        result: [
          done("posts.star"),
          { operation: "posts.publish", status: "running", exitCode: 0 },
        ],
      })
    ).toEqual({
      state: "failed",
      result: [done("posts.star")],
      errorCode: "APPROVAL_RUN_INTERRUPTED",
    });
  });

  it("ends as the item that stopped the run ends it", () => {
    const stopped: ApprovalItemResult = {
      operation: "posts.star",
      status: "refused",
      exitCode: 4,
      error: {
        code: "OPERATION_FAILED",
        message: "The post could not be starred.",
      },
    };
    expect(abandonedEnd({ items: ITEMS, result: [stopped] })).toMatchObject({
      result: [stopped],
      state: "failed",
      errorCode: "OPERATION_FAILED",
    });
  });

  it("ran when every item was saved as gone on, as when only the last write failed", () => {
    const result = [done("posts.star"), done("posts.publish")];
    expect(abandonedEnd({ items: ITEMS, result })).toEqual({
      state: "ran",
      result,
      errorCode: null,
    });
  });

  it("reads items never started as interrupted, and runs none of them", () => {
    expect(abandonedEnd({ items: ITEMS, result: null })).toEqual({
      state: "failed",
      result: [],
      errorCode: "APPROVAL_RUN_INTERRUPTED",
    });
    expect(
      abandonedEnd({ items: ITEMS, result: [done("posts.star")] })
    ).toMatchObject({ state: "failed", errorCode: "APPROVAL_RUN_INTERRUPTED" });
  });
});
