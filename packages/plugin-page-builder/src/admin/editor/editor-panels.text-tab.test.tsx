// @vitest-environment jsdom

/**
 * The Design panel's Text tab as the editor puts it together, top to
 * bottom: the Fonts section (the Body and Headings fonts), then the text
 * styles, then the variables view (Default text, the screen sizes fluid text
 * grows between, the type sizes, the font and weight values).
 *
 * The tab's parts are read from what the editor hands the Design panel, not
 * drawn: what each part draws is the builder's suite.
 *
 * @module admin/editor/editor-panels.text-tab.test
 */
import type * as React from "react";
import { describe, expect, it } from "vitest";

const { editorPanelRenderer } = await import("./editor-panels");

/** The Design panel element the editor hands its shell. */
function designPanel(): React.ReactElement<{
  tabs: Record<string, () => React.ReactNode>;
  firstGroups?: Record<string, string>;
}> {
  const renderer = editorPanelRenderer({
    editor: {} as never,
    componentLibrary: { definitions: new Map() } as never,
    componentVerbs: { mayCreate: false } as never,
    componentView: {},
    drag: {} as never,
    offered: {} as never,
    offerablePatterns: (patterns: unknown) => patterns,
    requestPanel: () => {},
    classes: { library: [], edit: () => undefined } as never,
    classSummaryContext: { breakpoints: undefined } as never,
    pageClassBlocks: { counts: new Map(), complete: true } as never,
  } as never);
  return renderer?.("design", {
    current: "type",
    choose: () => {},
  } as never) as never;
}

describe("the Text tab", () => {
  it("lists Fonts, then Text styles, then Default text and the values", () => {
    const tab = designPanel().props.tabs.type?.() as React.ReactElement<{
      children: React.ReactElement<Record<string, unknown>>[];
    }>;
    const parts = tab.props.children.map(part => {
      const props = part.props;
      if (props.tab === "type") return "variables";
      if ("pageBlocks" in props) return "text styles";
      return Object.keys(props).length === 0 ? "fonts" : "unknown";
    });
    expect(parts).toEqual(["fonts", "text styles", "variables"]);
  });

  it("names Fonts as the group a first visit opens, though its code arrives last", () => {
    expect(designPanel().props.firstGroups?.type).toBe("font-roles");
  });
});
