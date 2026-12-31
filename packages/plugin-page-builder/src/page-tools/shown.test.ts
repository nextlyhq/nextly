/**
 * What somebody is told of a page whose site shows them a part of it: nothing that names a block they
 * aren't shown, and that a save is stopped where one stops it.
 *
 * What separates it from a plausible broken one: leaving such a problem out makes a refused page look
 * right; and looking at the block alone lets another block's message name it.
 */
import type { BlockDocument, BlockNode } from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import type { PageProblem } from "./change-shapes";
import { sidesOf, toldWithout } from "./shown";

const block = (id: string, children: BlockNode[] = []): BlockNode => ({
  id,
  type: "core/box",
  version: 1,
  props: {},
  slots: { children },
});

const page = (...nodes: BlockNode[]): BlockDocument => ({
  formatVersion: 1,
  kind: "page",
  nodes,
});

const problem = (more: Partial<PageProblem>): PageProblem => ({
  block: "a",
  path: "blocks[a]",
  code: "x",
  message: "Wrong.",
  severity: "error",
  ...more,
});

describe("what is told of a page that is shown in part", () => {
  const { hidden } = sidesOf(
    page(block("a"), block("b", [block("secret")])),
    page(block("a"), block("b"))
  );

  it("names no hidden block, by its ID, a path or a message, and still says that a save is stopped", () => {
    const seen = problem({ message: 'Wrong beside "b".' });
    const told = toldWithout(hidden, [
      seen,
      problem({ block: "secret", path: "blocks[secret].props" }),
      problem({ message: 'Two blocks share the ID "secret".' }),
      problem({ block: null, path: "blocks[secret]" }),
    ]);
    expect(told).toMatchObject([
      seen,
      { block: null, code: "BLOCK_NOT_SHOWN", severity: "error" },
    ]);
    expect(told).toHaveLength(2);
    expect(JSON.stringify(told)).not.toContain("secret");
  });

  it("leaves a warning about one out, and everything as it is where none is hidden", () => {
    const warning = problem({ block: "secret", severity: "warning" });
    expect(toldWithout(hidden, [warning])).toEqual([]);
    const all = page(block("a"), block("secret"));
    expect(toldWithout(sidesOf(all, all).hidden, [warning])).toEqual([warning]);
  });
});
