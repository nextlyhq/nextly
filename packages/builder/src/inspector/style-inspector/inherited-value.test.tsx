// @vitest-environment jsdom

/**
 * What a state shows in a field left empty: the value it inherits, grayed,
 * with a short tag saying where it comes from, on a placed Button and in the
 * Button's style editor (Design › Styles › Button › Primary), for Normal,
 * Hover and Disabled. A colour is named by its variable, its swatch painted,
 * and its code name shows only while "Show CSS names" is on.
 *
 * The cascades are the compiler's own (`pageStyleTrace`), from the core
 * blocks and a fresh site's colours, so what a field claims is what the page
 * draws.
 *
 * @module inherited-value.test
 */
import {
  BASE_BREAKPOINT,
  blockLooks,
  blockOwnLooks,
  clearBlocks,
  defaultSiteTokens,
  registerBlocks,
  type BlockDocument,
  type BlockNode,
  type NamedClass,
  type NodeStyles,
  type StyleState,
} from "@nextlyhq/blocks-engine";
import {
  createBlockResolver,
  pageStyleTrace,
  type PageStyleCascade,
} from "@nextlyhq/blocks-react";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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

import { BLANK_PAGE_ATTRIBUTE } from "../../canvas/canvas-frame-sheet";
import type { EditorState } from "../../store/editor-state";
import { CssNamesContext } from "../css-names-context";
import { SHARED_LOOK_TYPE } from "../../panels/design/block-look-rows";
import { InspectorPanel } from "../inspector-panel";
import type { StyleStateBinding } from "../inspector-panel-types";

import { StyleInspectorPanel } from "./style-inspector-panel";
import type { SharedStylesHost } from "./style-target";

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
const BREAKPOINTS = {
  viewport: [{ id: BASE_BREAKPOINT, label: "Desktop" }],
  container: [],
};
const TOKENS = { tokens: defaultSiteTokens() };

/** The site's looks for the core blocks, the Button's own Primary among them. */
function looks(primaryStyles?: NodeStyles): NamedClass[] {
  const own = blockOwnLooks(coreBlocks as never).map(look =>
    look.blockType === "core/button" && primaryStyles !== undefined
      ? { ...look, styles: primaryStyles }
      : look
  );
  return [...own, ...blockLooks(coreBlocks as never)];
}

/** The compiler's cascade for a document, under the site's looks. */
function traceOf(
  document: BlockDocument,
  library: readonly NamedClass[],
  blocks: readonly unknown[] = coreBlocks
): PageStyleCascade | undefined {
  return pageStyleTrace({
    document,
    styleContext: { breakpoints: BREAKPOINTS, namedClasses: [...library] },
    site: undefined,
    blocks: createBlockResolver(blocks as never),
  });
}

function pageOf(node: Partial<BlockNode>): BlockDocument {
  return {
    formatVersion: 1,
    kind: "page",
    nodes: [
      {
        id: "b",
        type: "core/button",
        version: 1,
        props: { label: "Go" },
        ...node,
      },
    ],
  } as unknown as BlockDocument;
}

function editorOf(
  document: BlockDocument,
  selectedId: string | null
): EditorState {
  return {
    document,
    selectedId,
    selection: {
      ids: selectedId === null ? [] : [selectedId],
      primary: selectedId,
    },
    applyAll: vi.fn(() => document),
    select: vi.fn(),
    apply: vi.fn(() => document),
    undo: vi.fn(),
    redo: vi.fn(),
    canUndo: false,
    canRedo: false,
    undoDepth: 0,
    lockRefusalFor: () => undefined,
    composed: () => undefined,
  } as unknown as EditorState;
}

/** Every style group open, so each field is drawn. */
function openEveryGroup(): void {
  for (const button of screen.getAllByRole("button")) {
    if (button.getAttribute("aria-expanded") === "false") {
      fireEvent.click(button);
    }
  }
}

/** The nth field drawn under a label, by the label's own words. */
function fieldElement(label: string, nth: number): HTMLElement {
  // "background › Color": a group's own row, named by the group already.
  const [section, own] = label.includes(" › ")
    ? (label.split(" › ") as [string, string])
    : [undefined, label];
  const within = section === undefined ? "" : `[data-section="${section}"] `;
  const fields = [
    ...document.querySelectorAll<HTMLElement>(`${within}.nx-inspector__field`),
  ].filter(
    element =>
      element.querySelector("label")?.firstChild?.textContent?.trim() === own
  );
  const shown = fields[nth];
  if (shown === undefined) throw new Error(`no field ${label} #${nth}`);
  return shown;
}

/** An attribute's value, or `null` where the element or the value is absent. */
function attribute(element: Element | null, name: string): string | null {
  return element === null ? null : element.getAttribute(name);
}

/**
 * What one side's spacing row shows ("Padding top"), read as a field is: the
 * value in force as its placeholder and, while the side holds no value of its
 * own, the tier it comes from as its tag. The property's sides are first
 * shown on their own rows.
 */
function spacingRow(label: string) {
  const property = (label.split(" ")[0] ?? "").toLowerCase();
  const rows = document.querySelector<HTMLElement>(
    `[data-spacing-rows="${property}"]`
  );
  if (rows === null) throw new Error(`no ${property} rows`);
  const split = [...rows.querySelectorAll("button")].find(
    button => button.textContent === "Set each side"
  );
  if (split !== undefined) fireEvent.click(split);
  const picker = rows.querySelector<HTMLElement>(
    `[role="combobox"][aria-label="${label}"]`
  );
  if (picker === null) throw new Error(`no row ${label}`);
  const text =
    picker.querySelector(".nx-spacing-row__value")?.textContent ?? "";
  const inherited = picker.hasAttribute("data-inherited");
  const cut = text.lastIndexOf(" · ");
  return {
    tag: inherited && cut >= 0 ? text.slice(cut + 3) : null,
    placeholder: inherited && cut >= 0 ? text.slice(0, cut) : text,
    painted: null,
  };
}

/** What one field shows, by its label: the nth field of that name. */
function field(label: string, nth = 0) {
  if (/^(Padding|Margin) (top|right|bottom|left)$/.test(label)) {
    return {
      whole: null,
      value: null,
      swatchInherited: false,
      cssNames: null,
      ...spacingRow(label),
    };
  }
  const shown = fieldElement(label, nth);
  const box = shown.querySelector("input");
  const swatch = shown.querySelector<HTMLElement>(
    ".nx-style-inspector__swatch"
  );
  const tag = shown.querySelector("[data-source-tag]");
  const names = shown.querySelector(".nx-css-names");
  return {
    tag: tag === null ? null : tag.textContent,
    whole: attribute(tag, "aria-label"),
    placeholder: attribute(box, "placeholder"),
    value: box === null ? null : box.value,
    painted:
      swatch === null ? null : swatch.style.getPropertyValue("--nx-swatch"),
    swatchInherited: attribute(swatch, "data-inherited") !== null,
    cssNames: names === null ? null : names.textContent,
  };
}

/** The Style tab of a placed Button, in a state. */
function placedButton(
  state: StyleState,
  node: Partial<BlockNode> = {},
  options: { cssNames?: boolean } = {}
): void {
  const library = looks();
  const page = pageOf(node);
  const worn = library.filter(cls => (node.classes ?? []).includes(cls.id));
  const panel = (
    <StyleInspectorPanel
      editor={editorOf(page, "b")}
      tokens={TOKENS}
      state={state}
      breakpoints={BREAKPOINTS}
      cascade={traceOf(page, library)}
      sideOrientation={LTR}
      classLibrary={library}
      target={{
        kind: "block",
        worn: worn.map(cls => ({
          id: cls.id,
          slug: cls.slug,
          name: cls.label ?? cls.slug,
          className: `.${cls.slug}`,
          styles: cls.styles,
          orderIndex: cls.orderIndex,
          locked: false,
          inCode: false,
        })) as never,
      }}
    />
  );
  render(
    options.cssNames === true ? (
      <CssNamesContext.Provider value={{ shown: true, set: () => {} }}>
        {panel}
      </CssNamesContext.Provider>
    ) : (
      panel
    )
  );
  openEveryGroup();
}

describe("a placed Button's empty fields in a state", () => {
  for (const state of ["hover", "disabled"] as const) {
    it(`shows the block's default colour in ${state}, named by its variable and tagged Block defaults`, () => {
      placedButton(state);
      const background = field("background › Color");
      expect(background.value).toBe("");
      // The variable's name, grayed, never the code that reads it.
      expect(background.placeholder).toBe("Primary");
      expect(background.painted).toBe("#2563eb");
      expect(background.swatchInherited).toBe(true);
      // The tier alone: the field names the variable already.
      expect(background.tag).toBe("Block defaults");
      expect(background.whole).toBe(
        "Comes from this block's defaults in its base state, as the Primary variable"
      );
      const text = field("Color");
      expect(text.placeholder).toBe("Background");
      expect(text.tag).toBe("Block defaults");
    });

    it(`says Normal in ${state} for a value the block sets in Normal`, () => {
      placedButton(state, {
        styles: {
          base: { [BASE_BREAKPOINT]: { backgroundColor: "#ff0000" } },
        },
      });
      const background = field("background › Color");
      expect(background.placeholder).toBe("#ff0000");
      expect(background.painted).toBe("#ff0000");
      expect(background.tag).toBe("Normal");
    });

    it(`names the block style the value comes from in ${state}`, () => {
      placedButton(state, { classes: ["look:core/button:secondary"] });
      const background = field("background › Color");
      expect(background.placeholder).toBe("Surface");
      expect(background.tag).toBe("Secondary style");
      expect(background.whole).toBe(
        "Comes from Secondary block style in its base state, as the Surface variable"
      );
    });
  }

  it("keeps a value set in the state itself, with no tag", () => {
    placedButton("hover", {
      styles: {
        hover: { [BASE_BREAKPOINT]: { backgroundColor: "#00ff00" } },
      },
    });
    const background = field("background › Color");
    expect(background.value).toBe("#00ff00");
    expect(background.tag).toBeNull();
  });
});

describe("an inherited colour's code name", () => {
  it("shows only while Show CSS names is on", () => {
    placedButton("hover");
    expect(field("background › Color").cssNames).toBeNull();
    cleanup();
    placedButton("hover", {}, { cssNames: true });
    expect(field("background › Color").cssNames).toBe(
      "background-color, --site-color-primary"
    );
  });
});

/** The look editor as the host draws it: no block selected. */
const STAYS_NORMAL: StyleStateBinding = { state: "base", onChange: () => {} };

/**
 * Design › Styles › Button › a look, with the canvas's render inputs the
 * host lends a style editor: the site's classes and the registered blocks.
 */
function styleEditor(
  lookId: string,
  library: NamedClass[],
  blocks: readonly unknown[] = coreBlocks,
  blockType = "core/button"
): void {
  const page = pageOf({ id: "page-block", type: "core/text" });
  const host: SharedStylesHost = {
    mayChange: true,
    writeStyles: vi.fn(async () => undefined),
  };
  render(
    <InspectorPanel
      editor={editorOf(page, null)}
      classLibrary={library}
      tokens={TOKENS}
      breakpoints={BREAKPOINTS}
      cascade={traceOf(page, library)}
      sharedStyles={host}
      lookEditing={{
        look: { id: lookId, blockType },
        onExit: () => {},
      }}
      sampleRender={{
        siteStyles: false,
        render: {
          styleContext: { breakpoints: BREAKPOINTS, namedClasses: library },
          blocks: createBlockResolver(blocks as never),
        },
      }}
      styleState={STAYS_NORMAL}
    />
  );
  openEveryGroup();
}

/** Choose a state from the style editor's State switch. */
async function chooseState(name: string): Promise<void> {
  fireEvent.pointerDown(screen.getByRole("button", { name: /^State: / }), {
    button: 0,
    pointerType: "mouse",
  });
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: new RegExp(`^${name}`) })
  );
  openEveryGroup();
}

const PRIMARY = "look:core/button:primary";

describe("the Button's style editor (Design › Styles › Button › Primary)", () => {
  it("shows the block's defaults in Normal, grayed and tagged", () => {
    styleEditor(PRIMARY, looks());
    const background = field("background › Color");
    expect(background.value).toBe("");
    expect(background.placeholder).toBe("Primary");
    expect(background.painted).toBe("#2563eb");
    expect(background.tag).toBe("Block defaults");
    expect(field("Color").placeholder).toBe("Background");
    expect(field("Color").tag).toBe("Block defaults");
  });

  for (const state of ["Hover", "Disabled"]) {
    it(`shows in ${state} what the style sets in Normal, and the block's defaults under it`, async () => {
      styleEditor(
        PRIMARY,
        looks({ base: { [BASE_BREAKPOINT]: { backgroundColor: "#123456" } } })
      );
      // Set here, in Normal: no tag.
      expect(field("background › Color").value).toBe("#123456");
      expect(field("background › Color").tag).toBeNull();
      await chooseState(state);
      const background = field("background › Color");
      expect(background.value).toBe("");
      expect(background.placeholder).toBe("#123456");
      expect(background.tag).toBe("Normal");
      expect(background.whole).toBe("Comes from this style in its base state");
      const text = field("Color");
      expect(text.placeholder).toBe("Background");
      expect(text.tag).toBe("Block defaults");
    });
  }

  it("shows a worn style's Normal in its Hover", async () => {
    styleEditor("look:core/button:secondary", looks());
    await chooseState("Hover");
    const background = field("background › Color");
    expect(background.placeholder).toBe("Surface");
    expect(background.tag).toBe("Normal");
  });

  it("never shows the type's starred style under the style edited, which a block wearing it never gets", async () => {
    // Outline starred: a Button wearing no style wears it. Primary, the
    // Button's own style, sits under it, and a block wearing Secondary
    // never gets it.
    const library = looks().map(look =>
      look.id === "look:core/button:outline"
        ? { ...look, starred: true as const }
        : look
    );
    styleEditor(PRIMARY, library);
    expect(field("background › Color").tag).toBe("Block defaults");
    expect(field("background › Color").placeholder).toBe("Primary");
    await chooseState("Hover");
    expect(field("Color").tag).toBe("Block defaults");
    expect(field("Color").placeholder).toBe("Background");
  });

  it("shows the Button's own style under a worn one as Block defaults, as a block wearing it reads it", async () => {
    const library = looks({
      base: { [BASE_BREAKPOINT]: { borderRadius: "20px" } },
    });
    styleEditor("look:core/button:secondary", library);
    await chooseState("Hover");
    const radius = field("Border radius");
    expect(radius.placeholder).toBe("20");
    expect(radius.tag).toBe("Block defaults");
  });

  it("keeps a block's own style in its defaults' tier, where the defaults' Hover wins over its Normal", async () => {
    // A block whose defaults set a Hover background, its own style a Normal
    // one: both are the type's defaults, laid one over the other, so the
    // block draws the defaults' Hover background while hovered.
    const push = {
      name: "acme/push",
      version: 1,
      description: "A button.",
      example: { props: {} },
      editor: {
        label: "Push",
        variations: [{ name: "plain", label: "Plain", isDefault: true }],
      },
      props: {},
      supports: { color: true, background: true },
      baseStyles: {
        hover: { [BASE_BREAKPOINT]: { backgroundColor: "#0000ff" } },
      },
      render: () => null,
    };
    registerBlocks([push] as never, { source: "test" });
    const library = blockOwnLooks([push] as never).map(look => ({
      ...look,
      styles: { base: { [BASE_BREAKPOINT]: { backgroundColor: "#ff0000" } } },
    }));
    const blocks = [...coreBlocks, push];
    styleEditor("look:acme/push:plain", library, blocks, "acme/push");
    expect(field("background › Color").value).toBe("#ff0000");
    expect(field("background › Color").tag).toBeNull();
    await chooseState("Hover");
    const background = field("background › Color");
    expect(background.placeholder).toBe("#0000ff");
    expect(background.tag).toBe("Block defaults");
    // And the page agrees: a block of the type, hovered, draws blue.
    const page = pageOf({ id: "p", type: "acme/push", props: {} });
    const placed = traceOf(page, library, blocks);
    const hover = placed?.entries.filter(
      entry => entry.property === "background-color" && entry.state === "hover"
    );
    expect(hover?.map(entry => entry.value)).toEqual(["#0000ff"]);
  });

  it("reads as the own style's only the sides it sets of a property with several", async () => {
    // Primary sets only the top padding: the other three sides are still
    // the type's defaults, laid under it.
    styleEditor(
      PRIMARY,
      looks({
        base: { [BASE_BREAKPOINT]: { padding: { blockStart: "20px" } } },
      })
    );
    expect(field("Padding top").tag).toBeNull();
    expect(field("Padding right").tag).toMatch(/Block defaults$/);
    await chooseState("Hover");
    expect(field("Padding top").tag).toBe("Normal");
    expect(field("Padding right").tag).toMatch(/Block defaults$/);
  });

  it("draws no inherited value while the host lends no render inputs", () => {
    const page = pageOf({ id: "page-block", type: "core/text" });
    render(
      <InspectorPanel
        editor={editorOf(page, null)}
        classLibrary={looks()}
        tokens={TOKENS}
        breakpoints={BREAKPOINTS}
        sharedStyles={{ mayChange: true, writeStyles: vi.fn() }}
        lookEditing={{
          look: { id: PRIMARY, blockType: "core/button" },
          onExit: () => {},
        }}
        styleState={STAYS_NORMAL}
      />
    );
    openEveryGroup();
    expect(field("background › Color").tag).toBeNull();
    expect(field("background › Color").placeholder).toBe("Name or hex");
  });
});

describe("what the style editor claims agrees with a block wearing the style on the page", () => {
  /*
   * The same style read two ways: in its editor, through the stand-in, and on
   * a placed block wearing it, through the page's own cascade. A field empty
   * in the editor must show what a block wearing the style draws, from the
   * same tier: the style's own values said as "Normal" in the editor and as
   * the style by name on the block, the block's defaults as Block defaults in
   * both.
   */
  const SECONDARY = "look:core/button:secondary";
  const FIELDS = [
    "background › Color",
    "Color",
    "Padding top",
    "Font size",
    "Border radius",
  ] as const;

  for (const state of ["Hover", "Disabled"] as const) {
    it(`agrees in ${state}`, async () => {
      styleEditor(SECONDARY, looks());
      await chooseState(state);
      const inEditor = FIELDS.map(name => field(name));
      cleanup();
      placedButton(state === "Hover" ? "hover" : "disabled", {
        classes: [SECONDARY],
      });
      const onBlock = FIELDS.map(name => field(name));
      FIELDS.forEach((name, index) => {
        const shown = inEditor[index];
        const placed = onBlock[index];
        expect({ name, shown: shown?.placeholder }).toEqual({
          name,
          shown: placed?.placeholder,
        });
        expect({ name, painted: shown?.painted }).toEqual({
          name,
          painted: placed?.painted,
        });
        // The style itself is "Normal" in its own editor.
        const tier = placed?.tag?.replace("Secondary style", "Normal") ?? null;
        expect({ name, tag: shown?.tag }).toEqual({ name, tag: tier });
      });
    });
  }
});

describe("a field no tier sets", () => {
  it("draws no tag", () => {
    placedButton("hover");
    expect(field("Box shadow").tag).toBeNull();
  });
});

describe("a shared style in its editor", () => {
  /** Card, a shared style, worn on the page by the given block. */
  const card: NamedClass = {
    id: "card",
    slug: "card",
    label: "Card",
    orderIndex: 20,
    styles: {},
  };

  function sharedEditor(
    wearer: Partial<BlockNode>,
    library: NamedClass[],
    siteText?: Record<string, unknown>
  ): void {
    const page = pageOf({ id: "w", classes: [card.id], ...wearer });
    const styleContext = {
      breakpoints: BREAKPOINTS,
      namedClasses: library,
      ...(siteText === undefined ? {} : { siteText }),
    };
    render(
      <InspectorPanel
        editor={editorOf(page, null)}
        classLibrary={library}
        tokens={TOKENS}
        breakpoints={BREAKPOINTS}
        sharedStyles={{ mayChange: true, writeStyles: vi.fn() }}
        lookEditing={{
          look: { id: card.id, blockType: SHARED_LOOK_TYPE },
          onExit: () => {},
        }}
        sampleRender={{
          siteStyles: false,
          render: {
            styleContext: styleContext as never,
            blocks: createBlockResolver(coreBlocks as never),
          },
        }}
        styleState={STAYS_NORMAL}
      />
    );
    openEveryGroup();
  }

  it("reaches a heading's Site text row, as the sample draws the heading", async () => {
    // Card on a Heading 2: the sample draws an h2, which Site text's
    // Heading 2 row sizes, so Card's empty Font size shows that size.
    sharedEditor(
      { type: "core/heading", props: { text: "A heading", level: "h2" } },
      [...looks(), card],
      { h2: { fontSize: "30px" } }
    );
    const frame = document.querySelector<HTMLIFrameElement>(
      "iframe.nx-style-sample__frame"
    );
    const doc = frame?.contentDocument;
    if (frame === null || doc === null || doc === undefined) {
      throw new Error("no sample frame");
    }
    act(() => {
      doc.documentElement.setAttribute(BLANK_PAGE_ATTRIBUTE, "");
      frame.dispatchEvent(new Event("load"));
    });
    openEveryGroup();
    await waitFor(() => expect(field("Font size").tag ?? "").toMatch(/^H2 · /));
    expect(field("Font size").placeholder).toBe("30");
  });

  it("keeps the type's starred style under it, which a Button wearing only it gets", () => {
    const library = [
      ...looks().map(look =>
        look.id === "look:core/button:outline"
          ? { ...look, starred: true as const }
          : look
      ),
      card,
    ];
    sharedEditor({}, library);
    // Outline paints a Button wearing no block style transparent; Card sets
    // nothing, so a Button wearing Card shows Outline's background.
    const background = field("background › Color");
    expect(background.tag ?? "").toMatch(/outline/i);
  });
});
