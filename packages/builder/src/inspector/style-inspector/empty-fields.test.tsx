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
import { styleControlsFor } from "../../styles/style-controls";
import { InheritedTag, InheritedValue } from "./inherited-value";
import { RenderedLengths } from "./rendered-lengths";
import {
  TypesLiveContext,
  type CommitOutcome,
} from "./style-field-surroundings";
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
    if (toggle.getAttribute("aria-expanded") !== "true")
      fireEvent.click(toggle);
  }
}

/** The words said under a field, where its box has no room for them. */
function noteOf(input: HTMLElement): string | null {
  return (
    input
      .closest(".nx-inspector__field")
      ?.querySelector(".nx-style-inspector__inherited-note")?.textContent ??
    null
  );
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

  it("says a Button's inherited font size in words under its empty box, with the size it comes to", () => {
    styleOf("core/button", { label: "Go" }, ["Text"], panel => (
      <RenderedLengths.Provider value={{ "font-size": "16px" }}>
        {panel}
      </RenderedLengths.Provider>
    ));
    const size = field(/^Font size/);
    // The box stays empty: the words don't fit in it.
    expect(size.value).toBe("");
    expect(size.placeholder).toBe("");
    expect(noteOf(size)).toBe("Same as the text around it · 16 px");
    // Heard as the field's description, the box saying nothing.
    const note = size
      .closest(".nx-inspector__field")
      ?.querySelector(".nx-style-inspector__inherited-note");
    expect(size.getAttribute("aria-describedby")?.split(" ")).toContain(
      note?.id
    );
    expect(size.getAttribute("aria-invalid")).toBeNull();
    // The words name the source, so no tag is drawn in the box.
    expect(
      size
        .closest(".nx-inspector__field")
        ?.querySelector(".nx-style-inspector__in-field-tag")
    ).toBeNull();
  });

  it("rounds the size the canvas measured, as people say it", () => {
    styleOf("core/button", { label: "Go" }, ["Text"], panel => (
      <RenderedLengths.Provider value={{ "font-size": "15.9997px" }}>
        {panel}
      </RenderedLengths.Provider>
    ));
    expect(noteOf(field(/^Font size/))).toBe(
      "Same as the text around it · 16 px"
    );
  });

  it("says the text around it alone where the canvas has not measured", () => {
    styleOf("core/button", { label: "Go" }, ["Text"]);
    expect(noteOf(field(/^Font size/))).toBe("Same as the text around it");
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
  const property = STYLE_CATALOG.find(
    each => each.property === "letterSpacing"
  );
  if (property === undefined)
    throw new Error("no letterSpacing in the catalog");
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

  it("steps by a hundredth of an em on the arrow keys, a tenth with Shift", () => {
    // A whole em per press threw the letters a whole letter apart.
    const { input, onCommit } = letterSpacing("0.05em");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onCommit).toHaveBeenLastCalledWith("0.06em");
    fireEvent.keyDown(input, { key: "ArrowUp", shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith("0.16em");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(onCommit).toHaveBeenLastCalledWith("0.15em");
  });

  it("keeps whole steps for letter spacing in px", () => {
    const { input, onCommit } = letterSpacing("2px");
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onCommit).toHaveBeenLastCalledWith("3px");
  });

  it("keeps the unit a stored value is written in", () => {
    const { unit } = letterSpacing("2px");
    expect(unit.textContent).toBe("px");
  });
});

describe("the source tag in an empty field's box", () => {
  /**
   * A field reached by `value`, storing what it commits, each keystroke
   * written as the Style tab writes it.
   */
  function Live({
    property: name,
    value,
  }: {
    property: string;
    value: string;
  }): React.JSX.Element {
    const [stored, setStored] = React.useState<string | undefined>(undefined);
    const property = STYLE_CATALOG.find(each => each.property === name);
    const control =
      property === undefined
        ? undefined
        : styleControlsFor(property).controls[0];
    if (control === undefined) throw new Error(`${name} has no control`);
    const reached = stored === undefined;
    return (
      <TypesLiveContext.Provider value={true}>
        <InheritedValue.Provider value={reached ? value : undefined}>
          <InheritedTag.Provider
            value={
              reached
                ? { tag: "Body", full: "Comes from Default text: Body" }
                : undefined
            }
          >
            <NumericField
              id="field"
              control={control}
              stored={stored}
              tokens={undefined}
              actionName={name}
              describedBy={undefined}
              onCommit={next => {
                setStored(next === null ? undefined : String(next));
                return "applied";
              }}
            />
          </InheritedTag.Provider>
        </InheritedValue.Provider>
      </TypesLiveContext.Provider>
    );
  }

  const tagInBox = (): string | null | undefined =>
    document.querySelector(".nx-style-inspector__in-field-tag")?.textContent;
  const input = (): HTMLInputElement =>
    document.getElementById("field") as HTMLInputElement;

  it("follows a short plain number", () => {
    render(<Live property="lineHeight" value="1.5" />);
    expect(input().placeholder).toBe("1.5");
    expect(tagInBox()).toBe("from Body");
  });

  it("is left to the label beside a unit, which takes the box's room", () => {
    render(<Live property="fontSize" value="16px" />);
    // CONTROL: the value in force is in the box, its unit beside it.
    expect(input().placeholder).toBe("16");
    expect(screen.getByRole("combobox").textContent).toBe("px");
    expect(tagInBox()).toBeUndefined();
  });

  it("is left to the label after a value too long to share the box", () => {
    render(<Live property="lineHeight" value="1.4285" />);
    expect(input().placeholder).toBe("1.4285");
    expect(tagInBox()).toBeUndefined();
  });

  it("goes once a value of the field's own is typed", () => {
    render(<Live property="lineHeight" value="1.5" />);
    fireEvent.focus(input());
    fireEvent.change(input(), { target: { value: "2" } });
    expect(tagInBox()).toBeUndefined();
  });
});
