import { describe, expect, it } from "vitest";

import { blockStyleIndex, OWN_BLOCK_STYLE } from "./component-style";
import type { NamedClass } from "./named-class";

/*
 * The one rule a component's block style property is read by: which block
 * styles a type offers, what a stored value comes to, and the classes a
 * block wears once a value is worn.
 */

const style = (id: string, extra: Partial<NamedClass> = {}): NamedClass => ({
  id,
  slug: id.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""),
  orderIndex: 0,
  styles: {},
  ...extra,
});

const dark = style("btn-dark", { blockType: "core/button", orderIndex: 1 });
const yellow = style("btn-yellow", { blockType: "core/button", orderIndex: 2 });
const own = style("btn-own", {
  blockType: "core/button",
  isDefault: true,
  orderIndex: 0,
});
const sectionDark = style("section-dark", {
  blockType: "core/section",
  orderIndex: 3,
});
const rounded = style("rounded", { orderIndex: 4 });

const library: NamedClass[] = [own, dark, yellow, sectionDark, rounded];

describe("blockStyleIndex", () => {
  it("offers only the block styles of the block's own type, never its own look", () => {
    const index = blockStyleIndex(library);
    expect(index.offered("core/button").map(cls => cls.id)).toEqual([
      "btn-dark",
      "btn-yellow",
    ]);
    expect(index.offered("core/section").map(cls => cls.id)).toEqual([
      "section-dark",
    ]);
    expect(index.offered("core/heading")).toEqual([]);
  });

  it("reads each stored value as the type's style, its own look, a missing style or another block's", () => {
    const index = blockStyleIndex(library);
    expect(index.state("core/button", "btn-yellow")).toEqual({
      kind: "style",
      id: "btn-yellow",
    });
    expect(index.state("core/button", OWN_BLOCK_STYLE)).toEqual({
      kind: "own",
    });
    expect(index.state("core/button", "deleted")).toEqual({
      kind: "missing",
      id: "deleted",
    });
    expect(index.state("core/button", "section-dark")).toEqual({
      kind: "other-block",
      id: "section-dark",
    });
    // A shared style any block may wear is not a block style.
    expect(index.state("core/button", "rounded")).toEqual({
      kind: "other-block",
      id: "rounded",
    });
    expect(index.state("core/button", 3)).toEqual({ kind: "not-a-style" });
  });

  it("swaps the worn block style and keeps the shared style beside it", () => {
    const index = blockStyleIndex(library);
    expect(
      index.wear(["btn-dark", "rounded"], "core/button", "btn-yellow")
    ).toEqual(["btn-yellow", "rounded"]);
    expect(
      index.wear(["rounded", "btn-dark"], "core/button", OWN_BLOCK_STYLE)
    ).toEqual(["rounded"]);
    expect(index.wear(undefined, "core/button", "btn-yellow")).toEqual([
      "btn-yellow",
    ]);
  });

  it("leaves the block as it is for a value that doesn't qualify", () => {
    const index = blockStyleIndex(library);
    expect(index.wear(["btn-dark"], "core/button", "deleted")).toBeUndefined();
    expect(
      index.wear(["btn-dark"], "core/button", "section-dark")
    ).toBeUndefined();
    expect(index.wear(["btn-dark"], "core/button", null)).toBeUndefined();
  });

  it("reads every stored id as missing on a site with no styles", () => {
    const index = blockStyleIndex(undefined);
    expect(index.state("core/button", "btn-dark")).toEqual({
      kind: "missing",
      id: "btn-dark",
    });
    expect(index.wear(["btn-dark"], "core/button", "btn-dark")).toBeUndefined();
  });

  it("says which block style a block wears, the last in library order when it lists two", () => {
    const index = blockStyleIndex(library);
    expect(index.worn(["rounded", "btn-dark"], "core/button")).toBe("btn-dark");
    expect(index.worn(["btn-yellow", "btn-dark"], "core/button")).toBe(
      "btn-yellow"
    );
    expect(index.worn(["rounded"], "core/button")).toBeNull();
  });

  it("signs every decision it makes, and nothing else", () => {
    const signature = blockStyleIndex(library).signature;
    // The same styles in another list, repainted: the same decisions.
    expect(
      blockStyleIndex(
        library.map(cls => ({
          ...cls,
          styles: { base: { base: { color: "red" } } },
        }))
      ).signature
    ).toBe(signature);
    // Two styles sharing a slug: their order decides which one is usable.
    const first = style("first", { blockType: "core/button", orderIndex: 1 });
    const second = {
      ...style("second", { blockType: "core/button", orderIndex: 2 }),
      slug: first.slug,
    };
    const one = blockStyleIndex([first, second]);
    const other = blockStyleIndex([
      { ...first, orderIndex: 2 },
      { ...second, orderIndex: 1 },
    ]);
    expect(one.state("core/button", "second").kind).toBe("missing");
    expect(other.state("core/button", "second").kind).toBe("style");
    expect(one.signature).not.toBe(other.signature);
  });
});
