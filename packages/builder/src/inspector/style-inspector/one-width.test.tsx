// @vitest-environment jsdom

/**
 * A block's width is set in one place: Width under "Inside its parent". Its
 * Fixed number is drawn there, starting at the width the canvas draws the
 * block at; Size keeps Min width and Max width and draws no Width of its own,
 * except where "Inside its parent" isn't drawn (a style edited on its own).
 * A Button's Full width is Width's Fill, read and written as one value.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
  type SiteTokenSet,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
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

import { useEditorState, type EditorState } from "../../store/editor-state";
import {
  planChildWidth,
  planChildWidthReset,
  type ChildFit,
  type LayoutTiers,
  type LayoutValues,
  type ParentArrangement,
} from "../../styles/plain-layout";
import { InspectorPanel } from "../inspector-panel";

import { widthFieldPlace } from "./plain-parent-controls";
import { StyleInspectorPanel } from "./style-inspector-panel";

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

beforeEach(() => registerBlocks(coreBlocks as never, { source: "core" }));
afterEach(() => {
  cleanup();
  clearBlocks();
  vi.restoreAllMocks();
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "md", label: "Tablet", maxWidth: 1024 },
  ],
  container: [],
} as BreakpointSet;

const STACK = {};
const ROW = { display: "flex" };
const GRID = { display: "grid" };

function versionOf(type: string): number {
  return coreBlocks.find(each => each.name === type)?.version ?? 1;
}

/** The props a block is placed with, which a Box and a Button need. */
const CHILD_PROPS: Readonly<Record<string, Record<string, unknown>>> = {
  "core/box": { as: "div" },
  "core/button": { label: "Go", type: "button" },
  "core/text": { text: "Hello" },
};

/** A Box arranged as given, holding one block of the given type. */
function pageOf(
  parentStyles: Record<string, string>,
  childType: string,
  childStyles?: Record<string, unknown>
): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      {
        id: "box",
        type: "core/box",
        version: versionOf("core/box"),
        props: { as: "div" },
        styles: { base: { base: parentStyles } },
        slots: {
          children: [
            {
              id: "child",
              type: childType,
              version: versionOf(childType),
              props: CHILD_PROPS[childType] ?? {},
              ...(childStyles === undefined
                ? {}
                : { styles: { base: { base: childStyles } } }),
            } as BlockNode,
          ],
        },
      } as BlockNode,
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

/** A site with one size variable, which a width field offers. */
const TOKENS: SiteTokenSet = {
  tokens: [
    { name: "content.card", kind: "dimension", values: { light: "580px" } },
  ],
};

function Host({
  page,
  canvasRoot,
  breakpoint = BASE_BREAKPOINT,
}: {
  page: BlockDocument;
  canvasRoot?: HTMLElement;
  breakpoint?: string;
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <InspectorPanel
      editor={state}
      breakpoints={BREAKPOINTS}
      breakpoint={breakpoint as never}
      canvasRoot={canvasRoot}
      tokens={TOKENS}
    />
  );
}

/** Opens a Style section by its key, if it is drawn and closed. */
function openSection(key: string): void {
  const header = document.querySelector<HTMLElement>(
    `[data-section="${key}"] [data-slot="accordion-trigger"]`
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The block of a page selected, Inside its parent and Size open. */
function mountPage(
  page: BlockDocument,
  canvasRoot?: HTMLElement,
  breakpoint?: string
): void {
  render(<Host page={page} canvasRoot={canvasRoot} breakpoint={breakpoint} />);
  act(() => editor().select("child"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  openSection("inside-parent");
  openSection("size");
}

function fields(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '[data-control="inside-parent"]'
  );
  if (found === null) throw new Error("no Inside its parent");
  return found;
}

function section(key: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-section="${key}"]`);
  if (found === null) throw new Error(`no ${key} section`);
  return found;
}

/** The raw rows a section draws, by property. */
function rowsOf(key: string): string[] {
  return [...section(key).querySelectorAll("[data-property]")].map(
    row => row.getAttribute("data-property") ?? ""
  );
}

/**
 * The Width field under Inside its parent's Width: Size's own field, units,
 * variables and reset and all, drawn there while Width reads Fixed or Custom.
 */
function widthField(): HTMLElement | null {
  return fields().querySelector<HTMLElement>('[data-property="width"]');
}

/** The number the Width field shows, its unit beside it. */
function widthNumber(): string | undefined {
  return widthField()?.querySelector<HTMLInputElement>("input")?.value;
}

function choose(axis: string, choice: string): void {
  fireEvent.click(
    within(within(fields()).getByRole("radiogroup", { name: axis })).getByRole(
      "radio",
      { name: choice }
    )
  );
}

function chosen(axis: string): string | undefined {
  const group = within(fields()).getByRole("radiogroup", { name: axis });
  return (
    within(group)
      .getAllByRole("radio")
      .find(radio => radio.getAttribute("aria-checked") === "true")
      // Drawn as an icon, a choice is named by its words.
      ?.getAttribute("aria-label")
      ?.trim()
  );
}

function stored(): Record<string, unknown> {
  const node = findNode(editor().document.nodes, "child");
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.base ?? {};
}

describe("one Width, under Inside its parent", () => {
  const blocks = ["core/text", "core/image", "core/box", "core/button"];
  const parents = [
    ["a Stack", STACK],
    ["a Row", ROW],
    ["a Grid", GRID],
  ] as const;

  for (const type of blocks) {
    for (const [name, parent] of parents) {
      it(`is the one Width for ${type} in ${name}, its Fixed number there`, () => {
        mountPage(pageOf(parent, type));
        expect(
          within(fields()).getAllByRole("radiogroup", { name: "Width" })
        ).toHaveLength(1);
        // Size keeps the limits and draws no Width of its own.
        expect(rowsOf("size")).not.toContain("width");
        expect(rowsOf("size")).toEqual(
          expect.arrayContaining(["minWidth", "maxWidth"])
        );
        choose("Width", "Fixed");
        expect(widthField()).not.toBeNull();
        // A width of its own now, still not drawn a second time in Size.
        expect(stored().width).toBeDefined();
        expect(rowsOf("size")).not.toContain("width");
        expect(rowsOf("size")).toEqual(
          expect.arrayContaining(["minWidth", "maxWidth"])
        );
      });
    }
  }

  it("draws the width field under Width while it reads Custom, so the value set is never hidden", () => {
    // A grow of 3 is no choice of Width's: it reads Custom.
    mountPage(pageOf(ROW, "core/text", { flexGrow: "3", width: "40%" }));
    expect(chosen("Width")).toBeUndefined();
    expect(widthNumber()).toBe("40");
    expect(rowsOf("size")).not.toContain("width");
  });

  it("draws no width field while Width reads Fill or Fit, whose choice is the width", () => {
    mountPage(pageOf(ROW, "core/text"));
    choose("Width", "Fill");
    expect(widthField()).toBeNull();
    choose("Width", "Fit");
    expect(widthField()).toBeNull();
    expect(rowsOf("size")).not.toContain("width");
  });
});

describe("the width field, found by Find a setting where it is drawn", () => {
  const search = () =>
    screen.getByRole("searchbox", { name: "Find a setting" });
  /** Every width field drawn, and whether the filter shows it. */
  const drawnWidths = () =>
    [...document.querySelectorAll<HTMLElement>('[data-property="width"]')].map(
      row => ({
        section: row.closest("[data-section]")?.getAttribute("data-section"),
        shown: row.closest("[hidden]") === null,
      })
    );

  /** A component's top block: no parent is known, so Size keeps Width. */
  function inComponent(): BlockDocument {
    return {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "component",
      nodes: [
        {
          id: "child",
          type: "core/text",
          version: versionOf("core/text"),
          props: CHILD_PROPS["core/text"],
          styles: { base: { base: { width: "40%" } } },
        } as BlockNode,
      ],
    } as BlockDocument;
  }

  const cases: readonly (readonly [
    string,
    () => BlockDocument,
    readonly { section: string; shown: boolean }[],
  ])[] = [
    [
      "a Custom width",
      () => pageOf(ROW, "core/text", { flexGrow: "3", width: "40%" }),
      [{ section: "inside-parent", shown: true }],
    ],
    [
      "a Fixed width",
      () => pageOf(STACK, "core/text", { width: "40%" }),
      [{ section: "inside-parent", shown: true }],
    ],
    // Fill's choice is the width: no field to find, nothing hidden.
    ["a Fill width", () => pageOf(STACK, "core/text", { width: "100%" }), []],
    [
      "a width where no parent is known",
      inComponent,
      [{ section: "size", shown: true }],
    ],
  ];

  for (const [name, page, expected] of cases) {
    it(`keeps ${name} in view through a search for it and through Set here`, () => {
      mountPage(page());
      fireEvent.change(search(), { target: { value: "width" } });
      expect(drawnWidths()).toEqual(expected);
      fireEvent.change(search(), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Set here" }));
      expect(drawnWidths()).toEqual(expected);
    });
  }
});

describe("the Width field while it is typed in", () => {
  it("stays drawn while focused, though a value typed reads as Fill, and goes on leaving it", () => {
    mountPage(pageOf(STACK, "core/text", { width: "50%" }));
    const input = widthField()!.querySelector<HTMLInputElement>("input")!;
    act(() => input.focus());
    fireEvent.change(input, { target: { value: "100" } });
    // Written as it is typed: 100% in a Stack is Fill.
    expect(stored().width).toBe("100%");
    expect(chosen("Width")).toBe("Fill");
    expect(widthField()?.querySelector("input")).toBe(input);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "100.5" } });
    expect(stored().width).toBe("100.5%");
    act(() => input.blur());
    fireEvent.blur(input);
    expect(chosen("Width")).toBe("Fixed");
  });
});

describe("where the Width field is drawn", () => {
  it("is one answer: Size with no parent, none for Fill or Fit, else under Width", () => {
    expect(widthFieldPlace("fixed", false)).toBe("size");
    expect(widthFieldPlace(undefined, false)).toBe("size");
    expect(widthFieldPlace("fill", true)).toBe("none");
    expect(widthFieldPlace("fit", true)).toBe("none");
    expect(widthFieldPlace("fixed", true)).toBe("inside-parent");
    expect(widthFieldPlace("custom", true)).toBe("inside-parent");
    // Not read yet (the Style tab closed): where Width would draw it.
    expect(widthFieldPlace(undefined, true)).toBe("inside-parent");
  });
});

describe("a Fixed width and the site's widths", () => {
  /** Picks the site's one width from a field's list of them. */
  function pickCard(field: HTMLElement): void {
    fireEvent.click(
      within(field).getByRole("button", { name: /^Saved widths: \d+$/ })
    );
    fireEvent.click(screen.getByRole("option", { name: /^Content card/ }));
  }
  const maxWidthField = () =>
    section("size").querySelector<HTMLElement>('[data-property="maxWidth"]')!;
  const CARD = { $token: "content.card" };
  const CENTERED = { inlineStart: "auto", inlineEnd: "auto" };
  const line = () =>
    document.querySelector<HTMLElement>("[data-named-width]")?.textContent;

  it("keeps a width picked in Width in Max width, centers the block, and says so, as one step", () => {
    mountPage(pageOf(STACK, "core/text", { width: "320px" }));
    expect(line()).toBeUndefined();
    pickCard(widthField()!);
    expect(stored()).toEqual({ maxWidth: CARD, margin: CENTERED });
    expect(line()).toBe("No wider than Content card, set in Max width.");
    act(() => editor().undo());
    expect(stored()).toEqual({ width: "320px" });
    expect(line()).toBeUndefined();
  });

  it("centers a block whose width is picked in Max width, by its parent", () => {
    for (const [parent, place] of [
      [STACK, { margin: CENTERED }],
      [GRID, { justifySelf: "center" }],
      [ROW, {}],
    ] as const) {
      mountPage(pageOf(parent, "core/text"));
      pickCard(maxWidthField());
      expect(stored()).toEqual({ maxWidth: CARD, ...place });
      cleanup();
    }
  });

  it("shows a bound width as its variable, under Width", () => {
    mountPage(
      pageOf(STACK, "core/text", { width: { $token: "content.card" } })
    );
    expect(chosen("Width")).toBe("Fixed");
    const chip = within(widthField()!).getByRole("group", { name: "Width" });
    expect(chip.classList.contains("nx-variable-chip")).toBe(true);
    expect(rowsOf("size")).not.toContain("width");
  });
});

describe("Fixed, starting at the width the block is drawn at", () => {
  /** A canvas drawing the Box and its Image, the Image at a measured width. */
  function canvasDrawing(width: string): HTMLElement {
    const canvasRoot = document.createElement("div");
    canvasRoot.innerHTML =
      '<div data-nx-node="box"><img data-nx-node="child" alt=""></div>';
    document.body.append(canvasRoot);
    const image = canvasRoot.querySelector('[data-nx-node="child"]');
    const real = window.getComputedStyle.bind(window);
    // jsdom lays nothing out, so the drawn width is given.
    vi.spyOn(window, "getComputedStyle").mockImplementation(((
      element: Element,
      pseudo?: string | null
    ) => {
      if (element === image) {
        return {
          writingMode: "horizontal-tb",
          direction: "ltr",
          display: "block",
          width,
        } as unknown as CSSStyleDeclaration;
      }
      return real(element, pseudo);
    }) as typeof window.getComputedStyle);
    return canvasRoot;
  }

  it("starts a 580px image at 580, rounded as people say it", () => {
    const canvasRoot = canvasDrawing("579.6px");
    try {
      mountPage(pageOf(STACK, "core/image"), canvasRoot);
      choose("Width", "Fixed");
      expect(stored().width).toBe("580px");
      expect(widthNumber()).toBe("580");
    } finally {
      canvasRoot.remove();
    }
  });

  it("starts from the drawn width again after Fill, not from a width cleared", () => {
    const canvasRoot = canvasDrawing("580px");
    try {
      mountPage(pageOf(STACK, "core/image", { width: "12rem" }), canvasRoot);
      choose("Width", "Fill");
      choose("Width", "Fixed");
      expect(stored().width).toBe("580px");
    } finally {
      canvasRoot.remove();
    }
  });
});

describe("Width at a smaller device", () => {
  /** A Text 600px wide on Desktop and 300px on Tablet, in a Stack. */
  function narrowerOnTablet(): BlockDocument {
    const page = pageOf(STACK, "core/text");
    const box = page.nodes[0]!;
    const text = box.slots!.children![0]!;
    return {
      ...page,
      nodes: [
        {
          ...box,
          slots: {
            children: [
              {
                ...text,
                styles: {
                  base: { base: { width: "600px" }, md: { width: "300px" } },
                },
              } as BlockNode,
            ],
          },
        } as BlockNode,
      ],
    };
  }
  const reset = () =>
    within(fields()).queryByRole("button", { name: /^Reset Width at Tablet/ });
  const tabletWidth = () => {
    const node = findNode(editor().document.nodes, "child");
    const styles = node?.styles as
      | Record<string, Record<string, Record<string, unknown>>>
      | undefined;
    return styles?.base?.md?.width;
  };

  it("resets there, so the device follows the wider one again", () => {
    mountPage(narrowerOnTablet(), undefined, "md");
    expect(widthNumber()).toBe("300");
    fireEvent.click(reset()!);
    expect(tabletWidth()).toBeUndefined();
    expect(stored().width).toBe("600px");
    // Desktop's width is what Width reads now (the field shows it as
    // inherited where the canvas's cascade answers, which this host has not).
    expect(chosen("Width")).toBe("Fixed");
    // Nothing of its own left at Tablet: no reset to offer.
    expect(reset()).toBeNull();
  });

  it("resets a Fill chosen there, which draws no field, back to the wider width", () => {
    mountPage(narrowerOnTablet(), undefined, "md");
    choose("Width", "Fill");
    expect(widthField()).toBeNull();
    fireEvent.click(reset()!);
    expect(tabletWidth()).toBeUndefined();
    expect(chosen("Width")).toBe("Fixed");
    expect(widthField()).not.toBeNull();
  });

  it("offers no reset of a choice where nothing beneath would show through", () => {
    // Fill at the widest device, over nothing: its own choice, changed by
    // choosing another.
    mountPage(pageOf(STACK, "core/text"));
    choose("Width", "Fill");
    expect(
      within(fields()).queryByRole("button", { name: /^Reset Width/ })
    ).toBeNull();
  });
});

describe("the child rows in a Row", () => {
  it("keeps Grow, Shrink, Starting size and Order in view, whatever Width reads", () => {
    for (const choice of ["Fill", "Fit", "Fixed"]) {
      mountPage(pageOf(ROW, "core/text"));
      choose("Width", choice);
      expect(rowsOf("inside-parent")).toEqual(
        expect.arrayContaining(["flexGrow", "flexShrink", "flexBasis", "order"])
      );
      // No fold holds them.
      expect(section("inside-parent").textContent).not.toMatch(/More/);
      cleanup();
    }
  });
});

describe("a Button's Full width", () => {
  // The display the Button's own styles draw it with, which the canvas's
  // cascade gives the panel in the app: an inline-block, as wide as its
  // label until given a width.
  const BUTTON = { display: "inline-block" };
  const button = (parent: Record<string, string>) =>
    pageOf(parent, "core/button", BUTTON);
  const fullWidth = () =>
    within(section("size")).getByRole("switch", { name: "Full width" });
  const on = () => fullWidth().getAttribute("aria-checked") === "true";
  /** The switch whether or not the panel's filter hides it. */
  const anyFullWidth = () =>
    within(section("size")).getByRole("switch", {
      name: "Full width",
      hidden: true,
    });

  it("reads Fill when turned on, and turns off when Width is Fit", () => {
    for (const parent of [STACK, ROW, GRID]) {
      mountPage(button(parent));
      // From Fit: a Grid's cell stretches an untouched Button, which reads
      // Fill there already.
      choose("Width", "Fit");
      expect(on()).toBe(false);
      fireEvent.click(fullWidth());
      expect(on()).toBe(true);
      expect(chosen("Width")).toBe("Fill");
      choose("Width", "Fit");
      expect(on()).toBe(false);
      choose("Width", "Fill");
      expect(on()).toBe(true);
      fireEvent.click(fullWidth());
      expect(chosen("Width")).toBe("Fit");
      cleanup();
    }
  });

  it("reads a Grid's stretched Button as Full width, as Width reads it Fill", () => {
    mountPage(button(GRID));
    expect(chosen("Width")).toBe("Fill");
    expect(on()).toBe(true);
  });

  it("stays in view under Set here once turned on, as Width's Fill it writes", () => {
    for (const parent of [STACK, ROW, GRID]) {
      mountPage(button(parent));
      choose("Width", "Fit");
      fireEvent.click(fullWidth());
      fireEvent.click(screen.getByRole("button", { name: "Set here" }));
      expect(anyFullWidth().closest("[hidden]")).toBeNull();
      // Found by the CSS it writes in this parent too.
      fireEvent.click(screen.getByRole("button", { name: "Set here" }));
      fireEvent.change(
        screen.getByRole("searchbox", { name: "Find a setting" }),
        { target: { value: parent === ROW ? "flex-grow" : "width" } }
      );
      expect(anyFullWidth().closest("[hidden]")).toBeNull();
      cleanup();
    }
  });

  it("writes nothing on an untouched Button", () => {
    for (const parent of [STACK, ROW]) {
      mountPage(button(parent));
      expect(on()).toBe(false);
      expect(chosen("Width")).toBe("Fit");
      expect(stored()).toEqual(BUTTON);
      cleanup();
    }
  });

  it("turned on and off again, leaves a Row's Button as it was", () => {
    mountPage(button(ROW));
    fireEvent.click(fullWidth());
    expect(on()).toBe(true);
    fireEvent.click(fullWidth());
    expect(stored()).toEqual(BUTTON);
    expect(chosen("Width")).toBe("Fit");
  });

  it("turned on and off again, leaves a Stack's Button as wide as its label", () => {
    mountPage(button(STACK));
    fireEvent.click(fullWidth());
    expect(on()).toBe(true);
    fireEvent.click(fullWidth());
    // Fit's own width: an inline-block Button's automatic width is its
    // content's, so the two draw the same.
    expect(stored()).toEqual({ ...BUTTON, width: "fit-content" });
    expect(chosen("Width")).toBe("Fit");
  });
});

describe("a Button style, edited on its own", () => {
  it("draws Width in its Size group, where no parent is known", () => {
    const document = {
      formatVersion: DOCUMENT_FORMAT_VERSION,
      kind: "page",
      nodes: [
        {
          id: "child",
          type: "core/button",
          version: versionOf("core/button"),
          props: CHILD_PROPS["core/button"],
        },
      ],
    } as unknown as BlockDocument;
    const stand = {
      document,
      selectedId: "child",
      selection: { ids: ["child"], primary: "child" },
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
    } as unknown as EditorState;
    render(
      <StyleInspectorPanel
        editor={stand}
        target={{
          kind: "shared",
          worn: [],
          style: { id: "cls-1", name: "Primary", styles: {} } as never,
          readOnly: undefined,
          write: async () => undefined,
        }}
      />
    );
    openSection("size");
    expect(document.nodes).toHaveLength(1);
    expect(
      globalThis.document.querySelector('[data-control="inside-parent"]')
    ).toBeNull();
    expect(rowsOf("size")).toEqual(
      expect.arrayContaining(["width", "minWidth", "maxWidth"])
    );
  });
});

describe("Width's reset at a device", () => {
  /** Desktop's values beneath, a Tablet's own over them. */
  function tiersOf(desktop: LayoutValues, tablet: LayoutValues): LayoutTiers {
    return {
      order: ["base", "md"],
      own: device => (device === "md" ? tablet : desktop),
      inForce: device =>
        device === "md" ? { ...desktop, ...tablet } : desktop,
    };
  }

  it("clears what Width and Align wrote there, and keeps a margin that is spacing", () => {
    const writes = planChildWidthReset(
      tiersOf(
        { width: "600px", marginInlineStart: "auto" },
        { width: "300px", marginInlineStart: "auto", marginInlineEnd: "12px" }
      ),
      "md",
      "flow"
    );
    expect(writes).toEqual([
      { device: "md", property: "width", value: null },
      { device: "md", property: "marginInlineStart", value: null },
    ]);
  });

  it("clears the zero margins Fill wrote there to undo a wider device's centering", () => {
    const writes = planChildWidthReset(
      tiersOf(
        { width: "300px", marginInlineStart: "auto", marginInlineEnd: "auto" },
        { width: "auto", marginInlineStart: "0", marginInlineEnd: "0px" }
      ),
      "md",
      "flow"
    );
    expect(writes).toEqual([
      { device: "md", property: "width", value: null },
      { device: "md", property: "marginInlineStart", value: null },
      { device: "md", property: "marginInlineEnd", value: null },
    ]);
  });

  it("offers nothing where no value beneath would show through", () => {
    expect(
      planChildWidthReset(tiersOf({}, { width: "300px" }), "md", "flow")
    ).toEqual([]);
    expect(
      planChildWidthReset(tiersOf({ width: "600px" }, {}), "base", "flow")
    ).toEqual([]);
  });
});

describe("what Fill, Fit and Fixed write", () => {
  /** A block with no values of its own, laid out as given. */
  function tiersOf(values: LayoutValues = {}): LayoutTiers {
    return {
      order: ["base"],
      own: () => values,
      inForce: () => values,
    };
  }
  const writesOf = (
    parent: ParentArrangement,
    choice: ChildFit,
    values?: LayoutValues
  ) =>
    Object.fromEntries(
      planChildWidth(tiersOf(values), "base", parent, choice, "300px").map(
        write => [write.property, write.value]
      )
    );

  it("writes what each choice wrote before, so stored blocks render the same", () => {
    expect({
      flow: [
        writesOf("flow", "fill"),
        writesOf("flow", "fit"),
        writesOf("flow", "fixed"),
      ],
      inlineFlow: [writesOf("flow", "fill", { display: "inline-block" })],
      column: [
        writesOf("column", "fill"),
        writesOf("column", "fit"),
        writesOf("column", "fixed"),
      ],
      row: [
        writesOf("row", "fill"),
        writesOf("row", "fit"),
        writesOf("row", "fixed"),
      ],
      grid: [
        writesOf("grid", "fill"),
        writesOf("grid", "fit"),
        writesOf("grid", "fixed"),
      ],
    }).toEqual({
      flow: [{ width: null }, { width: "fit-content" }, { width: "300px" }],
      inlineFlow: [{ width: "100%" }],
      column: [
        { width: null, alignSelf: "stretch" },
        { width: "fit-content", alignSelf: null },
        { width: "300px", alignSelf: null },
      ],
      row: [
        {
          flexGrow: "1",
          flexShrink: "1",
          flexBasis: "0",
          minWidth: "0",
          width: null,
        },
        {
          flexGrow: null,
          flexShrink: null,
          flexBasis: null,
          minWidth: null,
          width: null,
        },
        {
          width: "300px",
          flexShrink: "0",
          flexGrow: null,
          flexBasis: null,
          minWidth: null,
        },
      ],
      grid: [
        { justifySelf: "stretch", width: null },
        { width: "fit-content", justifySelf: null },
        { width: "300px", justifySelf: null },
      ],
    });
  });
});
