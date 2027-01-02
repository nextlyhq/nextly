import { describe, expect, it, vi } from "vitest";

import {
  answerAsRead,
  madeInCallersTransaction,
  type AnswersTogether,
} from "../answer-as-read";

describe("the saves of one call, answered as their caller reads", () => {
  it("ask how far the caller's read reaches once, and again after a question that failed", async () => {
    const together: AnswersTogether = {};
    const failed = vi.fn();
    const reach = vi
      .fn<() => Promise<"some">>()
      .mockRejectedValueOnce(new Error("could not be asked"))
      .mockResolvedValue("some");
    const answer = (id: string) =>
      answerAsRead({
        id,
        inCallersTransaction: false,
        reach,
        read: () => Promise.resolve({ id, title: "as read" }),
        failed,
        together,
      });
    expect(await answer("a")).toEqual({ id: "a" });
    expect(await answer("b")).toEqual({ id: "b", title: "as read" });
    expect(await answer("c")).toEqual({ id: "c", title: "as read" });
    expect(reach).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});

describe("a save made inside its caller's transaction", () => {
  const read = vi.fn().mockResolvedValue({ id: "a", title: "as read" });
  const reach = vi.fn().mockResolvedValue("none");
  const own = {
    id: "a",
    inCallersTransaction: true,
    reach,
    read,
    failed: vi.fn(),
  };

  it("keeps its own answer, and asks nothing", async () => {
    expect(await answerAsRead(own)).toBeUndefined();
    expect(reach).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("gives the id alone where the call answers with ids", async () => {
    expect(
      await answerAsRead({ ...own, together: { idsAlone: true } })
    ).toEqual({ id: "a" });
  });

  it("is told by the transaction open in the flow, or by whose the save is asked in", () => {
    const open = (is: boolean) => ({ transactionOpenInFlow: () => is });
    expect(madeInCallersTransaction(open(true))).toBe(true);
    expect(madeInCallersTransaction(open(false))).toBe(false);
    expect(madeInCallersTransaction(open(false), "caller")).toBe(true);
    // A dry run is asked inside its own transaction.
    expect(madeInCallersTransaction(open(true), "dry run")).toBe(false);
  });
});
