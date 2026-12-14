// @vitest-environment jsdom

/**
 * Where a new Section's padding comes from, in the Style tab: its rows read
 * Normal from the "site default", a stored Compact or Roomy step reads as
 * set on the block, and a new Box's padding, which nothing sets, is None.
 * And the naming of a site default itself. The cascade is the one the
 * canvas compiles, from the core blocks.
 *
 * @module site-default-source.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  registerBlocks,
  type BlockDocument,
  type StyleTraceEntry,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import type { EditorState } from "../../store/editor-state";
import { siteDefaultSource } from "./site-default-source";
import { StyleInspectorPanel } from "./style-inspector-panel";

afterEach(() => {
  cleanup();
  clearBlocks();
});
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => undefined;
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const LTR = { writingMode: "horizontal-tb", direction: "ltr" } as const;

/** A block as the Add panel inserts it: its type's default props, and nothing set. */
function inserted(type: string): BlockDocument {
  const block = coreBlocks.find(each => each.name === type);
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type,
        version: block?.version ?? 1,
        props: { ...(block?.defaultProps as object) },
        slots: { children: [] },
      },
    ],
  } as unknown as BlockDocument;
}

/** The Style tab of the only block, with the cascade the canvas compiles. */
function styleTab(page: BlockDocument): HTMLElement {
  const cascade = pageStyleTrace({
    document: page,
    styleContext: {
      breakpoints: {
        viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
        container: [],
      },
    },
    site: undefined,
    blocks: createBlockResolver(coreBlocks as never),
  });
  expect(cascade).toBeDefined();
  const editor = {
    document: page,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => page),
    select: vi.fn(),
    apply: vi.fn(() => page),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  render(
    <StyleInspectorPanel
      editor={editor}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={LTR}
      cascade={cascade}
    />
  );
  const spacing = screen.getByRole("button", { name: /^Spacing/ });
  if (spacing.getAttribute("aria-expanded") !== "true")
    fireEvent.click(spacing);
  return screen.getByRole("group", { name: "Padding" });
}

/** What a padding row's picker shows, by the row's name: "Top & bottom". */
function rowText(padding: HTMLElement, name: string): string {
  const label = [...padding.querySelectorAll(".nx-spacing-row__label")].find(
    each => each.textContent === name
  );
  const value = label?.parentElement?.querySelector(".nx-spacing-row__value");
  if (value === null || value === undefined) throw new Error(`no ${name} row`);
  return value.textContent ?? "";
}

describe("a new Section's padding in the Style tab", () => {
  it('reads as Normal, from the "site default", rather than as its CSS', () => {
    const padding = styleTab(inserted("core/section"));
    expect(rowText(padding, "Top & bottom")).toBe("Normal · site default");
    expect(rowText(padding, "Sides")).toBe("Normal · site default");
    expect(padding.textContent).not.toContain("var(");
  });
});

describe("a Compact or Roomy Section's padding in the Style tab", () => {
  /** A new Section with a step stored as its own setting. */
  function preset(name: "compact" | "roomy"): BlockDocument {
    const page = inserted("core/section");
    const [node] = page.nodes;
    return {
      ...page,
      nodes: [{ ...node, props: { ...node?.props, paddingPreset: name } }],
    } as BlockDocument;
  }

  it.each([
    ["compact", "Compact"],
    ["roomy", "Roomy"],
  ] as const)(
    "reads its %s step as set on the block, on both rows",
    (name, words) => {
      const padding = styleTab(preset(name));
      expect(rowText(padding, "Top & bottom")).toBe(words);
      expect(rowText(padding, "Sides")).toBe(words);
      expect(
        padding.querySelectorAll('[role="img"][aria-label="Set on this block"]')
      ).toHaveLength(2);
      expect(padding.textContent).not.toContain("var(");
    }
  );
});

describe("a new Box's padding in the Style tab", () => {
  it("is None, which nothing on the site sets, never a blank or a dash", () => {
    const padding = styleTab(inserted("core/box"));
    expect(rowText(padding, "Top & bottom")).toBe("None · site default");
    expect(rowText(padding, "Sides")).toBe("None · site default");
  });
});

describe("naming a site default", () => {
  const entry = (value: string): StyleTraceEntry =>
    ({
      origin: { kind: "blockType", type: "core/section" },
      property: "padding-block-start",
      value,
      state: "base",
      breakpoint: BASE_BREAKPOINT,
    }) as StyleTraceEntry;
  const fromDefaults = { kind: "blockType", type: "core/section" } as const;

  it("names a block default reading the section spacing under the compile's prefix", () => {
    for (const value of [
      "var(--site-space-section-y)",
      "var(--site-space-gutter)",
    ]) {
      expect(siteDefaultSource(fromDefaults, entry(value), "--site-")).toBe(
        "Site default: Section spacing"
      );
    }
    expect(
      siteDefaultSource(
        fromDefaults,
        entry("var(--brand-space-gutter)"),
        "--brand-"
      )
    ).toBe("Site default: Section spacing");
  });

  it("names a preset's variables, written as one Section's default, the same way", () => {
    const presetDefault = {
      kind: "blockType",
      type: "core/section",
      node: "a",
    } as const;
    for (const value of [
      "var(--site-space-section-y-compact)",
      "var(--site-space-gutter-compact)",
      "var(--site-space-section-y-roomy)",
      "var(--site-space-gutter-roomy)",
    ]) {
      expect(siteDefaultSource(presetDefault, entry(value), "--site-")).toBe(
        "Site default: Section spacing"
      );
    }
  });

  it("names nothing for another variable, another prefix, a typed value or another tier", () => {
    expect(
      siteDefaultSource(
        fromDefaults,
        entry("var(--site-space-card)"),
        "--site-"
      )
    ).toBeUndefined();
    expect(
      siteDefaultSource(
        fromDefaults,
        entry("var(--brand-space-gutter)"),
        "--site-"
      )
    ).toBeUndefined();
    expect(
      siteDefaultSource(fromDefaults, entry("48px"), "--site-")
    ).toBeUndefined();
    expect(
      siteDefaultSource(
        { kind: "node", id: "a" },
        entry("var(--site-space-gutter)"),
        "--site-"
      )
    ).toBeUndefined();
  });
});
