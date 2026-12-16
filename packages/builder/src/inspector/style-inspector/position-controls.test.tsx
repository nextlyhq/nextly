// @vitest-environment jsdom
/**
 * Position in the Style tab, with a real editor: the standard names and each
 * one's line, Overlap order, Absolute making an unpositioned parent the
 * block's frame in one undoable step, and "Pin to".
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  defaultSiteTokens,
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
import { POSITION_WORDS } from "../../glossary/words";
import type { SideOrientation } from "../../styles/side-orientation";
import { styleWriteOp } from "../../styles/style-values";
import { pageStyleTrace } from "../../styles/style-trace";
import { InspectorPanel } from "../inspector-panel";

import { offeredStyleProperties } from "./style-inspector";
import { StyleInspectorPanel } from "./style-inspector-panel";

/** Whether the Section's design is locked while the Text's is not. */
const locks = vi.hoisted(() => ({ section: false }));

/**
 * Whether the Text is read as offering Position without Spacing or Size, and
 * whether the Section is read as offering no Position.
 */
const supports = vi.hoisted(() => ({
  positionOnly: false,
  sectionNoPosition: false,
}));

vi.mock("./style-inspector", async importOriginal => {
  const real = await importOriginal<typeof import("./style-inspector")>();
  return {
    ...real,
    offeredStyleProperties: (type: string) => {
      const offered = real.offeredStyleProperties(type);
      if (supports.sectionNoPosition && type === "core/section") {
        return new Set(
          [...offered].filter(property => property !== "position")
        );
      }
      if (!supports.positionOnly) return offered;
      return new Set(
        [...offered].filter(
          property => !["margin", "width", "height"].includes(property)
        )
      );
    },
  };
});

vi.mock("../inspector", async importOriginal => {
  const real = await importOriginal<typeof import("../inspector")>();
  return {
    ...real,
    designIsWritable: (...args: Parameters<typeof real.designIsWritable>) =>
      locks.section && args[1] === "section"
        ? false
        : real.designIsWritable(...args),
  };
});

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
  locks.section = false;
  supports.positionOnly = false;
  supports.sectionNoPosition = false;
});

const BREAKPOINTS: BreakpointSet = {
  viewport: [
    { id: BASE_BREAKPOINT, label: "Desktop" },
    { id: "mobile", label: "Phone", maxWidth: 600 },
  ],
  container: [],
} as BreakpointSet;

function block(
  id: string,
  type: string,
  extra: Partial<BlockNode> = {}
): BlockNode {
  const definition = coreBlocks.find(each => each.name === type);
  if (definition === undefined) throw new Error(`${type} is not a core block`);
  return { id, type, version: definition.version, props: {}, ...extra };
}

/** A Section holding a Text, each styled as given. */
function pageOf(
  badgeStyles?: BlockNode["styles"],
  sectionStyles?: BlockNode["styles"]
): BlockDocument {
  return {
    formatVersion: DOCUMENT_FORMAT_VERSION,
    kind: "page",
    nodes: [
      block("section", "core/section", {
        ...(sectionStyles === undefined ? {} : { styles: sectionStyles }),
        slots: {
          children: [
            block("badge", "core/text", {
              props: { text: "New" },
              ...(badgeStyles === undefined ? {} : { styles: badgeStyles }),
            }),
          ],
        },
      }),
    ],
  } as BlockDocument;
}

let editorRef: EditorState | null = null;
const editor = (): EditorState => editorRef!;

/**
 * A real editor and its Style tab, at a device. With the block's axes, as the
 * canvas measures them, the Style tab alone; with none (`null`), the whole
 * inspector with no canvas, which cannot say which way the block runs.
 */
function Host({
  page,
  device,
  orientation,
}: {
  page: BlockDocument;
  device: string;
  orientation: SideOrientation | null;
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  if (orientation === null) {
    return (
      <InspectorPanel
        editor={state}
        breakpoints={BREAKPOINTS}
        breakpoint={device}
      />
    );
  }
  return (
    <StyleInspectorPanel
      editor={state}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={orientation}
      breakpoints={BREAKPOINTS}
      breakpoint={device}
    />
  );
}

/** One shared style, worn as `cls-1`, holding these values on every device. */
function siteWith(styles: Record<string, unknown>) {
  return {
    breakpoints: BREAKPOINTS,
    classes: [
      {
        id: "cls-1",
        slug: "card",
        orderIndex: 0,
        styles: { base: { [BASE_BREAKPOINT]: styles } },
      },
    ],
  } as never;
}

/**
 * The Style tab alone, with the cascade the canvas compiles from the live
 * document and the shared style, and the axes the canvas measured.
 */
function CascadeHost({
  page,
  site,
  orientation,
  device = BASE_BREAKPOINT,
}: {
  page: BlockDocument;
  site: never;
  orientation: SideOrientation;
  device?: string;
}): React.JSX.Element {
  const state = useEditorState({ initialDocument: page });
  editorRef = state;
  return (
    <StyleInspectorPanel
      editor={state}
      tokens={{ tokens: defaultSiteTokens() }}
      sideOrientation={orientation}
      breakpoints={BREAKPOINTS}
      breakpoint={device}
      cascade={pageStyleTrace(
        state.document,
        { breakpoints: BREAKPOINTS },
        site
      )}
    />
  );
}

const ACROSS: SideOrientation = {
  writingMode: "horizontal-tb",
  direction: "ltr",
};

/** The Text selected in {@link CascadeHost}, Position open. */
function mountWithCascade(
  page: BlockDocument,
  site: never,
  orientation: SideOrientation = ACROSS,
  device: string = BASE_BREAKPOINT
): void {
  render(
    <CascadeHost
      page={page}
      site={site}
      orientation={orientation}
      device={device}
    />
  );
  act(() => editor().select("badge"));
  const header = document.querySelector<HTMLElement>(
    '[data-section="position"] [data-slot="accordion-trigger"]'
  );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The Text selected, its Style tab open on Position, at a device. */
function mount(
  page: BlockDocument,
  device: string = BASE_BREAKPOINT,
  orientation: SideOrientation | null = ACROSS
): void {
  render(<Host page={page} device={device} orientation={orientation} />);
  act(() => editor().select("badge"));
  // The whole inspector opens on Content; the Style tab alone has no tabs.
  const tab = screen.queryByRole("tab", { name: "Style" });
  if (tab !== null) fireEvent.mouseDown(tab);
  const header =
    document.querySelector<HTMLElement>(
      '[role="tabpanel"]:not([hidden]) [data-section="position"] [data-slot="accordion-trigger"]'
    ) ??
    document.querySelector<HTMLElement>(
      '[data-section="position"] [data-slot="accordion-trigger"]'
    );
  if (header !== null && header.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(header);
  }
}

/** The Position group. */
function group(): HTMLElement {
  const found = document.querySelector<HTMLElement>(
    '[data-property="position"]'
  );
  if (found === null) throw new Error("no Position group");
  return found;
}

/** Choose a scheme from the Position group's Type list. */
function chooseScheme(name: string): void {
  fireEvent.click(within(group()).getByRole("combobox", { name: "Type" }));
  fireEvent.click(screen.getByRole("option", { name }));
}

/** A block's scheme on every device, as stored. */
function schemeOf(id: string): unknown {
  const styles = findNode(editor().document.nodes, id)?.styles as
    | { base?: { base?: { position?: { type?: unknown } } } }
    | undefined;
  return styles?.base?.base?.position?.type;
}

/** The Text's stored offsets on every device. */
function insetOf(): unknown {
  const styles = findNode(editor().document.nodes, "badge")?.styles as
    | { base?: { base?: { position?: { inset?: unknown } } } }
    | undefined;
  return styles?.base?.base?.position?.inset;
}

function hint(): string | null | undefined {
  return group().querySelector("[data-position-hint]")?.textContent;
}

describe("Position's choices", () => {
  it("read Default, Relative, Absolute, Fixed and Sticky", () => {
    mount(pageOf());
    fireEvent.click(within(group()).getByRole("combobox", { name: "Type" }));
    const names = screen.getAllByRole("option").map(each => each.textContent);
    for (const name of ["Default", "Relative", "Absolute", "Fixed", "Sticky"]) {
      expect(names).toContain(name);
    }
    expect(names).not.toContain("Normal flow");
    expect(names).not.toContain("Fixed to the window");
  });

  it("say in one line what the chosen one does", () => {
    mount(pageOf());
    // Nothing set draws as Default, so Default's line is shown.
    expect(hint()).toBe(POSITION_WORDS.defaultHint);
    for (const [name, line] of [
      ["Relative", POSITION_WORDS.relativeHint],
      ["Fixed", POSITION_WORDS.fixedHint],
      ["Sticky", POSITION_WORDS.stickyHint],
      ["Absolute", "Placed on top of its parent, out of the flow."],
    ] as const) {
      chooseScheme(name);
      expect(hint()).toBe(line);
    }
  });
});

describe("Overlap order", () => {
  it("names the z-index, with which way its numbers go", () => {
    // Positioned, so a z-index has an effect and is offered.
    mount(
      pageOf({
        base: { [BASE_BREAKPOINT]: { position: { type: "relative" } } },
      })
    );
    const section = screen.getByRole("button", { name: /^CSS properties/ });
    if (section.getAttribute("aria-expanded") === "false") {
      fireEvent.click(section);
    }
    fireEvent.click(screen.getByRole("button", { name: "+ Add CSS property" }));
    // Offered by its CSS name, with its plain name beside it.
    const option = screen.getByRole("option", { name: /^z-index / });
    expect(option.textContent).toContain("Overlap order");
    expect(option.textContent).not.toContain("Layer order");
    fireEvent.click(option);
    // Its row says which way its numbers go.
    expect(document.querySelector("[data-overlap-hint]")?.textContent).toBe(
      "Higher numbers sit in front."
    );
  });
});

describe("choosing Absolute", () => {
  it("makes an unpositioned parent the block's frame, and says so", () => {
    mount(pageOf());
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("relative");
    expect(group().querySelector("[data-position-frame]")?.textContent).toBe(
      "Its parent Section is now its frame. Undo puts it back."
    );
  });

  it("is one step: a single Undo puts both back", () => {
    mount(pageOf());
    chooseScheme("Absolute");
    // Both written, by one edit.
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("relative");
    act(() => editor().undo());
    expect(schemeOf("badge")).toBeUndefined();
    expect(schemeOf("section")).toBeUndefined();
    // And the note goes with it.
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });

  it("leaves a parent a shared style positions, as the cascade says", () => {
    // Nothing on the Section itself says it is positioned: the shared style
    // it wears does, and an own Relative would replace that Sticky.
    const page = pageOf();
    (page.nodes[0] as { classes?: string[] }).classes = ["cls-1"];
    mountWithCascade(page, siteWith({ position: { type: "sticky" } }));
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBeUndefined();
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });

  it("stops saying Undo puts it back once another edit is made", () => {
    mount(pageOf());
    chooseScheme("Absolute");
    expect(group().querySelector("[data-position-frame]")).not.toBeNull();
    // An edit made elsewhere, to the Section's look: one Undo would now
    // take that back, not the frame.
    const section = findNode(editor().document.nodes, "section")!;
    const write = styleWriteOp(
      "section",
      section.styles,
      {
        state: "base",
        breakpoint: BASE_BREAKPOINT,
        property: "opacity",
        path: [],
      },
      0.5
    );
    if (!write.ok || write.op === null) throw new Error("no write");
    const op = write.op;
    act(() => {
      editor().apply(op);
    });
    expect(schemeOf("badge")).toBe("absolute");
    expect(group().querySelector("[data-position-frame]")).toBeNull();
    // And a pin is another step too.
    act(() => editor().undo());
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });

  it("frames it on every device but the one its parent is Sticky on", () => {
    // The page's devices reach the frame write: Relative for every device,
    // and the phone's own Sticky left as it is.
    mount(
      pageOf(undefined, {
        base: { mobile: { position: { type: "sticky" } } },
      })
    );
    chooseScheme("Absolute");
    const styles = findNode(editor().document.nodes, "section")?.styles as
      | Record<string, Record<string, { position?: { type?: unknown } }>>
      | undefined;
    expect(styles?.base?.[BASE_BREAKPOINT]?.position?.type).toBe("relative");
    expect(styles?.base?.mobile?.position?.type).toBe("sticky");
  });

  it("leaves a parent that frames it by a transform, and says nothing", () => {
    mount(
      pageOf(undefined, {
        base: { [BASE_BREAKPOINT]: { transform: "rotate(2deg)" } },
      })
    );
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBeUndefined();
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });

  it("says when a parent offering no Position can't become the frame", () => {
    supports.sectionNoPosition = true;
    mount(pageOf());
    chooseScheme("Absolute");
    // The block's own edit goes ahead; nothing is written to the parent.
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBeUndefined();
    expect(
      group().querySelector('[data-position-frame="unoffered"]')?.textContent
    ).toBe(
      "Its parent Section doesn't offer Position, so it can't be its frame: the block is placed against a box further up."
    );
  });

  it("says when a locked parent can't become the frame", () => {
    locks.section = true;
    mount(pageOf());
    chooseScheme("Absolute");
    // The block's own edit goes ahead; the parent is left as it is.
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBeUndefined();
    expect(
      group().querySelector('[data-position-frame="locked"]')?.textContent
    ).toBe(
      "Its parent Section is locked, so it can't be its frame: the block is placed against a box further up."
    );
  });

  it("leaves a parent that is positioned already, and says nothing", () => {
    mount(
      pageOf(undefined, {
        base: { [BASE_BREAKPOINT]: { position: { type: "sticky" } } },
      })
    );
    chooseScheme("Absolute");
    expect(schemeOf("badge")).toBe("absolute");
    expect(schemeOf("section")).toBe("sticky");
    expect(group().querySelector("[data-position-frame]")).toBeNull();
  });
});

describe("Pin to", () => {
  const absolute = {
    base: { [BASE_BREAKPOINT]: { position: { type: "absolute" } } },
  };

  it("is offered only while the block is Absolute", () => {
    mount(pageOf());
    expect(
      within(group()).queryByRole("radiogroup", { name: "Pin to" })
    ).toBeNull();
    chooseScheme("Absolute");
    expect(
      within(group()).getByRole("radiogroup", { name: "Pin to" })
    ).toBeTruthy();
  });

  it("pins to the bottom right, writing the offsets, and reads it back", () => {
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Bottom right" }));
    expect(insetOf()).toEqual({
      blockStart: "auto",
      inlineEnd: "0",
      blockEnd: "0",
      inlineStart: "auto",
    });
    expect(
      within(pin)
        .getByRole("radio", { name: "Bottom right" })
        .getAttribute("aria-checked")
    ).toBe("true");
    expect(pin.parentElement?.textContent).toContain("Bottom right");
  });

  it("is one step, and keeps the four offsets below it", () => {
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    act(() => editor().undo());
    expect(insetOf()).toBeUndefined();
    // The offsets stay, drawn after the picker.
    const fields = [
      ...group().querySelectorAll<HTMLElement>(".nx-inspector__field"),
    ];
    expect(fields.length).toBeGreaterThanOrEqual(5);
    expect(
      pin.compareDocumentPosition(fields[fields.length - 1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("follows Absolute and offsets that a shared style applies", () => {
    // The block stores nothing: what the cascade applies is what is read.
    const page = pageOf();
    const badge = (page.nodes[0]!.slots!.children as BlockNode[])[0]!;
    (badge as { classes?: string[] }).classes = ["cls-1"];
    mountWithCascade(
      page,
      siteWith({
        position: {
          type: "absolute",
          inset: { blockEnd: "0", inlineEnd: "0" },
        },
      })
    );
    expect(hint()).toBe("Placed on top of its parent, out of the flow.");
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(
      within(pin)
        .getByRole("radio", { name: "Bottom right" })
        .getAttribute("aria-checked")
    ).toBe("true");
  });

  /** What Center leaves on a block with no size: offsets, margins, Fit. */
  const CENTERED = {
    position: {
      type: "absolute",
      inset: {
        blockStart: "0",
        blockEnd: "0",
        inlineStart: "0",
        inlineEnd: "0",
      },
    },
    margin: {
      blockStart: "auto",
      blockEnd: "auto",
      inlineStart: "auto",
      inlineEnd: "auto",
    },
    width: "fit-content",
    height: "fit-content",
  };

  /** The badge's own values at one device. */
  function ownAt(device: string): Record<string, unknown> | undefined {
    return findNode(editor().document.nodes, "badge")?.styles?.base?.[
      device
    ] as Record<string, unknown> | undefined;
  }

  it("centers with auto margins and Fit, never self-alignment", () => {
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Center" }));
    expect(ownAt(BASE_BREAKPOINT)).toMatchObject(CENTERED);
    expect(ownAt(BASE_BREAKPOINT)).not.toHaveProperty("alignSelf");
    expect(ownAt(BASE_BREAKPOINT)).not.toHaveProperty("justifySelf");
    expect(
      within(pin)
        .getByRole("radio", { name: "Center" })
        .getAttribute("aria-checked")
    ).toBe("true");
  });

  it("leaves Size's Width reading Fit content once centered", () => {
    // An absolutely placed block is out of its parent's flow, so its width is
    // Size's own row rather than Inside its parent's Width: the Fit a
    // centered pin gives a block with no width reads there as Fit content.
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Center" }));
    const header = document.querySelector<HTMLElement>(
      '[data-section="size"] [data-slot="accordion-trigger"]'
    );
    if (header !== null && header.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(header);
    }
    const width = document.querySelector<HTMLElement>(
      '[data-section="size"] [data-property="width"]'
    );
    expect(width?.textContent).toContain("Fit content");
  });

  it("keeps a width the block has of its own", () => {
    mount(
      pageOf({
        base: {
          [BASE_BREAKPOINT]: { position: { type: "absolute" }, width: "120px" },
        },
      })
    );
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Top center" }));
    expect(ownAt(BASE_BREAKPOINT)?.width).toBe("120px");
    expect(ownAt(BASE_BREAKPOINT)?.margin).toEqual({
      inlineStart: "auto",
      inlineEnd: "auto",
    });
  });

  it("pins to an edge over a centering a shared style applies", () => {
    const page = pageOf();
    const badge = (page.nodes[0]!.slots!.children as BlockNode[])[0]!;
    (badge as { classes?: string[] }).classes = ["cls-1"];
    mountWithCascade(page, siteWith(CENTERED));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(
      within(pin)
        .getByRole("radio", { name: "Center" })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(within(pin).getByRole("radio", { name: "Bottom right" }));
    // The edge's own offsets only: the style's auto margins and Fit stay in
    // force, and an `auto` offset on each axis makes those margins 0.
    expect(ownAt(BASE_BREAKPOINT)).toEqual({
      position: {
        inset: {
          blockStart: "auto",
          blockEnd: "0",
          inlineStart: "auto",
          inlineEnd: "0",
        },
      },
    });
    expect(
      within(group())
        .getByRole("radio", { name: "Bottom right" })
        .getAttribute("aria-checked")
    ).toBe("true");
  });

  it("pins to an edge on a phone over a centering set for every device", () => {
    mount(pageOf({ base: { [BASE_BREAKPOINT]: CENTERED } }), "mobile");
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    // The wider device's Center is what is in force here, until pinned.
    expect(
      within(pin)
        .getByRole("radio", { name: "Center" })
        .getAttribute("aria-checked")
    ).toBe("true");
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    expect(ownAt("mobile")).toEqual({
      position: {
        inset: {
          blockStart: "0",
          blockEnd: "auto",
          inlineStart: "0",
          inlineEnd: "auto",
        },
      },
    });
    // Every device keeps its Center.
    expect(ownAt(BASE_BREAKPOINT)).toEqual(CENTERED);
    expect(
      within(group())
        .getByRole("radio", { name: "Top left" })
        .getAttribute("aria-checked")
    ).toBe("true");
  });

  it("is unavailable where the block's lines run down the page", () => {
    mountWithCascade(pageOf(absolute), siteWith({}), {
      writingMode: "vertical-rl",
      direction: "ltr",
    });
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(pin.getAttribute("aria-disabled")).toBe("true");
    for (const point of within(pin).getAllByRole("radio")) {
      expect(point.getAttribute("aria-disabled")).toBe("true");
    }
    expect(group().querySelector("[data-pin-note]")?.textContent).toBe(
      POSITION_WORDS.pinUnavailable
    );
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    expect(insetOf()).toBeUndefined();
  });

  it("waits for the canvas to say which way the block runs", () => {
    // No canvas, so no measured axes: a right-to-left block's top left is its
    // inline end, so nothing is pinned on a guess.
    mount(pageOf(absolute), BASE_BREAKPOINT, null);
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(pin.getAttribute("aria-disabled")).toBe("true");
    expect(group().querySelector("[data-pin-note]")?.textContent).toBe(
      POSITION_WORDS.pinWaitsForCanvas
    );
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    expect(insetOf()).toBeUndefined();
  });

  it("offers the middle points only where the block offers spacing and size", () => {
    // The real reading: a Text offers both.
    for (const property of ["position", "margin", "width", "height"]) {
      expect(offeredStyleProperties("core/text").has(property)).toBe(true);
    }
    // A block offering Position alone: the corners and edges stay, the
    // points that write margins and a size are off, and the panel says why.
    supports.positionOnly = true;
    mount(pageOf(absolute));
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    const off = within(pin)
      .getAllByRole("radio")
      .filter(radio => radio.getAttribute("aria-disabled") === "true")
      .map(radio => radio.getAttribute("aria-label"));
    expect(off).toEqual([
      "Top center",
      "Middle left",
      "Center",
      "Middle right",
      "Bottom center",
    ]);
    expect(group().querySelector("[data-pin-note]")?.textContent).toBe(
      POSITION_WORDS.middleNeedsSpacing
    );
    fireEvent.click(within(pin).getByRole("radio", { name: "Center" }));
    expect(insetOf()).toBeUndefined();
    fireEvent.click(within(pin).getByRole("radio", { name: "Bottom right" }));
    expect(insetOf()).toEqual({
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "auto",
      inlineEnd: "0",
    });
  });

  it("is off for a block that no longer offers Position", () => {
    // A Spacer keeps a stored scheme only to clear it: Pin to would author
    // more of a capability the block has withdrawn.
    const page = pageOf();
    const children = page.nodes[0]!.slots!.children as BlockNode[];
    children[0] = block("badge", "core/spacer", {
      styles: {
        base: { [BASE_BREAKPOINT]: { position: { type: "absolute" } } },
      },
    });
    mount(page);
    expect(group().querySelector("[data-not-offered]")).not.toBeNull();
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(pin.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    expect(insetOf()).toBeUndefined();
  });

  it("reads a scheme as the browser does, whatever its case or escapes", () => {
    for (const type of ["ABSOLUTE", " absolute ", "\\61 bsolute"]) {
      mount(pageOf({ base: { [BASE_BREAKPOINT]: { position: { type } } } }));
      expect(hint()).toBe("Placed on top of its parent, out of the flow.");
      expect(
        within(group()).queryByRole("radiogroup", { name: "Pin to" })
      ).not.toBeNull();
      cleanup();
    }
  });

  it("reads Custom for offsets set another way", () => {
    mount(
      pageOf({
        base: {
          [BASE_BREAKPOINT]: {
            position: {
              type: "absolute",
              inset: { blockEnd: "12px", inlineEnd: "0" },
            },
          },
        },
      })
    );
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    expect(pin.parentElement?.textContent).toContain("Custom");
    expect(
      within(pin)
        .getAllByRole("radio")
        .some(each => each.getAttribute("aria-checked") === "true")
    ).toBe(false);
  });
});

describe("Absolute in a block style", () => {
  /** The Text's own block style, edited on its own, with no parent. */
  function mountLook(styles: Record<string, unknown>) {
    const look = {
      id: "look:core/text:badge",
      slug: "text-badge",
      label: "Badge",
      orderIndex: 0,
      blockType: "core/text",
      styles: { base: { [BASE_BREAKPOINT]: styles } },
    };
    const page = pageOf();
    const writeStyles = vi.fn(async () => undefined as string | undefined);
    const applyAll = vi.fn(() => page);
    const stand = {
      document: page,
      selectedId: null,
      selection: { ids: [], primary: null },
      applyAll,
      apply: applyAll,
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
      <InspectorPanel
        editor={stand}
        breakpoints={BREAKPOINTS}
        breakpoint={BASE_BREAKPOINT}
        classLibrary={[look] as never}
        sharedStyles={{ mayChange: true, writeStyles: writeStyles as never }}
        lookEditing={{
          look: { id: look.id, blockType: "core/text" },
          onExit: vi.fn(),
        }}
      />
    );
    const header = document.querySelector<HTMLElement>(
      '[data-section="position"] [data-slot="accordion-trigger"]'
    );
    if (header !== null && header.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(header);
    }
    return { writeStyles, applyAll };
  }

  it("says a parent becomes the frame only if it is positioned", () => {
    mountLook({ position: { type: "absolute" } });
    expect(
      group().querySelector('[data-position-frame="shared"]')?.textContent
    ).toBe("The block's parent becomes its frame only if it is positioned.");
  });

  it("says its points follow each block's text direction", () => {
    mountLook({ position: { type: "absolute" } });
    expect(group().querySelector("[data-pin-note]")?.textContent).toBe(
      POSITION_WORDS.sharedPinFollowsText
    );
  });

  it("says when the style refuses a pin", async () => {
    const { writeStyles } = mountLook({ position: { type: "absolute" } });
    writeStyles.mockImplementation(
      async () => "The style could not be saved." as string | undefined
    );
    const pin = within(group()).getByRole("radiogroup", { name: "Pin to" });
    fireEvent.click(within(pin).getByRole("radio", { name: "Top left" }));
    await act(async () => {});
    expect(writeStyles).toHaveBeenCalledTimes(1);
    expect(within(group()).getByRole("alert").textContent).toBe(
      "The style could not be saved."
    );
  });

  /** The offsets the style's Position draws, by their labels. */
  function styleOffsets(): string[] {
    return [
      ...group().querySelectorAll<HTMLElement>(
        ".nx-inspector__field[data-control='length'] .nx-style-inspector__field-label-text"
      ),
    ].map(label => label.textContent ?? "");
  }

  it("draws no offsets while the style sets no position", () => {
    mountLook({});
    expect(styleOffsets()).toEqual([]);
  });

  it("draws the four offsets once the style positions its blocks", () => {
    mountLook({ position: { type: "relative" } });
    expect(styleOffsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("changes no parent when Absolute is chosen there", () => {
    const { writeStyles, applyAll } = mountLook({});
    chooseScheme("Absolute");
    // The style is written; no block on any page is.
    expect(writeStyles).toHaveBeenCalledTimes(1);
    expect(applyAll).not.toHaveBeenCalled();
    expect(group().querySelector('[data-position-frame=""]')).toBeNull();
  });
});

describe("the four offsets", () => {
  /** The offsets drawn, by their labels, in the order they read. */
  function offsets(): string[] {
    return [
      ...group().querySelectorAll<HTMLElement>(
        ".nx-inspector__field[data-control='length'] .nx-style-inspector__field-label-text"
      ),
    ].map(label => label.textContent ?? "");
  }

  /** The row holding them, where one is drawn. */
  function row(): HTMLElement | null {
    return group().querySelector<HTMLElement>(".nx-position__offsets");
  }

  /** One offset's field, by its label. */
  function offsetField(name: string): HTMLElement {
    const label = [
      ...group().querySelectorAll<HTMLElement>(
        ".nx-style-inspector__field-label-text"
      ),
    ].find(each => each.textContent === name);
    const field = label?.closest<HTMLElement>(".nx-inspector__field");
    if (field == null) throw new Error(`no ${name} offset`);
    return field;
  }

  /** One offset's number field, by its label. */
  function offsetInput(name: string): HTMLInputElement {
    const input = offsetField(name).querySelector("input");
    if (input === null) throw new Error(`no ${name} input`);
    return input;
  }

  /** The page wearing nothing, with the cascade the canvas compiles. */
  const NO_SITE = { breakpoints: BREAKPOINTS, classes: [] } as never;

  it("are not drawn while nothing positions the block", () => {
    mountWithCascade(pageOf(), NO_SITE);
    expect(hint()).toBe(POSITION_WORDS.defaultHint);
    expect(offsets()).toEqual([]);
    expect(row()).toBeNull();
  });

  it("are not drawn for Default either", () => {
    mountWithCascade(
      pageOf({ base: { [BASE_BREAKPOINT]: { position: { type: "static" } } } }),
      NO_SITE
    );
    expect(offsets()).toEqual([]);
  });

  it.each(["relative", "absolute", "fixed", "sticky"])(
    "read Top, Right, Bottom and Left, in one row, for %s",
    type => {
      mountWithCascade(
        pageOf({ base: { [BASE_BREAKPOINT]: { position: { type } } } }),
        NO_SITE
      );
      expect(offsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
      // One row holds all four, after what the scheme says.
      const held = [
        ...(row()?.querySelectorAll(".nx-style-inspector__field-label-text") ??
          []),
      ].map(label => label.textContent);
      expect(held).toEqual(["Top", "Right", "Bottom", "Left"]);
    }
  );

  it("read right to left as the block runs on a right-to-left page", () => {
    mountWithCascade(
      pageOf({
        base: { [BASE_BREAKPOINT]: { position: { type: "relative" } } },
      }),
      NO_SITE,
      { writingMode: "horizontal-tb", direction: "rtl" }
    );
    expect(offsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("appear once a scheme that needs them is chosen", () => {
    mountWithCascade(pageOf(), NO_SITE);
    chooseScheme("Absolute");
    expect(offsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("are drawn where a shared style positions the block", () => {
    const page = pageOf();
    const badge = (page.nodes[0]!.slots!.children as BlockNode[])[0]!;
    (badge as { classes?: string[] }).classes = ["cls-1"];
    mountWithCascade(page, siteWith({ position: { type: "relative" } }));
    expect(offsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("are drawn on a phone where the block is positioned on every device", () => {
    mountWithCascade(
      pageOf({
        base: { [BASE_BREAKPOINT]: { position: { type: "absolute" } } },
      }),
      NO_SITE,
      ACROSS,
      "mobile"
    );
    expect(offsets()).toEqual(["Top", "Right", "Bottom", "Left"]);
  });

  it("keep one holding a value while nothing positions the block, to clear it", () => {
    mountWithCascade(
      pageOf({
        base: {
          [BASE_BREAKPOINT]: {
            position: { inset: { blockStart: "0", inlineStart: "auto" } },
          },
        },
      }),
      NO_SITE
    );
    expect(offsets()).toEqual(["Top", "Left"]);
    // Each can be reset where it is.
    for (const name of ["Top", "Left"]) {
      expect(
        offsetField(name).querySelector('[data-action="reset"]')
      ).not.toBeNull();
    }
  });

  it("read nothing set, auto and 0 apart", () => {
    mountWithCascade(
      pageOf({
        base: {
          [BASE_BREAKPOINT]: {
            position: {
              type: "absolute",
              inset: { blockStart: "0", inlineStart: "auto" },
            },
          },
        },
      }),
      NO_SITE
    );
    // 0 is the number, with its unit.
    expect(offsetInput("Top").value).toBe("0");
    // auto is said as the word, in place of a unit.
    expect(
      within(group()).getByRole("combobox", { name: "Unit for Position left" })
        .textContent
    ).toBe("Auto");
    // Nothing set says neither: no "Auto" hint, which read as the keyword.
    for (const name of ["Right", "Bottom"]) {
      const input = offsetInput(name);
      expect(input.value).toBe("");
      expect(input.placeholder).not.toMatch(/auto/i);
      expect(
        within(group()).getByRole("combobox", {
          name: `Unit for Position ${name.toLowerCase()}`,
        }).textContent
      ).not.toBe("Auto");
    }
  });
});
