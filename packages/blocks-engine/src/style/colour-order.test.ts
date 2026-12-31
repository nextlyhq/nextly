/**
 * The site's stored order: what an order the site can store is, how a list
 * is read in it, and how one move writes it. One order holds every kind's
 * identities, and each list reads only its own, so a move in one list
 * never reorders another.
 */
import { describe, expect, it } from "vitest";

import { inStoredOrder, isColourOrder, orderWithMove } from "./colour-order";

const same = (id: string): string => id;

describe("isColourOrder", () => {
  it("takes identities of any kind, each once", () => {
    expect(
      isColourOrder(["color.brand", "space.card", "radius.md", "shadow.soft"])
    ).toBe(true);
  });

  it("refuses a repeat, an empty name, a name too long and a non-list", () => {
    expect(isColourOrder(["a", "a"])).toBe(false);
    expect(isColourOrder([""])).toBe(false);
    expect(isColourOrder(["x".repeat(500)])).toBe(false);
    expect(isColourOrder("a")).toBe(false);
  });
});

describe("inStoredOrder", () => {
  it("lists what the order names first, in its order, then the rest as they come", () => {
    expect(inStoredOrder(["a", "b", "c", "d"], same, ["c", "a"])).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("reads only its own identities from an order that mixes kinds", () => {
    const order = ["color.text", "space.lg", "color.brand", "space.sm"];
    expect(
      inStoredOrder(["space.sm", "space.md", "space.lg"], same, order)
    ).toEqual(["space.lg", "space.sm", "space.md"]);
    expect(inStoredOrder(["color.brand", "color.text"], same, order)).toEqual([
      "color.text",
      "color.brand",
    ]);
  });

  it("skips a name the list no longer has, and keeps the list as it is with no order", () => {
    expect(inStoredOrder(["a", "b"], same, ["gone", "b"])).toEqual(["b", "a"]);
    expect(inStoredOrder(["b", "a"], same, undefined)).toEqual(["b", "a"]);
  });
});

describe("orderWithMove", () => {
  const listed = ["space.sm", "space.md", "space.lg"];

  it("moves one place down and up, writing the whole list in its new order", () => {
    expect(orderWithMove(undefined, listed, "space.sm", { by: 1 })).toEqual([
      "space.md",
      "space.sm",
      "space.lg",
    ]);
    expect(orderWithMove(undefined, listed, "space.lg", { by: -1 })).toEqual([
      "space.sm",
      "space.lg",
      "space.md",
    ]);
  });

  it("puts an item before another, or last, as a drop does", () => {
    expect(
      orderWithMove(undefined, listed, "space.lg", { before: "space.sm" })
    ).toEqual(["space.lg", "space.sm", "space.md"]);
    expect(
      orderWithMove(undefined, listed, "space.sm", { before: undefined })
    ).toEqual(["space.md", "space.lg", "space.sm"]);
  });

  it("keeps every other kind's places as they were", () => {
    const order = ["color.text", "space.lg", "color.brand", "radius.md"];
    expect(orderWithMove(order, listed, "space.md", { by: -1 })).toEqual([
      "color.text",
      "color.brand",
      "radius.md",
      "space.md",
      "space.sm",
      "space.lg",
    ]);
  });

  it("says nothing moves past either end, onto itself, or for one not listed", () => {
    expect(orderWithMove(undefined, listed, "space.sm", { by: -1 })).toBe(
      undefined
    );
    expect(orderWithMove(undefined, listed, "space.lg", { by: 1 })).toBe(
      undefined
    );
    expect(
      orderWithMove(undefined, listed, "space.md", { before: "space.md" })
    ).toBe(undefined);
    expect(
      orderWithMove(undefined, listed, "space.md", { before: "space.lg" })
    ).toBe(undefined);
    expect(orderWithMove(undefined, listed, "space.xl", { by: 1 })).toBe(
      undefined
    );
  });

  it("names an identity listed twice only once", () => {
    expect(
      orderWithMove(undefined, ["a", "b", "b", "c"], "c", { by: -1 })
    ).toEqual(["a", "c", "b"]);
  });

  it("moves nothing rather than write an order past what the site can store", () => {
    const full = Array.from({ length: 1000 }, (_, at) => `gone.${at}`);
    expect(orderWithMove(full, ["a", "b"], "a", { by: 1 })).toBeUndefined();
  });

  it("writes an order the site can store", () => {
    const moved = orderWithMove(["color.text"], listed, "space.md", { by: 1 });
    expect(isColourOrder(moved)).toBe(true);
  });
});
