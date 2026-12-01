// @vitest-environment jsdom

/**
 * What an empty size field shows: nothing, or the value in force with where
 * it comes from, never a made-up example number ("16px", "16px or 50%").
 * Drawn from the real Style tab of a core block, with the cascade the canvas
 * compiles from the core blocks.
 *
 * @module empty-fields.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  registerBlocks,
  STYLE_CATALOG,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../editor-state";
import { styleControlsFor } from "../../styles/style-controls";
import { RenderedLengths } from "./rendered-lengths";
import type { CommitOutcome } from "./style-field-surroundings";
import { StyleInspectorPanel } from "./style-inspector-panel";
import { NumericField } from "./style-numeric-field";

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

/** One block of `type` with nothing of its own set. */
function pageOf(type: string, props: Record<string, unknown>): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [{ id: "a", type, version: 1, props }],
  } as unknown as BlockDocument;
}

/**
 * The Style tab of a new block, the named sections open, drawn inside
 * `around` (the canvas's measured sizes, where a test gives them).
 */
function styleOf(
  type: string,
  props: Record<string, unknown>,
  sections: readonly string[],
  around?: (panel: React.JSX.Element) => React.JSX.Element
): void {
  const PAGE = pageOf(type, props);
  const cascade = pageStyleTrace({
    document: PAGE,
    styleContext: {
      breakpoints: {
        viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
        container: [],
      },
    },
    site: undefined,
    blocks: createBlockResolver(coreBlocks as never),
  });
  const editor = {
    document: PAGE,
    selectedId: "a",
    selection: { ids: ["a"], primary: "a" },
    applyAll: vi.fn(() => PAGE),
    select: vi.fn(),
    apply: vi.fn(() => PAGE),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
  const panel = (
    <StyleInspectorPanel
      editor={editor}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={LTR}
      cascade={cascade}
    />
  );
  render(around === undefined ? panel : around(panel));
  for (const name of sections) {
    const toggle = screen.getByRole("button", {
      name: new RegExp(`^${name}(\\s?has changes)?$`),
    });
    if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
  }
}

/** A field's text box, by the start of its name. */
function field(name: RegExp): HTMLInputElement {
  return screen.getByRole("textbox", { name }) as HTMLInputElement;
}

describe("an empty size field", () => {
  it("shows nothing for a Box's empty border radius, never an example size", () => {
    styleOf("core/box", {}, ["Border"]);
    const radius = field(/^Border radius/);
    expect(radius.value).toBe("");
    expect(radius.placeholder).toBe("");
  });

  it("shows a Button's inherited font size in words, with the size it comes to", () => {
    styleOf("core/button", { label: "Go" }, ["Text"], panel => (
      <RenderedLengths.Provider value={{ "font-size": "16px" }}>
        {panel}
      </RenderedLengths.Provider>
    ));
    const size = field(/^Font size/);
    expect(size.value).toBe("");
    expect(size.placeholder).toBe("Same as the text around it · 16 px");
  });

  it("rounds the size the canvas measured, as people say it", () => {
    styleOf("core/button", { label: "Go" }, ["Text"], panel => (
      <RenderedLengths.Provider value={{ "font-size": "15.9997px" }}>
        {panel}
      </RenderedLengths.Provider>
    ));
    expect(field(/^Font size/).placeholder).toBe(
      "Same as the text around it · 16 px"
    );
  });

  it("says the text around it alone where the canvas has not measured", () => {
    styleOf("core/button", { label: "Go" }, ["Text"]);
    expect(field(/^Font size/).placeholder).toBe("Same as the text around it");
  });
});

describe("an Effects range", () => {
  it("is stated in the unit beside it, in full", () => {
    styleOf("core/box", {}, ["Effects"]);
    expect(field(/^Opacity/).placeholder).toBe("0 to 100");
    expect(field(/^Duration/).placeholder).toBe("0 to 10,000");
    expect(field(/^Delay/).placeholder).toBe("0 to 10,000");
  });
});

/** A Letter spacing field holding `stored`, its writes collected. */
function letterSpacing(stored?: string) {
  const property = STYLE_CATALOG.find(each => each.property === "letterSpacing");
  if (property === undefined) throw new Error("no letterSpacing in the catalog");
  const [control] = styleControlsFor(property).controls;
  if (control === undefined) throw new Error("letterSpacing has no control");
  const onCommit = vi.fn((): CommitOutcome => "applied");
  render(
    <>
      <span id="spacing-label">Letter spacing</span>
      <NumericField
        id="spacing"
        control={control}
        stored={stored}
        tokens={undefined}
        actionName="Letter spacing"
        describedBy={undefined}
        onCommit={onCommit}
      />
    </>
  );
  const input = document.getElementById("spacing") as HTMLInputElement;
  const unit = screen.getByRole("combobox", {
    name: "Unit for Letter spacing",
  });
  return { input, unit, onCommit };
}

describe("an empty Letter spacing", () => {
  it("starts in em, with the 0 in force shown as 0 em", () => {
    const { input, unit } = letterSpacing();
    expect(input.placeholder).toBe("0");
    expect(unit.textContent).toBe("em");
  });

  it("writes a typed number in em", () => {
    const { input, onCommit } = letterSpacing();
    fireEvent.change(input, { target: { value: "0.05" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenLastCalledWith("0.05em");
  });

  it("keeps the unit a stored value is written in", () => {
    const { unit } = letterSpacing("2px");
    expect(unit.textContent).toBe("px");
  });
});
