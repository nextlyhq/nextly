// @vitest-environment jsdom

/**
 * Padding and Margin in Style › Spacing as two linked rows, "Top & bottom"
 * and "Sides", each picking one of the site's named spacing steps or
 * "Custom…": linking and unlinking, picking a step and a custom value, the
 * value in force with where it comes from, the dot and Reset, the growing
 * value's line and the CSS names. The cascade is the one the canvas
 * compiles, from the core blocks.
 *
 * @module spacing-box-fields.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { createBlockResolver, pageStyleTrace } from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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

import type * as CanvasFrameModule from "../../canvas/canvas-frame-context";
import type { EditorState } from "../../store/editor-state";
import { CssNamesContext } from "../css-names-context";
import { StyleInspectorPanel } from "./style-inspector-panel";

/**
 * The width the canvas lays its page out at, as the inspector reads it:
 * unset, the desktop preview's, as with no canvas mounted.
 */
const canvas = vi.hoisted(() => ({ width: undefined as number | undefined }));
vi.mock("../../canvas/canvas-frame-context", async importOriginal => {
  const actual = await importOriginal<typeof CanvasFrameModule>();
  return {
    ...actual,
    useCanvasWidth: (): number => {
      const measured = actual.useCanvasWidth();
      return canvas.width ?? measured;
    },
  };
});

afterEach(() => {
  cleanup();
  clearBlocks();
  canvas.width = undefined;
});
beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));

beforeAll(() => {
  // Radix measures and scrolls; jsdom provides neither.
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

type Editor = EditorState & {
  applyAll: ReturnType<typeof vi.fn>;
  apply: ReturnType<typeof vi.fn>;
};

/** A block as the Add panel inserts it, with what a test gives it besides. */
function inserted(
  type: string,
  extra: { styles?: NodeStyles; props?: Record<string, unknown> } = {},
  children: BlockNode[] = []
): BlockDocument {
  const block = coreBlocks.find(each => each.name === type);
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "a",
        type,
        version: block?.version ?? 1,
        props: { ...(block?.defaultProps as object), ...extra.props },
        ...(extra.styles === undefined ? {} : { styles: extra.styles }),
        slots: { children },
      },
    ],
  } as unknown as BlockDocument;
}

const at = (values: Record<string, unknown>): NodeStyles =>
  ({ base: { [BASE_BREAKPOINT]: values } }) as unknown as NodeStyles;

/** The Style tab of the first block, with the cascade the canvas compiles. */
function styleTab(page: BlockDocument, cssNames = false): Editor {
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
  } as unknown as Editor;
  const panel = (
    <StyleInspectorPanel
      editor={editor}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={LTR}
      cascade={cascade}
    />
  );
  render(
    cssNames ? (
      <CssNamesContext.Provider value={{ shown: true, set: () => {} }}>
        {panel}
      </CssNamesContext.Provider>
    ) : (
      panel
    )
  );
  open("Spacing");
  return editor;
}

/** Opens a Style section by its header's name. */
function open(name: string): void {
  const header = screen.getByRole("button", { name: new RegExp(`^${name}`) });
  if (header.getAttribute("aria-expanded") !== "true") fireEvent.click(header);
}

/** A property's group of rows: "Padding" or "Margin". */
function group(name: "Padding" | "Margin"): HTMLElement {
  const found = document.querySelector(
    `[data-spacing-rows="${name.toLowerCase()}"]`
  );
  if (!(found instanceof HTMLElement)) throw new Error(`no ${name} rows`);
  return found;
}

/** The names of a group's rows, in order. */
function rowNames(name: "Padding" | "Margin"): string[] {
  return [...group(name).querySelectorAll("[data-spacing-row]")].map(
    row => row.querySelector(".nx-spacing-row__label")?.textContent ?? ""
  );
}

/** A row's picker, by its whole name: "Padding top & bottom". */
function picker(name: string): HTMLElement {
  return screen.getByRole("combobox", { name });
}

/** A row, by its picker's whole name. */
function row(name: string): HTMLElement {
  const found = picker(name).closest("[data-spacing-row]");
  if (!(found instanceof HTMLElement)) throw new Error(`no row ${name}`);
  return found;
}

/** What one write set, as the op carries it. */
function written(editor: Editor, call = 0): string {
  return JSON.stringify(editor.applyAll.mock.calls[call]?.[0]);
}

describe("Padding and Margin as two linked rows", () => {
  it('draws each as "Top & bottom" and "Sides", with no box and no popup', () => {
    styleTab(inserted("core/section"));
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
    expect(rowNames("Margin")).toEqual(["Top & bottom", "Sides"]);
    expect(document.querySelector(".nx-spacing-box")).toBeNull();
    expect(document.querySelector(".nx-style-inspector__side-box")).toBeNull();
    expect(document.querySelector(".nx-spacing-side")).toBeNull();
  });

  it('"Set each side" shows Top, Right, Bottom and Left on their own rows', () => {
    styleTab(inserted("core/section"));
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: "Set each side" })
    );
    expect(rowNames("Padding")).toEqual(["Top", "Right", "Bottom", "Left"]);
    // Margin keeps its own two rows.
    expect(rowNames("Margin")).toEqual(["Top & bottom", "Sides"]);
  });

  it('reads "Mixed" on a linked row whose sides differ, marking no step', () => {
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-compact" },
          },
        }),
      })
    );
    // Still linked: the rows do not split on their own.
    expect(rowNames("Padding")).toEqual(["Top & bottom", "Sides"]);
    const mixed = picker("Padding top & bottom");
    expect(mixed.querySelector(".nx-spacing-row__value")?.textContent).toBe(
      "Mixed"
    );
    // Set on the block, so it has the dot.
    expect(mixed.querySelector(".nx-spacing-row__dot")).not.toBeNull();
    fireEvent.click(mixed);
    for (const name of [/^Roomy/, /^Compact/]) {
      expect(
        screen.getByRole("option", { name }).getAttribute("data-state")
      ).not.toBe("checked");
    }
  });

  it("sets both sides of a Mixed row to the step picked, as one edit", () => {
    const editor = styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-compact" },
          },
        }),
      })
    );
    fireEvent.click(picker("Padding top & bottom"));
    fireEvent.click(screen.getByRole("option", { name: /^Normal/ }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    const op = written(editor);
    expect(op).toContain('"blockStart":{"$token":"space.section-y"}');
    expect(op).toContain('"blockEnd":{"$token":"space.section-y"}');
  });

  it('"Link sides" links them again, keeping the top and left values, in one edit', () => {
    const editor = styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: "24px",
            blockEnd: "40px",
            inlineStart: "8px",
            inlineEnd: "12px",
          },
        }),
      })
    );
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: "Set each side" })
    );
    fireEvent.click(
      within(group("Padding")).getByRole("button", { name: "Link sides" })
    );
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    const op = written(editor);
    expect(op).toContain('"blockStart":"24px"');
    expect(op).toContain('"blockEnd":"24px"');
    expect(op).toContain('"inlineStart":"8px"');
    expect(op).toContain('"inlineEnd":"8px"');
  });
});

describe("picking a step or a custom value", () => {
  it("offers a Section's None, Compact, Normal and Roomy, then Custom…", () => {
    styleTab(inserted("core/section"));
    fireEvent.click(picker("Padding top & bottom"));
    const options = screen
      .getAllByRole("option")
      .map(option => option.querySelector("[data-step-name]")?.textContent);
    expect(options.slice(0, 4)).toEqual(["None", "Compact", "Normal", "Roomy"]);
    expect(screen.getByRole("option", { name: /^Custom…/ })).toBeTruthy();
  });

  it("writes the step to both sides of the row, as one edit", () => {
    const editor = styleTab(inserted("core/section"));
    fireEvent.click(picker("Padding top & bottom"));
    fireEvent.click(screen.getByRole("option", { name: /^Roomy/ }));
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    const op = written(editor);
    expect(op).toContain('"blockStart":{"$token":"space.section-y-roomy"}');
    expect(op).toContain('"blockEnd":{"$token":"space.section-y-roomy"}');
    expect(op).not.toContain("inlineStart");
  });

  it("offers the sides' own steps on Sides", () => {
    const editor = styleTab(inserted("core/section"));
    fireEvent.click(picker("Padding sides"));
    fireEvent.click(screen.getByRole("option", { name: /^Compact/ }));
    const op = written(editor);
    expect(op).toContain('"inlineStart":{"$token":"space.gutter-compact"}');
    expect(op).toContain('"inlineEnd":{"$token":"space.gutter-compact"}');
  });

  it('reads a custom value as "Custom · 24 px"', () => {
    styleTab(
      inserted("core/section", {
        styles: at({ padding: { inlineStart: "24px", inlineEnd: "24px" } }),
      })
    );
    expect(picker("Padding sides").textContent).toContain("Custom · 24 px");
  });

  it('"Custom…" takes a number with its unit, written to both sides', () => {
    const editor = styleTab(inserted("core/section"));
    fireEvent.click(picker("Padding sides"));
    fireEvent.click(screen.getByRole("option", { name: /^Custom…/ }));
    const input = screen.getByRole("textbox", { name: "Padding sides" });
    fireEvent.change(input, { target: { value: "24" } });
    fireEvent.keyDown(input, { key: "Enter" });
    const op = written(editor);
    expect(op).toContain('"inlineStart":"24px"');
    expect(op).toContain('"inlineEnd":"24px"');
  });
});

describe("the value in force", () => {
  it('shows a new Section\'s padding greyed, "Normal · site default"', () => {
    styleTab(inserted("core/section"));
    for (const name of ["Padding top & bottom", "Padding sides"]) {
      const shown = picker(name);
      expect(shown.textContent).toContain("Normal · site default");
      expect(shown.hasAttribute("data-inherited")).toBe(true);
    }
  });

  it("never shows a blank or a dash where nothing is set", () => {
    styleTab(inserted("core/box"));
    for (const name of [
      "Padding top & bottom",
      "Padding sides",
      "Margin top & bottom",
      "Margin sides",
    ]) {
      const text = picker(name).textContent?.trim() ?? "";
      expect(text).not.toBe("");
      expect(text).not.toBe("–");
      expect(text).toMatch(/^None · /);
    }
  });

  it("shows a gap in normal block flow by the value in force and its source", () => {
    const child = {
      id: "b",
      type: "core/text",
      version: 1,
      props: { text: "One" },
    } as unknown as BlockNode;
    const page = inserted("core/box", {}, [child, { ...child, id: "c" }]);
    styleTab(page);
    open("Layout");
    const gap = document.querySelector('[data-property="gap"]');
    if (!(gap instanceof HTMLElement)) throw new Error("no Gap row");
    const input = within(gap).getByRole("textbox");
    expect(input.getAttribute("placeholder") ?? "").not.toBe("");
    expect(gap.querySelector("[data-source-tag]")?.textContent).toBe(
      "Default gap · site"
    );
  });
});

describe("a value set on the block", () => {
  it("has a dot and Reset beside it, and Reset clears both sides in one edit", () => {
    const editor = styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
          },
        }),
      })
    );
    const own = row("Padding top & bottom");
    const button = picker("Padding top & bottom");
    // The dot is inside the list button, after the value, before the arrow.
    const dot = within(button).getByRole("img", { name: "Set on this block" });
    expect(dot.previousElementSibling?.className).toBe("nx-spacing-row__value");
    expect(dot.nextElementSibling?.tagName.toLowerCase()).toBe("svg");
    expect(button.textContent).toContain("Roomy");
    // The other row is the site's, with no dot or Reset.
    const other = row("Padding sides");
    expect(other.querySelector(".nx-spacing-row__dot")).toBeNull();
    expect(within(other).queryByRole("button", { name: /^Reset/ })).toBeNull();
    fireEvent.click(
      within(own).getByRole("button", { name: "Reset Padding top & bottom" })
    );
    expect(editor.applyAll).toHaveBeenCalledTimes(1);
    expect(written(editor)).not.toContain("blockStart");
    expect(written(editor)).not.toContain("blockEnd");
  });

  it("says where Reset takes the row back to, in its tooltip", async () => {
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
          },
        }),
      })
    );
    const reset = within(row("Padding top & bottom")).getByRole("button", {
      name: "Reset Padding top & bottom",
    });
    fireEvent.pointerMove(reset);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toBe("Back to the site's default");
  });

  it("reads a step set on the block by its name alone", () => {
    // The one place a set step's words are pinned: its name, no size.
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
          },
        }),
      })
    );
    expect(
      picker("Padding top & bottom").querySelector(".nx-spacing-row__value")
        ?.textContent
    ).toBe("Roomy");
  });

  it("shows units only for a custom value", () => {
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
            inlineStart: "24px",
            inlineEnd: "24px",
          },
        }),
      })
    );
    expect(picker("Padding top & bottom").textContent).not.toMatch(/px|rem/);
    expect(picker("Padding sides").textContent).toContain("Custom · 24 px");
  });

  it("reads a scaled step as its name and factor, not as the step", () => {
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy", times: 0.5 },
            blockEnd: { $token: "space.section-y-roomy", times: 0.5 },
          },
        }),
      })
    );
    const shown = picker("Padding top & bottom").textContent ?? "";
    expect(shown).toContain("Roomy × 0.5");
    // Not the step itself, whose size it does not draw.
    fireEvent.click(picker("Padding top & bottom"));
    expect(
      screen.getByRole("option", { name: /^Roomy/ }).getAttribute("data-state")
    ).not.toBe("checked");
  });

  it("says when a value grows with the screen", () => {
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
          },
        }),
      })
    );
    // No canvas measured: the desktop preview's width, where Roomy is at
    // its largest.
    expect(group("Padding").textContent).toContain(
      "Roomy grows with the screen: 72 px on phones to 120 px on desktop. Now 120 px."
    );
  });

  it("says the size a growing value is now, at the canvas's width", () => {
    canvas.width = 800;
    styleTab(
      inserted("core/section", {
        styles: at({
          padding: {
            blockStart: { $token: "space.section-y-roomy" },
            blockEnd: { $token: "space.section-y-roomy" },
          },
        }),
      })
    );
    // 3rem + 6vw at 800 px: 48 + 48.
    expect(group("Padding").textContent).toContain(
      "72 px on phones to 120 px on desktop. Now 96 px."
    );
  });

  it("reads a Section's stored preset as its own, Reset keeping the other row as it draws", () => {
    const editor = styleTab(
      inserted("core/section", { props: { paddingPreset: "roomy" } })
    );
    expect(picker("Padding top & bottom").textContent).toContain("Roomy");
    expect(
      within(row("Padding top & bottom")).getByRole("img", {
        name: "Set on this block",
      })
    ).toBeTruthy();
    fireEvent.click(
      within(row("Padding top & bottom")).getByRole("button", {
        name: "Reset Padding top & bottom",
      })
    );
    const op = JSON.stringify(editor.apply.mock.calls[0]?.[0]);
    expect(op).not.toContain('"paddingPreset":"roomy"');
    expect(op).toContain('"inlineStart":{"$token":"space.gutter-roomy"}');
    expect(op).toContain('"inlineEnd":{"$token":"space.gutter-roomy"}');
    expect(op).not.toContain("blockStart");
  });
});

describe("CSS names on the spacing rows", () => {
  it("shows none while Show CSS names is off", () => {
    styleTab(inserted("core/section"));
    expect(group("Padding").textContent).not.toContain("padding-");
    expect(group("Margin").textContent).not.toContain("margin-");
  });

  it("shows each row's CSS names while it is on", () => {
    styleTab(inserted("core/section"), true);
    expect(row("Padding top & bottom").textContent).toContain(
      "padding-block-start, padding-block-end"
    );
    expect(row("Margin sides").textContent).toContain(
      "margin-inline-start, margin-inline-end"
    );
  });
});
