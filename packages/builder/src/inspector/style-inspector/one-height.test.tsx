// @vitest-environment jsdom

/**
 * A block's height is set in one place: Height in Size, in every parent.
 * Under a Row or a Grid it offers Fill, Fit and Fixed there, Fixed drawing
 * Size's own Height field under the choices; under a Stack, or a Row stacked
 * at the edited device, it is the plain field. "Inside its parent" holds
 * Width only. Min height and Max height are up front in Size beside Min width
 * and Max width.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  compilePageCss,
  DOCUMENT_FORMAT_VERSION,
  findNode,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type BreakpointSet,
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
  planChildHeight,
  planChildSize,
  planChildSizeReset,
  type ChildFit,
  type LayoutTiers,
  type LayoutValues,
  type ParentArrangement,
} from "../../styles/plain-layout";
import { inspectSelection } from "../inspector";
import { InspectorPanel } from "../inspector-panel";
import { styleEntries } from "../settings-entries";

import {
  axisFieldPlace,
  CHILD_SIZE_IDS,
  HEIGHT_SLOT_IDS,
  offersHeightChoices,
} from "./plain-parent-controls";
import { inspectStyle } from "./style-inspector";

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

/** Values by device, as a block stores them. */
type ByDevice = Record<string, Record<string, unknown>>;

/** A Box arranged as given, holding one block of the given type. */
function pageOf(
  parentStyles: ByDevice,
  childType: string,
  childStyles?: ByDevice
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
        styles: { base: parentStyles },
        slots: {
          children: [
            {
              id: "child",
              type: childType,
              version: versionOf(childType),
              props: CHILD_PROPS[childType] ?? {},
              ...(childStyles === undefined
                ? {}
                : { styles: { base: childStyles } }),
            } as BlockNode,
          ],
        },
      } as BlockNode,
    ],
  } as BlockDocument;
}

/** At the widest device only. */
const desktop = (values: Record<string, unknown>): ByDevice => ({
  base: values,
});

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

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
  options: { canvasRoot?: HTMLElement; breakpoint?: string } = {}
): void {
  render(
    <Host
      page={page}
      canvasRoot={options.canvasRoot}
      breakpoint={options.breakpoint}
    />
  );
  act(() => editor().select("child"));
  fireEvent.mouseDown(screen.getByRole("tab", { name: "Style" }));
  openSection("inside-parent");
  openSection("size");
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

/** Every Height choice group drawn, by the section it is drawn in. */
function heightChoices(): string[] {
  return [...document.querySelectorAll<HTMLElement>('[role="radiogroup"]')]
    .filter(group => {
      const labelId = group.getAttribute("aria-labelledby");
      const label = labelId === null ? null : document.getElementById(labelId);
      return label?.textContent === "Height";
    })
    .map(
      group =>
        group.closest("[data-section]")?.getAttribute("data-section") ?? ""
    );
}

/** Size's own Height field, wherever it is drawn. */
function heightFields(): HTMLElement[] {
  return [
    ...document.querySelectorAll<HTMLElement>('[data-property="height"]'),
  ];
}

function choose(choice: string): void {
  fireEvent.click(
    within(
      within(section("size")).getByRole("radiogroup", { name: "Height" })
    ).getByRole("radio", { name: choice })
  );
}

function chosen(): string | undefined {
  const group = within(section("size")).getByRole("radiogroup", {
    name: "Height",
  });
  return (
    within(group)
      .getAllByRole("radio")
      .find(radio => radio.getAttribute("aria-checked") === "true")
      // Drawn as an icon, a choice is named by its words.
      ?.getAttribute("aria-label")
      ?.trim()
  );
}

function stored(device = "base"): Record<string, unknown> {
  const node = findNode(editor().document.nodes, "child");
  const styles = node?.styles as
    | Record<string, Record<string, Record<string, unknown>>>
    | undefined;
  return styles?.base?.[device] ?? {};
}

describe("one Height, in Size", () => {
  const blocks = ["core/text", "core/image", "core/box", "core/button"];

  for (const type of blocks) {
    for (const [name, parent] of [
      ["a Row", ROW],
      ["a Grid", GRID],
    ] as const) {
      it(`offers Fill, Fit and Fixed in Size for ${type} in ${name}, and no Height under Inside its parent`, () => {
        mountPage(pageOf(desktop(parent), type));
        expect(heightChoices()).toEqual(["size"]);
        expect(
          within(section("inside-parent")).getAllByRole("radiogroup", {
            name: "Width",
          })
        ).toHaveLength(1);
        choose("Fixed");
        // Fixed shows its number in Size, in Size's own Height field.
        expect(stored().height).toBe("200px");
        const drawn = heightFields();
        expect(drawn).toHaveLength(1);
        expect(
          drawn[0]?.closest("[data-section]")?.getAttribute("data-section")
        ).toBe("size");
        expect(drawn[0]?.querySelector("input")?.value).toBe("200");
      });
    }

    it(`draws the plain Height field for ${type} in a Stack`, () => {
      mountPage(pageOf(desktop(STACK), type));
      expect(heightChoices()).toEqual([]);
      expect(heightFields()).toHaveLength(1);
      expect(rowsOf("size")).toContain("height");
      expect(rowsOf("inside-parent")).not.toContain("height");
    });
  }

  it("draws the plain field in a Row stacked at the edited device", () => {
    mountPage(
      pageOf({ base: ROW, md: { flexDirection: "column" } }, "core/text"),
      { breakpoint: "md" }
    );
    expect(heightChoices()).toEqual([]);
    expect(rowsOf("size")).toContain("height");
  });

  it("draws no field while Height reads Fill or Fit, whose choice is the height", () => {
    mountPage(pageOf(desktop(ROW), "core/text"));
    choose("Fill");
    expect(heightFields()).toEqual([]);
    choose("Fit");
    expect(heightFields()).toEqual([]);
    expect(chosen()).toBe("Fit");
  });

  it("says a Custom Height is set under Inside its parent, where its alignment is", () => {
    mountPage(
      pageOf(
        desktop(ROW),
        "core/text",
        desktop({ alignSelf: "center", height: "40%" })
      )
    );
    expect(section("size").textContent).toContain(
      "Custom: set another way, under Inside its parent."
    );
    // The alignment that makes it Custom is drawn there.
    expect(rowsOf("inside-parent")).toContain("alignSelf");
  });

  it("draws the field under the choices while Height reads Custom, so the value set is never hidden", () => {
    // Centered by its own alignment, which no Height choice writes.
    mountPage(
      pageOf(
        desktop(ROW),
        "core/text",
        desktop({ alignSelf: "center", height: "40%" })
      )
    );
    expect(chosen()).toBeUndefined();
    expect(heightFields()[0]?.querySelector("input")?.value).toBe("40");
  });

  it("keeps Min height and Max height up front in Size, beside Min width and Max width", () => {
    for (const parent of [STACK, ROW, GRID]) {
      mountPage(pageOf(desktop(parent), "core/text"));
      const rows = rowsOf("size");
      const from = rows.indexOf("minWidth");
      // The four limits side by side, widths first.
      expect(rows.slice(from, from + 4)).toEqual([
        "minWidth",
        "maxWidth",
        "minHeight",
        "maxHeight",
      ]);
      cleanup();
    }
  });
});

describe("a block whose sections can't draw Height's choices", () => {
  // Core blocks offer the child rows with their sizes (one dimensions
  // group); a block of another kind might offer one without the other.
  const row = (property: string) => ({ property }) as never;
  const sizeWith = (...properties: string[]) =>
    ({
      key: "size",
      label: "Size",
      properties: properties.map(row),
    }) as never;
  const insideParent = {
    key: "inside-parent",
    label: "Inside its parent",
    properties: [row("alignSelf")],
  } as never;

  it("draws them only with Size's Height to draw them in and Inside its parent to hold what they write", () => {
    expect(
      offersHeightChoices([insideParent, sizeWith("width", "height")])
    ).toBe(true);
    expect(offersHeightChoices([sizeWith("width", "height")])).toBe(false);
    expect(offersHeightChoices([insideParent, sizeWith("width")])).toBe(false);
  });

  it("files no Height choices in the settings search where they aren't drawn", () => {
    const page = pageOf(desktop(ROW), "core/text");
    const sections = (inspectStyle(page, "child")?.sections ?? []).filter(
      section => section.key !== "inside-parent"
    );
    const entries = styleEntries(
      sections,
      inspectSelection(page, "child"),
      undefined,
      "row"
    );
    expect(entries.some(entry => entry.id === CHILD_SIZE_IDS.height)).toBe(
      false
    );
    // The height itself is still found, as the plain field it is.
    expect(
      entries.filter(entry => entry.id === "height").map(entry => entry.section)
    ).toEqual(["size"]);
  });
});

describe("what each Height choice writes", () => {
  /** A block with no values of its own, laid out as given. */
  function tiersOf(flow?: LayoutTiers["flow"]): LayoutTiers {
    return {
      order: ["base"],
      own: () => ({}),
      inForce: () => ({}),
      ...(flow === undefined ? {} : { flow }),
    };
  }
  const writesOf = (
    parent: ParentArrangement,
    choice: ChildFit,
    flow?: LayoutTiers["flow"]
  ) =>
    Object.fromEntries(
      planChildSize(
        tiersOf(flow),
        "base",
        parent,
        "height",
        choice,
        "300px"
      ).map(write => [write.property, write.value])
    );

  it("writes what round one's Height choice wrote, so stored blocks render the same", () => {
    expect({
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
      row: [
        { alignSelf: "stretch", height: null },
        { alignSelf: "start", height: null },
        { height: "300px", alignSelf: null },
      ],
      grid: [
        { alignSelf: "stretch", height: null },
        { alignSelf: "start", height: null },
        { height: "300px", alignSelf: null },
      ],
    });
    // The planner the mapping table is known by agrees with it.
    expect(
      planChildHeight(tiersOf(), "base", "fixed", "300px", "grid")
    ).toEqual(
      planChildSize(tiersOf(), "base", "grid", "height", "fixed", "300px")
    );
  });

  it("writes the mapping's values from the panel, choice by choice", () => {
    const expected: Readonly<Record<string, Record<string, unknown>>> = {
      Fill: { alignSelf: "stretch" },
      Fit: { alignSelf: "start" },
      Fixed: { height: "200px" },
    };
    for (const choice of ["Fill", "Fit", "Fixed"]) {
      mountPage(pageOf(desktop(ROW), "core/text"));
      choose(choice);
      expect(stored()).toEqual(expected[choice]);
      cleanup();
    }
  });
});

describe("Height, found by Find a setting and Only changed", () => {
  const search = () =>
    screen.getByRole("searchbox", { name: "Find a setting" });
  /** Height's row in Size, choices or field, and whether the filter shows it. */
  const heightShown = () => {
    const group = within(section("size")).queryByRole("radiogroup", {
      name: "Height",
      hidden: true,
    });
    const row = group ?? heightFields()[0] ?? null;
    return row === null ? "none" : row.closest("[hidden]") === null;
  };

  const cases: readonly (readonly [string, () => BlockDocument])[] = [
    [
      "a Fill height in a Row",
      () =>
        pageOf(desktop(ROW), "core/text", desktop({ alignSelf: "stretch" })),
    ],
    [
      "a Fixed height in a Row",
      () => pageOf(desktop(ROW), "core/text", desktop({ height: "120px" })),
    ],
    [
      "a Custom height in a Grid",
      () =>
        pageOf(
          desktop(GRID),
          "core/text",
          desktop({ alignSelf: "center", height: "40%" })
        ),
    ],
    [
      "a height in a Stack",
      () => pageOf(desktop(STACK), "core/text", desktop({ height: "120px" })),
    ],
  ];

  for (const [name, page] of cases) {
    it(`keeps ${name} in view through a search for it and through Only changed`, () => {
      mountPage(page());
      fireEvent.change(search(), { target: { value: "height" } });
      expect(heightShown()).toBe(true);
      fireEvent.change(search(), { target: { value: "" } });
      fireEvent.click(screen.getByRole("button", { name: "Only changed" }));
      expect(heightShown()).toBe(true);
    });
  }

  it("files Height's choices and field in Size, by the ids the panel's slot keeps", () => {
    const page = pageOf(desktop(ROW), "core/text");
    const entries = styleEntries(
      inspectStyle(page, "child")?.sections ?? [],
      inspectSelection(page, "child"),
      undefined,
      "row"
    );
    const sectionsOf = (id: string) =>
      entries.filter(entry => entry.id === id).map(entry => entry.section);
    // Each of the ids Size's Height slot keeps is filed in Size alone.
    for (const id of HEIGHT_SLOT_IDS) expect(sectionsOf(id)).toEqual(["size"]);
    expect(HEIGHT_SLOT_IDS).toContain(CHILD_SIZE_IDS.height);
  });
});

describe("where an axis's own field is drawn", () => {
  it("is one answer for Width and Height: alone without choices, none for Fill or Fit, else under the choices", () => {
    expect(axisFieldPlace("fixed", false)).toBe("alone");
    expect(axisFieldPlace(undefined, false)).toBe("alone");
    expect(axisFieldPlace("fill", true)).toBe("none");
    expect(axisFieldPlace("fit", true)).toBe("none");
    expect(axisFieldPlace("fixed", true)).toBe("under-choices");
    expect(axisFieldPlace("custom", true)).toBe("under-choices");
    expect(axisFieldPlace(undefined, true)).toBe("under-choices");
  });
});

describe("Height at a smaller device", () => {
  /** A Text 300px tall on Desktop in a Row. */
  const tallOnDesktop = () =>
    pageOf(desktop(ROW), "core/text", { base: { height: "300px" } });
  const reset = () =>
    within(section("size")).queryByRole("button", {
      name: /^Reset Height at Tablet/,
    });

  it("resets a Fill chosen there, which draws no field, back to the wider height", () => {
    mountPage(tallOnDesktop(), { breakpoint: "md" });
    choose("Fill");
    expect(heightFields()).toEqual([]);
    fireEvent.click(reset()!);
    expect(stored("md")).toEqual({});
    expect(chosen()).toBe("Fixed");
  });

  it("offers no reset of a choice where nothing beneath would show through", () => {
    mountPage(pageOf(desktop(ROW), "core/text"));
    choose("Fill");
    expect(
      within(section("size")).queryByRole("button", { name: /^Reset Height/ })
    ).toBeNull();
  });

  it("plans the reset from Height's own rows, leaving Width's and its spacing", () => {
    // Fill at Tablet over Desktop's 300px: its height undone there, and a
    // width and a margin of the block's own beside it.
    const tablet: LayoutValues = {
      alignSelf: "stretch",
      height: "auto",
      width: "50%",
      marginInlineStart: "auto",
    };
    const desktopValues: LayoutValues = { height: "300px", width: "80%" };
    const tiers: LayoutTiers = {
      order: ["base", "md"],
      own: device => (device === "md" ? tablet : desktopValues),
      inForce: device =>
        device === "md" ? { ...desktopValues, ...tablet } : desktopValues,
    };
    expect(planChildSizeReset(tiers, "md", "row", "height")).toEqual([
      { device: "md", property: "height", value: null },
      { device: "md", property: "alignSelf", value: null },
    ]);
  });
});

describe("a Row whose lines run down the screen", () => {
  /** A canvas drawing the Box and its Text with vertical lines. */
  function verticalCanvas(): HTMLElement {
    const canvasRoot = document.createElement("div");
    canvasRoot.innerHTML =
      '<div data-nx-node="box"><p data-nx-node="child"></p></div>';
    document.body.append(canvasRoot);
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, "getComputedStyle").mockImplementation(((
      element: Element,
      pseudo?: string | null
    ) => {
      if (canvasRoot.contains(element)) {
        return {
          writingMode: "vertical-rl",
          direction: "ltr",
          display:
            element.getAttribute("data-nx-node") === "box" ? "flex" : "block",
        } as unknown as CSSStyleDeclaration;
      }
      return real(element, pseudo);
    }) as typeof window.getComputedStyle);
    return canvasRoot;
  }

  it("keeps Grow, Shrink and Starting size in view under Inside its parent, whatever Height reads", () => {
    for (const choice of ["Fill", "Fit", "Fixed"]) {
      const canvasRoot = verticalCanvas();
      try {
        mountPage(pageOf(desktop(ROW), "core/text"), { canvasRoot });
        choose(choice);
        // The lines run down: Height is the Row's share, as Fill writes it.
        if (choice === "Fill") expect(stored().flexGrow).toBe(1);
        expect(rowsOf("inside-parent")).toEqual(
          expect.arrayContaining(["flexGrow", "flexShrink", "flexBasis"])
        );
      } finally {
        cleanup();
        canvasRoot.remove();
        vi.restoreAllMocks();
      }
    }
  });
});

describe("stored blocks, drawn the same", () => {
  /** The page's stylesheet, as the published page compiles it. */
  const css = (page: BlockDocument) =>
    compilePageCss(page, { breakpoints: BREAKPOINTS }).css;

  it("renders a Height chosen in Size as the same choice stored before", () => {
    for (const [choice, before] of [
      ["Fill", { alignSelf: "stretch" }],
      ["Fit", { alignSelf: "start" }],
      ["Fixed", { height: "200px" }],
    ] as const) {
      mountPage(pageOf(desktop(ROW), "core/text"));
      choose(choice);
      const after = editor().document;
      expect(css(after)).toBe(
        css(pageOf(desktop(ROW), "core/text", desktop(before)))
      );
      expect(css(after)).not.toBe(css(pageOf(desktop(ROW), "core/text")));
      cleanup();
    }
  });

  it("renders Full screen set from Min height as a stored Full screen Section", () => {
    const sectionPage = (styles?: Record<string, unknown>): BlockDocument =>
      ({
        formatVersion: DOCUMENT_FORMAT_VERSION,
        kind: "page",
        nodes: [
          {
            id: "child",
            type: "core/section",
            version: versionOf("core/section"),
            props: {},
            ...(styles === undefined
              ? {}
              : { styles: { base: { base: styles } } }),
            slots: { children: [] },
          } as BlockNode,
        ],
      }) as BlockDocument;
    mountPage(sectionPage());
    fireEvent.click(screen.getByRole("button", { name: "Full screen" }));
    const after = editor().document;
    expect(css(after)).toBe(css(sectionPage({ minHeight: "100svh" })));
    expect(css(after)).toContain("min-height: 100svh");
  });
});
