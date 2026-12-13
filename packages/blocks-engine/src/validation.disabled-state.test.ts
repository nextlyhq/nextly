/**
 * A Disabled state is stored only on a block that declares it may be
 * disabled: a copied style must not put rules that can never match on a Box.
 *
 * Driven through the real registry, the same definition source a save reads.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DOCUMENT_FORMAT_VERSION } from "./document";
import type { BlockDocument, BlockNode } from "./document";
import { STYLE_STATES } from "./document-styles";
import { clearBlocks, registerBlocks, registryBlockSource } from "./registry";
import { validateDocument } from "./validation";
import type { ValidationContext } from "./validation";
import { FIXTURE_BREAKPOINTS } from "./validation.fixtures";

const base = {
  version: 1,
  description: "A block.",
  example: { props: {} },
  render: () => null,
};

beforeEach(() => {
  registerBlocks([
    { ...base, name: "acme/button", mayBeDisabled: true },
    { ...base, name: "acme/box" },
  ]);
});

afterEach(() => clearBlocks());

const DISABLED = { disabled: { base: { color: "#777" } } };

function page(
  nodes: BlockNode[],
  settings?: BlockDocument["settings"]
): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes,
    ...(settings === undefined ? {} : { settings }),
  } as BlockDocument;
}

function styled(id: string, type: string, styles: object): BlockNode {
  return { id, type, version: 1, props: {}, styles } as BlockNode;
}

function stateIssues(doc: BlockDocument, ctx: Partial<ValidationContext> = {}) {
  return validateDocument(doc, {
    breakpoints: FIXTURE_BREAKPOINTS,
    mode: "strict",
    definitions: registryBlockSource(),
    ...ctx,
  }).issues.filter(issue => issue.code === "invalid-style-state");
}

describe("the Disabled state", () => {
  it("is one of the style states", () => {
    expect(STYLE_STATES).toContain("disabled");
  });

  it("is accepted on a block that declares it may be disabled", () => {
    expect(stateIssues(page([styled("b", "acme/button", DISABLED)]))).toEqual(
      []
    );
  });

  it("is refused, as an error, on a block that doesn't declare it", () => {
    const issues = stateIssues(page([styled("x", "acme/box", DISABLED)]));
    expect(issues).toEqual([
      expect.objectContaining({
        path: "/nodes/0/styles/disabled",
        severity: "error",
      }),
    ]);
  });

  it("refuses only Disabled there: the block's other states still pass", () => {
    const issues = stateIssues(
      page([
        styled("x", "acme/box", {
          hover: { base: { color: "#111" } },
          ...DISABLED,
        }),
      ])
    );
    expect(issues.map(issue => issue.path)).toEqual([
      "/nodes/0/styles/disabled",
    ]);
  });

  it("is refused in the page's own styles, where nothing can be disabled", () => {
    const issues = stateIssues(page([], { styles: DISABLED }));
    expect(issues.map(issue => issue.path)).toEqual([
      "/settings/styles/disabled",
    ]);
  });

  it("is kept on a block type the definitions don't know", () => {
    // A plugin's Button while the plugin is away: nothing declares it may
    // not be disabled, so the page still saves.
    expect(stateIssues(page([styled("p", "acme/away", DISABLED)]))).toEqual([]);
  });

  it("is not judged when the caller supplies no definitions", () => {
    // Fail-open, as locks and nesting are: a document is judged against what
    // the caller can answer for.
    expect(
      stateIssues(page([styled("x", "acme/box", DISABLED)]), {
        definitions: undefined,
      })
    ).toEqual([]);
  });
});
