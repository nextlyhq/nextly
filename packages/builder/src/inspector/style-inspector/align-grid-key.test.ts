/**
 * The Align grid's identity: one per block or shared style, state and
 * device, so what the grid said after a press under one is never said
 * under another.
 */
import { describe, expect, it } from "vitest";

import { alignGridKey } from "./align-grid-key";

const block = { kind: "block" } as const;
const shared = (id: string) => ({ kind: "shared", style: { id } }) as const;

describe("the Align grid's identity", () => {
  it("tells the block from a shared style whose id is block", () => {
    expect(alignGridKey("n1", block, "base", "base")).not.toBe(
      alignGridKey("n1", shared("block"), "base", "base")
    );
  });

  it("tells ids apart that would read alike joined", () => {
    expect(alignGridKey("n1", shared("a b"), "base", "base")).not.toBe(
      alignGridKey("n1 a", shared("b"), "base", "base")
    );
  });

  it("differs by state and by device, and is the same for the same edit", () => {
    const key = alignGridKey("n1", shared("c-card"), "base", "base");
    expect(alignGridKey("n1", shared("c-card"), "hover", "base")).not.toBe(key);
    expect(alignGridKey("n1", shared("c-card"), "base", "sm")).not.toBe(key);
    expect(alignGridKey("n1", shared("c-card"), "base", "base")).toBe(key);
  });
});
