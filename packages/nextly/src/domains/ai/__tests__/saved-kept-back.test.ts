/**
 * Whether a save kept back part of a proposed value, judged from what the
 * save stored beside the value from before: a part the proposal changed
 * that comes back exactly as it was is refused, at a leaf or a container.
 */
import { describe, expect, it } from "vitest";

import { savedKeptBack } from "../ai-contract";

describe("a part the proposal changed, stored as it was before", () => {
  it("is kept back at a leaf, at any depth, and in a list row matched by its id", () => {
    expect(savedKeptBack("new", "old", "old")).toBe(true);
    expect(
      savedKeptBack(
        { seo: { title: "new" } },
        { seo: { title: "old" } },
        {
          seo: { title: "old" },
        }
      )
    ).toBe(true);
    expect(
      savedKeptBack(
        [{ id: 2, label: "new" }],
        [
          { id: 1, label: "one" },
          { id: 2, label: "old" },
        ],
        [
          { id: 2, label: "old" },
          { id: 1, label: "one" },
        ]
      )
    ).toBe(true);
  });

  it("is kept back at a container the proposal clears or shrinks, stored whole as it was", () => {
    expect(savedKeptBack({}, { keep: "me" }, { keep: "me" })).toBe(true);
    expect(savedKeptBack([], [{ id: 1 }], [{ id: 1 }])).toBe(true);
    expect(savedKeptBack({ a: 1 }, { a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true);
    expect(
      savedKeptBack([{ id: 1 }], [{ id: 1 }, { id: 2 }], [{ id: 1 }, { id: 2 }])
    ).toBe(true);
  });

  it("judges a list of plain values as a whole, whatever order it is read or sorted in", () => {
    // Added to, and stored in another order: stored, not put back.
    expect(savedKeptBack(["x", "y"], ["y"], ["y", "x"])).toBe(false);
    // Reordered only, and sorted back: the same values, nothing changed.
    expect(savedKeptBack(["x", "y"], ["y", "x"], ["y", "x"])).toBe(false);
    // Cleared, and stored as it was: put back.
    expect(savedKeptBack([], ["old"], ["old"])).toBe(true);
    // Changed, and stored as it was in another order: put back.
    expect(savedKeptBack(["new"], ["a", "b"], ["b", "a"])).toBe(true);
  });

  it("is not kept back where the save stored the proposal, or a value of a hook's own", () => {
    expect(savedKeptBack("new", "old", "new")).toBe(false);
    expect(savedKeptBack("  new  ", "old", "new")).toBe(false);
    expect(savedKeptBack({}, { keep: "me" }, {})).toBe(false);
    expect(savedKeptBack([], [{ id: 1 }], [])).toBe(false);
    // A part the proposal didn't change counts for nothing.
    expect(savedKeptBack({ a: "same" }, { a: "same" }, { a: "same" })).toBe(
      false
    );
  });
});
