/**
 * A large page read in parts: that asking on from where an answer stopped always ends, shows every
 * block exactly once, and never leaves out anything unsaid.
 *
 * What separates it from a plausible broken one: cutting the list after so many blocks loses those
 * inside a large section; a block larger than an answer by itself makes an answer that never moves
 * on; and a slot shown empty reads as one with nothing in it.
 */
import type { BlockNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import { isCutOf, partOf, siblingsFrom, startOf } from "./page-parts";

const block = (
  id: string,
  text = "",
  children?: readonly BlockNode[]
): BlockNode => ({
  id,
  type: "core/box",
  version: 1,
  props: { text },
  ...(children === undefined ? {} : { slots: { children: [...children] } }),
});

const idsIn = (nodes: readonly BlockNode[]): string[] =>
  nodes.flatMap(node => [
    node.id,
    ...Object.values(node.slots ?? {}).flatMap(idsIn),
  ]);

/** Every block shown, asking on until nothing is left out; refused where that doesn't end. */
function readWhole(nodes: readonly BlockNode[], most: number) {
  const page = { nodes, in: null };
  const seen: string[] = [];
  const waiting: string[] = [];
  let answers = 0;
  let part = partOf(page, most);
  for (;;) {
    answers += 1;
    if (answers > 500) throw new Error("reading on does not end");
    seen.push(...idsIn(part.nodes));
    waiting.push(...part.leftOut.map(({ from }) => from));
    const next = waiting.shift();
    if (next === undefined) return { seen, answers };
    const from = siblingsFrom(page, next);
    if (from === undefined) throw new Error(`no block ${next}`);
    part = partOf(from, most);
  }
}

const SECTIONS = Array.from({ length: 12 }, (_, section) =>
  block(
    `s${section}`,
    "",
    Array.from({ length: 9 }, (_, at) =>
      block(`s${section}-${at}`, "word ".repeat(20), [
        block(`s${section}-${at}-in`, "inner"),
      ])
    )
  )
);

describe("a page in parts", () => {
  it("is whole where it fits", () => {
    const { nodes, leftOut, cut } = partOf({ nodes: SECTIONS, in: null }, 1e6);
    expect(nodes).toEqual(SECTIONS);
    expect([leftOut, cut]).toEqual([[], []]);
  });

  it.each([400, 1_500, 6_000])(
    "shows every block exactly once, asked on in parts of %i characters",
    most => {
      const { seen, answers } = readWhole(SECTIONS, most);
      expect(answers).toBeGreaterThan(1);
      expect(seen.toSorted()).toEqual(idsIn(SECTIONS).toSorted());
    }
  );

  it("says where it stopped, how many blocks are there, and shows no slot as empty that isn't", () => {
    const { nodes, leftOut } = partOf({ nodes: SECTIONS, in: null }, 1_500);
    const total = idsIn(SECTIONS).length;
    expect(
      idsIn(nodes).length + leftOut.reduce((sum, { blocks }) => sum + blocks, 0)
    ).toBe(total);
    expect(leftOut).toContainEqual(
      expect.objectContaining({ in: "s0", slot: "children" })
    );
    expect(leftOut).toContainEqual(
      expect.objectContaining({ in: null, from: "s1" })
    );
    const empty = (each: readonly BlockNode[]): boolean =>
      each.some(node =>
        Object.values(node.slots ?? {}).some(
          held => held.length === 0 || empty(held)
        )
      );
    expect(empty(nodes)).toBe(false);
  });

  it("goes past a block that is larger than an answer, naming the text it cut", () => {
    const long = "x".repeat(9_000);
    const nodes = [block("a", long, [block("b", "inside")]), block("c", "end")];
    const first = partOf({ nodes, in: null }, 3_000);
    expect(first.nodes[0]?.props.text).toBe(startOf(long));
    expect(first.cut).toEqual([{ block: "a", at: "props.text" }]);
    expect(readWhole(nodes, 3_000).seen.toSorted()).toEqual(["a", "b", "c"]);
  });

  it("goes past a block that is large by how much it holds", () => {
    const wide: BlockNode = {
      ...block("a"),
      props: { rows: Array.from({ length: 900 }, (_, row) => `row ${row}`) },
    };
    const { nodes, cut } = partOf(
      { nodes: [wide, block("b")], in: null },
      3_000
    );
    expect(cut).toEqual([{ block: "a", at: "props" }]);
    expect(nodes[0]).toEqual({
      id: "a",
      type: "core/box",
      version: 1,
      props: {},
    });
  });

  it("knows a text it cut from one somebody wrote", () => {
    const long = "y".repeat(5_000);
    expect(isCutOf(startOf(long), long)).toBe(true);
    expect(isCutOf("Read more…", "Read more…")).toBe(false);
    expect(isCutOf(long, long)).toBe(false);
  });
});
