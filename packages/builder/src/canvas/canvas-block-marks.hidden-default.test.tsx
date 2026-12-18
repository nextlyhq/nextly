// @vitest-environment jsdom

/**
 * A component's block hidden by default, in the component's own view: drawn,
 * so it can be edited, and marked "Hidden by default", since a page shows it
 * only where the page or its variant says so.
 *
 * @module canvas-block-marks.hidden-default.test
 */
import { cleanup, render, screen } from "@testing-library/react";
import {
  DOCUMENT_FORMAT_VERSION,
  type BlockDocument,
  type ComponentDocument,
  type ExposedProperty,
} from "@nextlyhq/blocks-engine";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { conditionMarksOf } from "./canvas-block-marks";
import { ConditionTab } from "./canvas-condition-words";

afterEach(cleanup);

const showIntro: ExposedProperty = {
  id: "show-intro",
  label: "Show intro",
  nodeId: "intro",
  propPath: "visibility",
  type: "visibility",
};

function card(shown?: boolean): ComponentDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "component",
    nodes: [
      { id: "title", type: "core/heading", version: 1, props: {} },
      { id: "intro", type: "core/text", version: 1, props: {} },
    ],
    exposed: [shown === undefined ? showIntro : { ...showIntro, shown }],
  };
}

const marksOf = (document: BlockDocument) =>
  Object.fromEntries(conditionMarksOf(document, undefined, {}).marks);

describe("a block hidden by default, on the component's own canvas", () => {
  it("is marked hidden, and no other block is", () => {
    expect(marksOf(card(false))).toEqual({ intro: "hidden" });
  });

  it("is not marked where the component shows it by default", () => {
    expect(marksOf(card())).toEqual({});
    expect(marksOf(card(true))).toEqual({});
  });

  it("keeps the mark its own conditions give it", () => {
    const gated = card(false);
    const nodes = gated.nodes.map(node =>
      node.id === "intro"
        ? {
            ...node,
            visibility: {
              conditions: [[{ field: "tier", op: "eq", value: "vip" }]],
            },
          }
        : node
    );
    expect(marksOf({ ...gated, nodes })).toEqual({ intro: "conditional" });
  });

  it("is said on its tab in words, beside a glyph", () => {
    render(<ConditionTab condition="hidden" shownLabel="Shown" />);
    const tab = screen.getByText("Hidden by default");
    expect(tab.getAttribute("data-tab")).toBe("hidden");
    expect(tab.querySelector("svg")).not.toBeNull();
  });
});
