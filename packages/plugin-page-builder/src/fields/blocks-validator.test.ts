import { createBlockRegistry } from "@nextlyhq/blocks-engine";
import type { BreakpointSet } from "@nextlyhq/blocks-engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { validateBlocksValue } from "./blocks-validator";

/** The site's block registry these tests seed and judge against. */
const blocks = createBlockRegistry();

/** A minimal valid page document. */
function page(nodes: unknown[] = []) {
  return { formatVersion: 1, kind: "page", nodes };
}

/** A node the engine accepts structurally. */
function node(type: string, id: string) {
  return { id, type, version: 1, props: {} };
}

describe("validateBlocksValue", () => {
  it("accepts an absent document, leaving required-ness to the shared rules", () => {
    expect(validateBlocksValue(null, "content", "Content", {}, blocks)).toEqual(
      []
    );
    expect(
      validateBlocksValue(undefined, "content", "Content", {}, blocks)
    ).toEqual([]);
  });

  it("accepts a well-formed page document", () => {
    expect(
      validateBlocksValue(
        page([node("core/heading", "11111111-1111-4111-8111-111111111111")]),
        "content",
        "Content",
        {},
        blocks
      )
    ).toEqual([]);
  });

  it("rejects a value that is not a document", () => {
    for (const value of ["text", 42, [], true]) {
      const issues = validateBlocksValue(
        value,
        "content",
        "Content",
        {},
        blocks
      );
      expect(issues.map(issue => issue.code)).toEqual(["INVALID_TYPE"]);
    }
  });

  it("reports the engine's own codes rather than a second vocabulary", () => {
    const issues = validateBlocksValue(
      { formatVersion: 1, kind: "page", nodes: "not-a-list" },
      "content",
      "Content",
      {},
      blocks
    );
    expect(issues.length).toBeGreaterThan(0);
    // Kebab-case codes come from the engine's documented issue vocabulary.
    expect(issues[0]?.code).toMatch(/^[a-z][a-z-]+$/);
  });

  it("addresses issues to the field, with the position in the message", () => {
    const issues = validateBlocksValue(
      page([{ id: "", type: "core/heading", version: 1, props: {} }]),
      "content",
      "Content",
      {},
      blocks
    );
    expect(issues.length).toBeGreaterThan(0);
    // The admin renders a blocks field as one control, so every issue lands on
    // the field; the document pointer travels in the message.
    for (const issue of issues) {
      expect(issue.path).toBe("content");
      expect(issue.message.startsWith("Content")).toBe(true);
    }
  });

  describe("document kind", () => {
    it("accepts only page documents by default", () => {
      const issues = validateBlocksValue(
        { formatVersion: 1, kind: "pattern", nodes: [] },
        "content",
        "Content",
        {},
        blocks
      );
      expect(issues.map(issue => issue.code)).toContain(
        "DISALLOWED_DOCUMENT_KIND"
      );
    });

    it("accepts the kinds a field declares", () => {
      expect(
        validateBlocksValue(
          { formatVersion: 1, kind: "pattern", nodes: [] },
          "content",
          "Content",
          { kinds: ["page", "pattern"] },
          blocks
        )
      ).toEqual([]);
    });
  });

  describe("allowed block types", () => {
    const doc = page([
      node("core/heading", "11111111-1111-4111-8111-111111111111"),
      node("acme/pricing", "22222222-2222-4222-8222-222222222222"),
    ]);

    it("permits every block when the field names none", () => {
      expect(
        validateBlocksValue(doc, "content", "Content", {}, blocks)
      ).toEqual([]);
    });

    it("rejects a block the field does not accept", () => {
      const issues = validateBlocksValue(
        doc,
        "content",
        "Content",
        {
          allow: ["core/heading"],
        },
        blocks
      );
      expect(issues.map(issue => issue.code)).toEqual([
        "DISALLOWED_BLOCK_TYPE",
      ]);
      expect(issues[0]?.message).toContain("acme/pricing");
    });

    it("says how to admit placed components where the field refuses one", () => {
      const placed = page([
        {
          ...node(
            "nextly/component-instance",
            "11111111-1111-4111-8111-111111111111"
          ),
          props: { componentId: "c1" },
        },
      ]);
      const issues = validateBlocksValue(
        placed,
        "layout",
        "Layout",
        { allow: ["core/*"] },
        blocks
      );
      expect(issues.map(issue => issue.code)).toEqual([
        "DISALLOWED_BLOCK_TYPE",
      ]);
      expect(issues[0]?.message).toBe(
        'Layout does not accept placed components. Accepted: core/*. To accept them, add "nextly/component-instance" to the field\'s blocks.allow.'
      );
    });

    it("names placed components beside the other blocks it refuses", () => {
      const mixed = page([
        node("acme/pricing", "11111111-1111-4111-8111-111111111111"),
        {
          ...node(
            "nextly/component-instance",
            "22222222-2222-4222-8222-222222222222"
          ),
          props: { componentId: "c1" },
        },
      ]);
      const issues = validateBlocksValue(
        mixed,
        "layout",
        "Layout",
        { allow: ["core/*"] },
        blocks
      );
      expect(issues[0]?.message).toBe(
        'Layout does not accept acme/pricing or placed components. Accepted: core/*. To accept placed components, add "nextly/component-instance" to the field\'s blocks.allow.'
      );
    });

    it("matches a namespace through a trailing star", () => {
      expect(
        validateBlocksValue(
          doc,
          "content",
          "Content",
          {
            allow: ["core/*", "acme/*"],
          },
          blocks
        )
      ).toEqual([]);
      const issues = validateBlocksValue(
        doc,
        "content",
        "Content",
        {
          allow: ["core/*"],
        },
        blocks
      );
      expect(issues[0]?.message).toContain("acme/pricing");
    });

    it("names every disallowed type once, sorted", () => {
      const many = page([
        node("acme/b", "11111111-1111-4111-8111-111111111111"),
        node("acme/a", "22222222-2222-4222-8222-222222222222"),
        node("acme/b", "33333333-3333-4333-8333-333333333333"),
      ]);
      const issues = validateBlocksValue(
        many,
        "content",
        "Content",
        {
          allow: ["core/*"],
        },
        blocks
      );
      expect(issues[0]?.message).toContain("acme/a, acme/b");
    });

    it("reaches blocks nested inside slots", () => {
      const nested = page([
        {
          id: "11111111-1111-4111-8111-111111111111",
          type: "core/section",
          version: 1,
          props: {},
          slots: {
            default: [
              node("acme/pricing", "22222222-2222-4222-8222-222222222222"),
            ],
          },
        },
      ]);
      const issues = validateBlocksValue(
        nested,
        "content",
        "Content",
        {
          allow: ["core/*"],
        },
        blocks
      );
      expect(issues.map(issue => issue.code)).toEqual([
        "DISALLOWED_BLOCK_TYPE",
      ]);
    });
  });

  it("treats an empty allow-list as permitting nothing", () => {
    // Omitting `allow` and declaring `allow: []` are different statements;
    // reading them the same way would ignore the stricter one.
    const issues = validateBlocksValue(
      page([node("core/heading", "11111111-1111-4111-8111-111111111111")]),
      "content",
      "Content",
      { allow: [] },
      blocks
    );
    expect(issues.map(issue => issue.code)).toEqual(["DISALLOWED_BLOCK_TYPE"]);
    expect(issues[0]?.message).toContain("Accepted: none");
  });

  it("does not walk a document the engine already rejected", () => {
    // A malformed node would throw inside the allow-list walk, turning a
    // rejected document into a server error.
    for (const nodes of [[null], [42], ["text"], [{ id: "a" }]]) {
      expect(() =>
        validateBlocksValue(
          page(nodes),
          "content",
          "Content",
          {
            allow: ["core/*"],
          },
          blocks
        )
      ).not.toThrow();
      const issues = validateBlocksValue(
        page(nodes),
        "content",
        "Content",
        {
          allow: ["core/*"],
        },
        blocks
      );
      // The structural failure is reported; the allow-list rule stays quiet
      // until there is a well-formed tree to check.
      expect(issues.length).toBeGreaterThan(0);
      expect(issues.map(issue => issue.code)).not.toContain(
        "DISALLOWED_BLOCK_TYPE"
      );
    }
  });

  it("caps how many issues one field reports and says how many it withheld", () => {
    // Every node carries the same defect, so the document produces far more
    // issues than a writer could act on.
    const broken = page(
      Array.from({ length: 40 }, () => ({
        id: "",
        type: "core/heading",
        version: 1,
        props: {},
      }))
    );
    const issues = validateBlocksValue(
      broken,
      "content",
      "Content",
      {},
      blocks
    );
    expect(issues.length).toBe(21);
    expect(issues.at(-1)?.code).toBe("TOO_MANY_ISSUES");
    expect(issues.at(-1)?.message).toMatch(/further problems? not listed/);
  });

  it("does not throw on a hostile document", () => {
    const hostile: Record<string, unknown> = { formatVersion: 1, kind: "page" };
    hostile.nodes = [{ id: "a", type: "core/x", version: 1, props: hostile }];
    expect(() =>
      validateBlocksValue(hostile, "content", "Content", {}, blocks)
    ).not.toThrow();
  });
});

describe("the breakpoint set a blocks field is validated against", () => {
  /** A set that declares one breakpoint beyond the base one. */
  const WIRED: BreakpointSet = {
    viewport: [
      { id: "base", label: "Base" },
      { id: "wide", label: "Wide", maxWidth: 1200 },
    ],
    container: [],
  };

  /** A set that knows the base breakpoint and not `wide`. */
  const BASE_ONLY: BreakpointSet = {
    viewport: [{ id: "base", label: "Base" }],
    container: [],
  };

  function styledAt(breakpoint: string, value: unknown): unknown {
    return page([
      {
        ...node("core/heading", "11111111-1111-4111-8111-111111111111"),
        styles: { base: { [breakpoint]: value } },
      },
    ]);
  }

  const check = (doc: unknown, breakpoints: BreakpointSet) =>
    validateBlocksValue(doc, "content", "Content", {}, blocks, breakpoints);

  it("reaches the breakpoint level of the walk at all", () => {
    // The positive control for the two absences below: a fixture that never
    // reached the breakpoint level would return an empty list for a reason
    // that has nothing to do with what is being asserted.
    const issues = check(styledAt("wide", "not-an-object"), WIRED);

    expect(issues.map(issue => issue.message).join(" ")).toContain("wide");
  });

  it("does NOT judge a document by the set it is given", () => {
    // Pinned as the deliberate behaviour it is. The set reaching this call is
    // the config tier alone, resolved once at config time where there is no
    // database, so a page styled at a breakpoint an ADMIN stored would be
    // refused on save while the published renderer compiles it. Rejecting
    // valid pages is worse than judging none, so an unknown breakpoint stays a
    // warning and the error filter drops it.
    expect(check(styledAt("wide", { color: "#000000" }), BASE_ONLY)).toEqual(
      []
    );
    expect(check(styledAt("wide", { color: "#000000" }), WIRED)).toEqual([]);
  });

  it("does decide the one thing that is a property of the SET", () => {
    // Not inert in every direction, and this is the direction that needs no
    // stored tier to be correct: an id repeated across the two axes makes a
    // node's style key ambiguous, which is true of the set alone.
    const clashing: BreakpointSet = {
      viewport: [{ id: "base", label: "Base" }],
      container: [{ id: "base", label: "Base" }],
    };

    expect(check(page([]), clashing)).not.toEqual([]);
    expect(check(page([]), WIRED)).toEqual([]);
  });
});

describe("a slot its block locks", () => {
  const base = {
    version: 1,
    description: "A block.",
    example: { props: {} },
    render: () => null,
  };
  const HERO = "22222222-2222-4222-8222-222222222222";
  const HEADING = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    blocks.register(
      [
        { ...base, name: "acme/locked-heading" },
        {
          ...base,
          name: "acme/locked-hero",
          slots: {
            content: {
              defaultBlock: [{ type: "acme/locked-heading" }],
              lock: "all",
            },
          },
        },
      ] as never,
      { source: "acme" }
    );
  });

  afterEach(() => {
    blocks.clear();
  });

  /** A page holding the hero, with these children stored in its locked slot. */
  function heroWith(children: unknown[]) {
    return page([
      { ...node("acme/locked-hero", HERO), slots: { content: children } },
    ]);
  }

  it("accepts the locked slot holding the block it starts with", () => {
    expect(
      validateBlocksValue(
        heroWith([node("acme/locked-heading", HEADING)]),
        "content",
        "Content",
        {},
        blocks
      )
    ).toEqual([]);
  });

  it("refuses the save once the locked slot no longer holds it", () => {
    // Every writer's save reaches this path, so refusing here is what holds
    // the API, an import and an agent to the lock as well as the editor.
    const issues = validateBlocksValue(
      heroWith([]),
      "content",
      "Content",
      {},
      blocks
    );

    expect(issues.map(issue => issue.code)).toEqual(["locked-slot-altered"]);
    expect(issues[0]?.message).toContain(
      'The "content" slot of a "acme/locked-hero" is locked'
    );
  });
});
