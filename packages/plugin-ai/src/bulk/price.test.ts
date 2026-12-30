/**
 * Whether a job goes on at an entry's cost now, and what a changed price asks.
 *
 * What separates a right rule from a plausible wrong one: a dearer model that
 * is used because only the start was held to the estimate, a job started at a
 * cost nobody knew that never says what it comes to cost, a resume that agrees
 * to more than was shown, and a cheaper price that stops a job.
 */
import { describe, expect, it } from "vitest";

import { shownOf } from "./estimate";
import { priceBefore } from "./price";

const agreed = (cost: number | null) => ({ agreed: cost, asked: null });

describe("a job's price before its next entry", () => {
  it.each([
    ["the same", 100, 100],
    ["less", 100, 40],
    ["known now to be nothing, having been unknown", null, 0],
    ["still unknown", null, null],
    ["not to be told, which the entry's own run says", 100, undefined],
  ])("goes on where it is %s", (_what, was, now) => {
    expect(priceBefore(agreed(was), now)).toEqual(agreed(was));
  });

  it.each([
    ["more", 101],
    ["known to nobody any more", null],
  ])("asks where it is %s", (_what, now) => {
    expect(priceBefore(agreed(100), now)).toEqual({
      agreed: 100,
      asked: { entryCost: now },
    });
  });

  it("asks once a price that was unknown is known, and again at each that is more", () => {
    const asked = priceBefore(agreed(null), 900);
    expect(asked).toEqual({ agreed: null, asked: { entryCost: 900 } });
    expect(priceBefore(asked, 900)).toEqual(agreed(900));
    // Gone on with at a price nobody knew any more: one that comes back is new.
    const unknown = priceBefore(agreed(100), null);
    expect(priceBefore(unknown, 100)).toEqual({
      agreed: null,
      asked: { entryCost: 100 },
    });
  });

  it("agrees, by a resume, to what was asked and to no more", () => {
    const asked = priceBefore(agreed(100), 150);
    expect(priceBefore(asked, 150)).toEqual(agreed(150));
    // It rose again while the job stood: that wasn't shown to anybody.
    expect(priceBefore(asked, 160)).toEqual({
      agreed: 150,
      asked: { entryCost: 160 },
    });
    // Agreed to for good: a pause for another reason asks nothing again.
    expect(priceBefore(agreed(150), 150)).toEqual(agreed(150));
  });
});

describe("what an estimate shows", () => {
  const asked = {
    task: { owner: "@test/words", name: "alt" },
    target: { collection: "posts", field: "summary" },
    entries: ["1", "2"],
  };
  const role = {
    provider: "one",
    model: "small",
    fallback: { provider: "two", model: "large", tested: "known" as const },
  };
  const shown = shownOf(asked, 1, role, 100);

  it("is the same for the same entries in another order", () => {
    expect(shownOf({ ...asked, entries: ["2", "1"] }, 1, role, 100)).toBe(
      shown
    );
  });

  it.each([
    [
      "an entry more",
      shownOf({ ...asked, entries: ["1", "2", "3"] }, 1, role, 100),
    ],
    ["the task's version", shownOf(asked, 2, role, 100)],
    ["the model", shownOf(asked, 1, { ...role, model: "other" }, 100)],
    ["the provider", shownOf(asked, 1, { ...role, provider: "other" }, 100)],
    ["the fallback", shownOf(asked, 1, { ...role, fallback: undefined }, 100)],
    ["the price", shownOf(asked, 1, role, 101)],
    ["a price that is gone", shownOf(asked, 1, role, null)],
  ])("is another with %s changed", (_what, other) => {
    expect(other).not.toBe(shown);
  });
});
