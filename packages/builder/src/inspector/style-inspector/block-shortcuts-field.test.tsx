// @vitest-environment jsdom

/**
 * The Section and Button shortcuts, and a background's overlay, drawn in the
 * real Style panel.
 *
 * @module block-shortcuts-field.test
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
} from "@nextlyhq/blocks-engine";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { EditorState } from "../../store/editor-state";
import { applyOp } from "../../ops";
import { pickedReference, StyleInspectorPanel } from "./style-inspector-panel";

beforeAll(() => {
  const element = window.Element.prototype as unknown as Record<
    string,
    unknown
  >;
  element.scrollIntoView = function scrollIntoView(): void {};
  element.hasPointerCapture = () => false;
  element.releasePointerCapture = () => {};
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

afterEach(() => {
  cleanup();
  clearBlocks();
});

const padding = {
  blockStart: { $token: "button.padding-y" },
  blockEnd: { $token: "button.padding-y" },
  inlineStart: { $token: "button.padding-x" },
  inlineEnd: { $token: "button.padding-x" },
};

function mount(
  type: string,
  styles?: BlockNode["styles"],
  target?: React.ComponentProps<typeof StyleInspectorPanel>["target"],
  entries?: readonly unknown[],
  // A component's top block goes wherever the component is placed, so its
  // parent is not known; a page's sits in the page.
  kind: "page" | "component" = "page",
  // The device edited, under Desktop where it is a smaller one.
  breakpoint?: string
) {
  const block = (name: string, extra: Record<string, unknown>) => ({
    name,
    version: 1,
    description: name,
    example: { props: {} },
    editor: { label: name },
    props: {},
    render: () => null,
    ...extra,
  });
  registerBlocks(
    [
      block("core/section", {
        supports: { dimensions: true, background: true },
      }),
      block("core/button", {
        supports: { dimensions: true, spacing: true },
        baseStyles: { base: { base: { padding } } },
      }),
      block("core/icon", {
        supports: { dimensions: true, typography: true },
        baseStyles: { base: { base: { fontSize: "1.5rem" } } },
      }),
    ] as never,
    { source: "block-shortcuts-field-test" }
  );
  const document = {
    formatVersion: 1,
    kind,
    nodes: [
      {
        id: "n",
        type,
        version: 1,
        props: {},
        ...(styles === undefined ? {} : { styles }),
        // The styles a block target wears are the classes the block applies.
        ...(target?.kind === "block" && (target.worn?.length ?? 0) > 0
          ? { classes: target.worn?.map(style => style.id) }
          : {}),
      },
    ],
  } as unknown as BlockDocument;
  const editor = {
    document,
    selectedId: "n",
    selection: { ids: ["n"], primary: "n" },
    applyAll: vi.fn(() => document),
    apply: vi.fn(() => document),
    select: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState & { apply: ReturnType<typeof vi.fn> };
  render(
    <StyleInspectorPanel
      editor={editor}
      {...(target === undefined ? {} : { target })}
      {...(entries === undefined
        ? {}
        : { cascade: { entries, nodes: document.nodes } as never })}
      {...(breakpoint === undefined
        ? {}
        : {
            breakpoint: breakpoint as never,
            breakpoints: {
              viewport: [{ id: breakpoint, label: "Tablet", maxWidth: 1024 }],
              container: [],
            } as never,
            liveBreakpoints: [BASE_BREAKPOINT, breakpoint] as never,
          })}
    />
  );
  return editor;
}

/** Open a section of the panel by its heading. */
function open(section: string): void {
  // The section's heading is the button that folds: a control inside it may
  // be named after the section too ("Background position: Top left").
  const heading = screen
    .getAllByRole("button", { name: new RegExp(`^${section}`) })
    .find(button => button.hasAttribute("aria-expanded"));
  if (heading === undefined) throw new Error(`No ${section} section heading`);
  if (heading.getAttribute("aria-expanded") !== "true")
    fireEvent.click(heading);
}

describe("a Section's Min height, with Full screen", () => {
  const fullScreen = () => screen.getByRole("button", { name: "Full screen" });
  /**
   * The min height the one write the panel made leaves stored at the edited
   * device, through the real store: `undefined` where it is cleared.
   */
  const minHeightWritten = (
    editor: EditorState & { apply: ReturnType<typeof vi.fn> },
    device: string = BASE_BREAKPOINT
  ) => {
    expect(editor.apply).toHaveBeenCalledTimes(1);
    const after = applyOp(editor.document, editor.apply.mock.calls[0]?.[0])
      .document.nodes[0] as BlockNode;
    const styles = after.styles as
      | Record<string, Record<string, Record<string, unknown>>>
      | undefined;
    return styles?.base?.[device]?.minHeight;
  };

  it("is one Min height, its Full screen over the field, and no Height shortcut", () => {
    mount("core/section");
    open("Size");
    expect(screen.queryByRole("radiogroup", { name: "Height" })).toBeNull();
    expect(screen.queryByText("Fit content")).toBeNull();
    expect(screen.getAllByText("Min height")).toHaveLength(1);
    expect(fullScreen().getAttribute("aria-pressed")).toBe("false");
    const presets = document.querySelector('[data-control="section-height"]');
    const field = document.querySelector('[data-property="minHeight"]');
    expect(presets?.nextElementSibling).toBe(field);
  });

  it("writes nothing on an untouched Section", () => {
    const editor = mount("core/section");
    open("Size");
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("writes the 100svh the old Full screen wrote", () => {
    const editor = mount("core/section");
    open("Size");
    fireEvent.click(fullScreen());
    expect(minHeightWritten(editor)).toBe("100svh");
  });

  it("turned off on a plain Section, clears its min height as Fit content did", () => {
    const editor = mount("core/section", {
      base: { [BASE_BREAKPOINT]: { minHeight: "100svh" } },
    });
    open("Size");
    expect(fullScreen().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(fullScreen());
    expect(minHeightWritten(editor)).toBeUndefined();
  });

  describe("on a Hero", () => {
    // The Hero block style, worn by the Section, sets its min height.
    const target = {
      kind: "block" as const,
      worn: [{ id: "look-hero", slug: "hero", name: "Hero" } as never],
    };
    const fromHero = {
      origin: {
        kind: "class",
        id: "look-hero",
        slug: "hero",
        blockType: "core/section",
      },
      property: "min-height",
      value: "60vh",
      state: "base",
      breakpoint: BASE_BREAKPOINT,
    };
    const own = {
      origin: { kind: "node", id: "n" },
      property: "min-height",
      value: "100svh",
      state: "base",
      breakpoint: BASE_BREAKPOINT,
    };

    it("shows the Hero's 60 vh in Min height, from Hero style", () => {
      mountWorn(undefined, [fromHero]);
      open("Size");
      const field = document.querySelector('[data-property="minHeight"]')!;
      const input = field.querySelector<HTMLInputElement>("input")!;
      // Greyed, as a value reaching it: the field's own is empty.
      expect(input.value).toBe("");
      expect(input.placeholder).toBe("60");
      expect(field.textContent).toContain("vh");
      // "60 vh · Hero style": the tag names the block style the value
      // comes from.
      const tag = field.querySelector("[data-source-tag]");
      expect(tag?.textContent).toBe("from Hero style");
      expect(tag?.getAttribute("aria-label")).toBe(
        "Comes from Hero block style"
      );
      expect(fullScreen().getAttribute("aria-pressed")).toBe("false");
    });

    it("turned on and off again, gives the Hero its 60 vh back", () => {
      const on = mountWorn(undefined, [fromHero]);
      open("Size");
      fireEvent.click(fullScreen());
      expect(minHeightWritten(on)).toBe("100svh");
      cleanup();
      clearBlocks();
      const off = mountWorn(
        { base: { [BASE_BREAKPOINT]: { minHeight: "100svh" } } },
        [fromHero, own]
      );
      open("Size");
      expect(fullScreen().getAttribute("aria-pressed")).toBe("true");
      fireEvent.click(fullScreen());
      // Cleared, not `auto`: the Hero's own min height shows again.
      expect(minHeightWritten(off)).toBeUndefined();
    });

    function mountWorn(
      styles: BlockNode["styles"] | undefined,
      entries: readonly unknown[]
    ) {
      return mount("core/section", styles, target, entries);
    }
  });

  it("turned off where Full screen reaches from a wider device, writes auto over it", () => {
    const editor = mount(
      "core/section",
      { base: { [BASE_BREAKPOINT]: { minHeight: "100svh" } } },
      undefined,
      [
        {
          origin: { kind: "node", id: "n" },
          property: "min-height",
          value: "100svh",
          state: "base",
          breakpoint: BASE_BREAKPOINT,
        },
      ],
      "page",
      "md"
    );
    open("Size");
    expect(fullScreen().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(fullScreen());
    expect(minHeightWritten(editor, "md")).toBe("auto");
  });
});

describe("a Button's Size and Full width", () => {
  it("writes the button's own tokens scaled for Small", () => {
    const editor = mount("core/button");
    open("Size");
    fireEvent.click(screen.getByRole("radio", { name: "Small" }));
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain(
      '{"$token":"button.padding-y","times":0.75}'
    );
  });

  it("says Custom for a size set another way, choosing none", () => {
    mount("core/button", { base: { [BASE_BREAKPOINT]: { fontSize: "2rem" } } });
    open("Size");
    for (const name of ["Small", "Medium", "Large"]) {
      expect(
        screen.getByRole("radio", { name }).getAttribute("aria-checked")
      ).toBe("false");
    }
    expect(screen.getByText(/^Custom:/)).toBeDefined();
  });

  it("reads Custom once its padding is changed another way, with what it holds in the tooltip", async () => {
    // The padding changed by hand in Spacing: Size is none of its choices
    // and says so, and hovering it shows the padding and text size it holds.
    mount("core/button", {
      base: {
        [BASE_BREAKPOINT]: {
          padding: {
            blockStart: "10px",
            blockEnd: "10px",
            inlineStart: "30px",
            inlineEnd: "30px",
          },
        },
      },
    });
    open("Size");
    const custom = screen.getByRole("radio", { name: "Custom" });
    expect(custom.getAttribute("aria-checked")).toBe("true");
    fireEvent.pointerMove(custom);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("padding-block-start: 10px");
    expect(tip.textContent).toContain("padding-inline-end: 30px");
  });

  it("draws its choices under its label, a row labelled above at every width", () => {
    // Custom makes four choices, too wide beside the label in a narrow
    // panel; the row is labelled above whatever the width, so it never
    // changes type as the panel narrows (styles/panel-room-styles.test.ts).
    mount("core/button", { base: { [BASE_BREAKPOINT]: { fontSize: "2rem" } } });
    open("Size");
    const row = screen
      .getByRole("radio", { name: "Custom" })
      .closest<HTMLElement>(".nx-inspector__field");
    expect(row?.classList.contains("nx-inspector__field--choices")).toBe(true);
    expect(row?.dataset.row).toBe("above");
  });

  it("draws no Custom choice while a size is chosen", () => {
    mount("core/button");
    open("Size");
    expect(
      screen.getByRole("radio", { name: "Medium" }).getAttribute("aria-checked")
    ).toBe("true");
    expect(screen.queryByRole("radio", { name: "Custom" })).toBeNull();
  });

  it("writes nothing when Custom itself is pressed", () => {
    const editor = mount("core/button", {
      base: { [BASE_BREAKPOINT]: { fontSize: "2rem" } },
    });
    open("Size");
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    expect(editor.apply).not.toHaveBeenCalled();
  });

  it("is Width's Fill in a known parent: on, it writes what Fill writes there", () => {
    // An inline-block Button in the page's flow: Fill gives it the line's
    // width, as Inside its parent's Fill writes it.
    const editor = mount("core/button", {
      base: { [BASE_BREAKPOINT]: { display: "inline-block" } },
    });
    open("Size");
    const fullWidth = screen.getByRole("switch", { name: "Full width" });
    expect(fullWidth.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(fullWidth);
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain(
      '"width":"100%"'
    );
  });

  it("reads a block-level Button that fills its line as Full width, and turns it off to Fit", () => {
    // Fill for a block-level box in flow is its automatic width, which
    // writes no width; off is Fit's own width.
    const editor = mount("core/button");
    open("Size");
    const fullWidth = screen.getByRole("switch", { name: "Full width" });
    expect(fullWidth.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(fullWidth);
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain(
      '"width":"fit-content"'
    );
  });

  it("writes a width of 100% for Full width where the parent is not known", () => {
    const editor = mount(
      "core/button",
      undefined,
      undefined,
      undefined,
      "component"
    );
    open("Size");
    const fullWidth = screen.getByRole("switch", { name: "Full width" });
    expect(fullWidth.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(fullWidth);
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain(
      '"width":"100%"'
    );
  });

  it("shows a scaled token as the token times its factor", () => {
    mount("core/button", {
      base: {
        [BASE_BREAKPOINT]: {
          padding: {
            blockStart: { $token: "button.padding-y", times: 0.75 },
            blockEnd: { $token: "button.padding-y", times: 0.75 },
            inlineStart: { $token: "button.padding-x", times: 0.75 },
            inlineEnd: { $token: "button.padding-x", times: 0.75 },
          },
          fontSize: "0.875em",
        },
      },
    });
    open("Size");
    expect(
      screen.getByRole("radio", { name: "Small" }).getAttribute("aria-checked")
    ).toBe("true");
    open("Spacing");
    // Named by the variable's name, never its identity or its CSS.
    expect(
      screen.getAllByText("Button padding (top and bottom) × 0.75").length
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/button\.padding-y/)).toBeNull();
  });
});

describe("an Icon's Size", () => {
  it("is in Size, Medium at the icon's own font size", () => {
    mount("core/icon");
    open("Size");
    expect(
      screen.getByRole("radio", { name: "Medium" }).getAttribute("aria-checked")
    ).toBe("true");
  });

  it("writes the font size Large draws the glyph at", () => {
    const editor = mount("core/icon");
    open("Size");
    fireEvent.click(screen.getByRole("radio", { name: "Large" }));
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain(
      '"fontSize"'
    );
    expect(JSON.stringify(editor.apply.mock.calls[0]?.[0])).toContain('"2rem"');
  });

  it("says Custom for a font size set another way, choosing none", () => {
    mount("core/icon", { base: { [BASE_BREAKPOINT]: { fontSize: "3rem" } } });
    open("Size");
    for (const name of ["Small", "Medium", "Large"]) {
      expect(
        screen.getByRole("radio", { name }).getAttribute("aria-checked")
      ).toBe("false");
    }
    expect(screen.getByText(/^Custom:/)).toBeDefined();
  });

  it("reads Custom for a font size set another way, with it in the tooltip", async () => {
    mount("core/icon", { base: { [BASE_BREAKPOINT]: { fontSize: "3rem" } } });
    open("Size");
    const custom = screen.getByRole("radio", { name: "Custom" });
    expect(custom.getAttribute("aria-checked")).toBe("true");
    fireEvent.pointerMove(custom);
    const tip = await screen.findByRole("tooltip", {}, { timeout: 2000 });
    expect(tip.textContent).toContain("font-size: 3rem");
  });
});

describe("a background's overlay", () => {
  const overlayLabels = () =>
    screen.queryAllByText(/^Overlay/).map(each => each.textContent);

  it("is not offered with nothing to cover", () => {
    mount("core/section");
    open("Background");
    expect(overlayLabels()).toEqual([]);
  });

  it("is not offered over an image cleared with none", () => {
    // `none` clears an image; the compiler lays no layer over it.
    mount("core/section", {
      base: { [BASE_BREAKPOINT]: { background: { url: "none" } } },
    });
    open("Background");
    expect(overlayLabels()).toEqual([]);
  });

  it("is offered over an image, its strength in percent", () => {
    mount("core/section", {
      base: { [BASE_BREAKPOINT]: { background: { url: "/hills.jpg" } } },
    });
    open("Background");
    expect(overlayLabels()).toEqual(["Overlay", "Overlay strength"]);
    expect(
      screen
        .getByRole("slider", { name: /overlay strength/i })
        .getAttribute("aria-valuenow")
    ).toBe("50");
  });
});

describe("a shared style's overlay", () => {
  const overlayLabels = () =>
    screen.queryAllByText(/^Overlay/).map(each => each.textContent);
  /** A shared style storing what is given, as the panel's target. */
  const shared = (styles: BlockNode["styles"]) => ({
    kind: "shared" as const,
    worn: [],
    style: { id: "cls-1", name: "Hero", styles } as never,
    readOnly: undefined,
    write: async () => undefined,
  });

  it("is offered over the style's own image while the block has none", () => {
    mount(
      "core/section",
      undefined,
      shared({
        base: { [BASE_BREAKPOINT]: { background: { url: "/hills.jpg" } } },
      })
    );
    open("Background");
    expect(overlayLabels()).toEqual(["Overlay", "Overlay strength"]);
  });

  it("is not offered over the block's image while the style has none", () => {
    mount(
      "core/section",
      { base: { [BASE_BREAKPOINT]: { background: { url: "/hills.jpg" } } } },
      shared({ base: { [BASE_BREAKPOINT]: { color: "#fff" } } })
    );
    open("Background");
    expect(overlayLabels()).toEqual([]);
  });
});

describe("the overlay, judged by the image that wins here", () => {
  const overlayLabels = () =>
    screen.queryAllByText(/^Overlay/).map(each => each.textContent);
  /** The background image the cascade records for the Section. */
  const image = (value: string) => ({
    origin: { kind: "node", id: "n" },
    property: "background-image",
    value,
    state: "base",
    breakpoint: BASE_BREAKPOINT,
  });

  it("is not offered where the winning image is none, whatever another state stores", () => {
    mount(
      "core/section",
      {
        base: { [BASE_BREAKPOINT]: { background: { url: "none" } } },
        hover: { [BASE_BREAKPOINT]: { background: { url: "/hills.jpg" } } },
      },
      undefined,
      [image("none")]
    );
    open("Background");
    expect(overlayLabels()).toEqual([]);
  });

  it("is offered where the winning image paints", () => {
    mount("core/section", undefined, undefined, [
      image('var(--nx-pb-overlay-layer,) url("/hills.jpg")'),
    ]);
    open("Background");
    expect(overlayLabels()).toEqual(["Overlay", "Overlay strength"]);
  });

  it("stays offered while an overlay of its own is stored, so it can be cleared", () => {
    mount(
      "core/section",
      {
        base: {
          [BASE_BREAKPOINT]: { background: { url: "none", overlay: "#000" } },
        },
      },
      undefined,
      [image("none")]
    );
    open("Background");
    expect(overlayLabels()).toEqual(["Overlay", "Overlay strength"]);
  });
});

describe("replacing a scaled variable", () => {
  it("keeps its scale, the size it was set to", () => {
    expect(pickedReference("space.3", 0.75)).toEqual({
      $token: "space.3",
      times: 0.75,
    });
    expect(pickedReference("space.3", undefined)).toEqual({
      $token: "space.3",
    });
  });
});
