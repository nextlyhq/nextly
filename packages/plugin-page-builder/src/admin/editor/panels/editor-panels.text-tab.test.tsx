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
 * @module admin/editor/panels/editor-panels.text-tab.test
 */
import type * as React from "react";
import { describe, expect, it, vi } from "vitest";

/**
 * Each part fetched later is drawn as a stand-in that keeps its fetch, so
 * the test can ask which part an element is.
 */
vi.mock("../../lazy-part", async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  lazyPart: (load: () => Promise<unknown>) =>
    Object.assign(() => null, { load }),
}));

const { editorPanelRenderer } = await import("./editor-panels");
const { FontRolesTab } = await import("../design/site-font-roles-tab");
const { TextStylesTab } = await import("../design/site-text-styles-tab");
const { PageVariablesTab, VariablesTab } = await import(
  "../design/site-style-studios"
);

/** The page open in the editor, not yet saved. */
const OPEN_DOCUMENT = { nodes: [] };

/** Which part an element of the tab is, by the component it draws. */
async function partOf(element: React.ReactElement): Promise<string> {
  const type = element.type as { load?: () => Promise<unknown> };
  const drawn = type.load === undefined ? type : await type.load();
  if (drawn === FontRolesTab) return "fonts";
  if (drawn === TextStylesTab) return "text styles";
  if (drawn === VariablesTab) return "variables";
  return "unknown";
}

/** The Design panel element the editor hands its shell. */
function designPanel(): React.ReactElement<{
  tabs: Record<string, () => React.ReactNode>;
  firstGroups?: Record<string, string>;
}> {
  const renderer = editorPanelRenderer({
    editor: { document: OPEN_DOCUMENT } as never,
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
  it("lists Fonts, then Text styles, then Default text and the values", async () => {
    const tab = designPanel().props.tabs.type?.() as React.ReactElement<{
      children: React.ReactElement<Record<string, unknown>>[];
    }>;
    const parts = await Promise.all(tab.props.children.map(partOf));
    expect(parts).toEqual(["fonts", "text styles", "variables"]);
    // The variables view the tab draws is the type scale's.
    expect(tab.props.children[2]?.props.tab).toBe("type");
  });

  it("names Fonts as the group a first visit opens, though its code arrives last", () => {
    expect(designPanel().props.firstGroups?.type).toBe("font-roles");
  });
});

describe("the Spacing tab", () => {
  it("is given the open page, so a use not yet saved keeps Space 4 listed", () => {
    const tab = designPanel().props.tabs.spacing?.() as React.ReactElement<{
      tab?: string;
      page?: { document?: unknown };
    }>;
    expect(tab.type).toBe(PageVariablesTab);
    expect(tab.props.tab).toBe("spacing");
    expect(tab.props.page?.document).toBe(OPEN_DOCUMENT);
  });
});
