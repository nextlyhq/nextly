/**
 * An entry's frame cut where the site draws the entry's own design: what is
 * drawn above it and below it, each container around the Entry content
 * block kept on both sides with only its own blocks there, and the whole
 * frame above where the site draws no design in it.
 */
import { describe, expect, it } from "vitest";

import { entryFrameParts } from "./entry-frame";

type Node = {
  id: string;
  type: string;
  version: number;
  props: Record<string, unknown>;
  slots?: Record<string, Node[]>;
};

const block = (id: string): Node => ({
  id,
  type: "core/heading",
  version: 1,
  props: { text: id },
});

const entryContent = (id: string, field?: string): Node => ({
  id,
  type: "core/entry-content",
  version: 1,
  props: field === undefined ? {} : { field },
});

const section = (id: string, children: Node[]): Node => ({
  id,
  type: "core/section",
  version: 1,
  props: {},
  slots: { children },
});

const frame = (nodes: Node[]) => ({
  formatVersion: 1,
  kind: "template",
  nodes,
});

/** The ids a part holds, each container followed by its children's ids. */
function ids(nodes: readonly unknown[] | undefined): unknown[] {
  return (nodes ?? []).map(node => {
    const { id, slots } = node as Node;
    return slots === undefined
      ? id
      : [id, Object.values(slots).map(children => ids(children))];
  });
}

describe("entryFrameParts", () => {
  it("cuts a flat frame at its Entry content block", () => {
    const parts = entryFrameParts(
      frame([block("strip"), entryContent("ec", "design"), block("related")]),
      "design"
    );
    expect(parts.placed).toBe(true);
    expect(ids(parts.before?.nodes)).toEqual(["strip"]);
    expect(ids(parts.after?.nodes)).toEqual(["related"]);
    expect(parts.before?.kind).toBe("template");
  });

  it("keeps a container around the Entry content block on both sides, each with only its own blocks", () => {
    const parts = entryFrameParts(
      frame([
        section("outer", [
          block("title"),
          entryContent("ec", "design"),
          block("byline"),
        ]),
        block("related"),
      ]),
      "design"
    );
    expect(ids(parts.before?.nodes)).toEqual([["outer", [["title"]]]]);
    expect(ids(parts.after?.nodes)).toEqual([
      ["outer", [["byline"]]],
      "related",
    ]);
  });

  it("leaves out a container that would hold nothing on one side, and a side with no blocks", () => {
    const parts = entryFrameParts(
      frame([
        section("article", [block("title"), entryContent("ec", "design")]),
      ]),
      "design"
    );
    expect(ids(parts.before?.nodes)).toEqual([["article", [["title"]]]]);
    expect(parts.after).toBeNull();
  });

  it("cuts at the first Entry content block only, as the site draws the design there", () => {
    const parts = entryFrameParts(
      frame([
        entryContent("first", "design"),
        block("middle"),
        entryContent("second", "design"),
      ]),
      "design"
    );
    expect(parts.before).toBeNull();
    expect(ids(parts.after?.nodes)).toEqual(["middle", "second"]);
  });

  it("draws the whole frame above where it has no Entry content block, or its first draws another field", () => {
    for (const nodes of [
      [block("strip"), block("related")],
      [block("strip"), entryContent("ec", "summary"), block("related")],
      [block("strip"), entryContent("ec"), block("related")],
    ]) {
      const parts = entryFrameParts(frame(nodes), "design");
      expect(parts.placed).toBe(false);
      expect(ids(parts.before?.nodes)).toEqual(ids(nodes));
      expect(parts.after).toBeNull();
    }
  });

  it("draws nothing for a value that is not a block document", () => {
    for (const value of [null, "page", { nodes: "x" }, []]) {
      expect(entryFrameParts(value, "design")).toEqual({
        before: null,
        after: null,
        placed: false,
      });
    }
  });

  it("keeps the frame's own page settings on both parts, its styles and code among them", () => {
    const settings = { customCss: ".strip { color: red; }", styles: {} };
    const parts = entryFrameParts(
      {
        ...frame([block("strip"), entryContent("ec", "design"), block("b")]),
        settings,
      },
      "design"
    );
    expect(parts.before?.settings).toEqual(settings);
    expect(parts.after?.settings).toEqual(settings);
  });

  it("leaves out a stored block that is not a record rather than failing", () => {
    const parts = entryFrameParts(
      frame([
        null as unknown as Node,
        block("strip"),
        entryContent("ec", "design"),
        block("related"),
      ]),
      "design"
    );
    expect(ids(parts.before?.nodes)).toEqual(["strip"]);
    expect(ids(parts.after?.nodes)).toEqual(["related"]);
  });

  it("changes nothing in the stored frame", () => {
    const stored = frame([
      section("outer", [block("a"), entryContent("ec", "design"), block("b")]),
    ]);
    const before = structuredClone(stored);
    entryFrameParts(stored, "design");
    expect(stored).toEqual(before);
  });
});
