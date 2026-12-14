// @vitest-environment jsdom

/**
 * A Button style edited on its own, from Design: the bar's words, the
 * sample under it (the real Button in each state, from the values being
 * edited), and the rows the editor shows beside the sample: one border
 * width, no "Inside its parent", and a colour's "None" and "Not set".
 *
 * jsdom never loads a frame's `srcdoc`, so the sample's frame is taken as
 * loaded the way a browser does it.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BlockDocument,
  type NamedClass,
  type NodeStyles,
  type SiteTextMap,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import * as React from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";
import type { EditorState } from "../store/editor-state";
import type { SampleRender } from "../specimen/sample-document";
import type { SharedStyleChange } from "../styles/shared-style-target";

import { InspectorPanel } from "./inspector-panel";
import type { StyleStateBinding } from "./inspector-panel-types";
import type { SharedStylesHost } from "./style-inspector/style-target";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "look-inspector-sample-test" });
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const SITE = { viewport: [], container: [] };

const EVERY_SIDE = (value: string) => ({
  blockStart: value,
  blockEnd: value,
  inlineStart: value,
  inlineEnd: value,
});

const outline: NamedClass = {
  id: "look:core/button:outline",
  slug: "button-outline",
  label: "Outline",
  orderIndex: 1,
  blockType: "core/button",
  styles: {
    base: {
      [BASE_BREAKPOINT]: {
        backgroundColor: "transparent",
        border: { width: EVERY_SIDE("1px"), style: "solid" },
      },
    },
  } as NodeStyles,
};

const page = {
  formatVersion: 1,
  kind: "page",
  // A page with no button: the sample draws one all the same.
  nodes: [{ id: "h", type: "core/heading", version: 1, props: {} }],
} as unknown as BlockDocument;

function editor(): EditorState {
  return {
    document: page,
    selectedId: null,
    selection: { ids: [], primary: null },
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
}

/** The host's state binding, which a look editor leaves at Normal. */
const STAYS_NORMAL: StyleStateBinding = { state: "base", onChange: () => {} };

/** The canvas's render inputs over a library, as the host hands them. */
function canvasInputs(
  library: NamedClass[],
  siteText?: SiteTextMap
): SampleRender {
  return {
    siteStyles: { breakpoints: SITE, classes: library },
    render: {
      styleContext: {
        breakpoints: SITE,
        namedClasses: library,
        previewStates: true,
        ...(siteText === undefined ? {} : { siteText }),
      },
    },
  };
}

/**
 * The editor open on a Button style, Outline unless named, its writes held
 * open (never stored), so what the sample shows is the edit on its way.
 */
function mount(
  library: NamedClass[] = [outline],
  options: {
    lookId?: string;
    siteText?: SiteTextMap;
    canvasRoot?: HTMLElement;
  } = {}
) {
  const writeStyles = vi.fn(
    (_id: string, _change: SharedStyleChange) =>
      new Promise<string | undefined>(() => {})
  );
  const view = render(
    <InspectorPanel
      editor={editor()}
      breakpoints={SITE}
      classLibrary={library}
      sharedStyles={{
        mayChange: true,
        writeStyles: writeStyles as unknown as SharedStylesHost["writeStyles"],
      }}
      lookEditing={{
        look: { id: options.lookId ?? outline.id, blockType: "core/button" },
        onExit: () => {},
      }}
      styleState={STAYS_NORMAL}
      sampleRender={canvasInputs(library, options.siteText)}
      {...(options.canvasRoot === undefined
        ? {}
        : { canvasRoot: options.canvasRoot })}
    />
  );
  return { writeStyles, container: view.container };
}

/** The sample's frame, its page loaded as a browser loads it. */
function sampleFrame(container: ParentNode): Document {
  const frame = container.querySelector<HTMLIFrameElement>(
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
  return doc;
}

/** Every rule the sample's frame holds, as text. */
const frameCss = (doc: Document): string =>
  Array.from(doc.querySelectorAll("style"))
    .map(style => style.textContent)
    .join("\n");

/** The sample's rules for Outline's class: the style's working values. */
const sampleRules = (doc: Document): string =>
  frameCss(doc)
    .split("\n")
    .filter(line => line.includes(`.nx-l-${outline.slug}`))
    .join("\n");

/** The sample's rules for the Button type's own defaults. */
const buttonDefaults = (doc: Document): string =>
  frameCss(doc)
    .split("\n")
    .filter(line => line.includes(".nx-bt-core--button"))
    .join("\n");

/** The Border section's rows, opened. */
function border() {
  const row = () =>
    document.querySelector<HTMLElement>('[data-property="border"]');
  if (row() === null) {
    fireEvent.click(screen.getByRole("button", { name: /^Border/ }));
  }
  const found = row();
  if (found === null) throw new Error("no border row");
  return within(found);
}

describe("a Button style's editor", () => {
  it("shows a size the style reads from a variable in another state as its block draws it", async () => {
    // Outline's Normal size reads the site's H2 size, which only a drawn
    // block can say in pixels: the sample's block, in the edited state.
    const sized: NamedClass = {
      ...outline,
      styles: {
        base: {
          [BASE_BREAKPOINT]: { fontSize: { $token: "font-size.h2" } },
        },
      } as NodeStyles,
    };
    const { container } = mount([sized]);
    const frame = sampleFrame(container);
    const view = frame.defaultView as Window;
    const computed = view.getComputedStyle.bind(view);
    vi.spyOn(view, "getComputedStyle").mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo);
      if (element.getAttribute("data-nx-node") !== "nx-builder-sample-hover")
        return style;
      return new Proxy(style, {
        get: (target, key) =>
          key === "fontSize" ? "28px" : Reflect.get(target, key),
      });
    });
    const bar = screen.getByRole("group", { name: "Editing Outline" });
    fireEvent.pointerDown(
      within(bar).getByRole("button", { name: /^State: / }),
      { button: 0, pointerType: "mouse" }
    );
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /^Hover/ })
    );
    const text = screen.getByRole("button", { name: /^Text/ });
    if (text.getAttribute("aria-expanded") !== "true") fireEvent.click(text);
    await waitFor(() =>
      expect(
        (
          screen.getByRole("textbox", {
            name: /^Font size/,
          }) as HTMLInputElement
        ).placeholder
      ).toBe("28")
    );
  });

  it("says what an edit changes, and the way back, in the bar's words", () => {
    mount();
    const bar = screen.getByRole("group", { name: "Editing Outline" });
    expect(bar.querySelector(".nx-look-bar__note")?.textContent).toBe(
      "Changes every Button using Outline, on every page"
    );
    expect(
      within(bar).getByRole("button", { name: /^Back to block editing/ })
    ).toBeTruthy();
  });

  it("shows under the bar, before the controls, the Button in each state on a page with no button", async () => {
    const { container } = mount();
    const bar = screen.getByRole("group", { name: "Editing Outline" });
    const sample = screen.getByRole("region", {
      name: "Sample of Outline in each state",
    });
    const firstSection = container.querySelector("[data-section]");
    expect(
      bar.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      firstSection !== null &&
        sample.compareDocumentPosition(firstSection) &
          Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    const frame = sampleFrame(container);
    const tiles = Array.from(frame.querySelectorAll("[data-sample-state]"));
    expect(tiles.map(tile => tile.getAttribute("aria-label"))).toEqual([
      "Outline, Normal",
      "Outline, Hover",
      "Outline, Focus",
      "Outline, Pressed",
      "Outline, Disabled",
    ]);
    await waitFor(() =>
      expect(
        frame.querySelectorAll(`button.nx-l-${outline.slug}`)
      ).toHaveLength(5)
    );
  });

  it("outlines the tile of the state the State menu edits", async () => {
    const { container } = mount();
    const frame = sampleFrame(container);
    const current = () =>
      frame
        .querySelector('[aria-current="true"]')
        ?.getAttribute("data-sample-state");
    expect(current()).toBe("base");
    const bar = screen.getByRole("group", { name: "Editing Outline" });
    fireEvent.pointerDown(
      within(bar).getByRole("button", { name: /^State: / }),
      { button: 0, pointerType: "mouse" }
    );
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: /^Hover/ })
    );
    await waitFor(() => expect(current()).toBe("hover"));
  });

  it("shows border width as one value with Same on all sides, beside the sample", () => {
    mount();
    expect(
      border()
        .getByRole("button", { name: "Same on all sides" })
        .getAttribute("aria-pressed")
    ).toBe("true");
    expect((border().getByLabelText(/^Width/) as HTMLInputElement).value).toBe(
      "1"
    );
  });

  it("writes one border width to all four stored sides, and the sample takes it before it is stored", async () => {
    const { writeStyles, container } = mount();
    const frame = sampleFrame(container);
    await waitFor(() => expect(sampleRules(frame)).toContain("1px"));
    const field = border().getByLabelText(/^Width/);
    fireEvent.change(field, { target: { value: "2" } });
    fireEvent.blur(field);
    expect(writeStyles).toHaveBeenCalledTimes(1);
    const change = writeStyles.mock.calls[0]?.[1] as SharedStyleChange;
    expect(change(outline.styles)).toMatchObject({
      kind: "write",
      styles: {
        base: { [BASE_BREAKPOINT]: { border: { width: EVERY_SIDE("2px") } } },
      },
    });
    // The write is still on its way, and the sample already shows it.
    await waitFor(() => expect(sampleRules(frame)).toContain("2px"));
    expect(sampleRules(frame)).not.toMatch(/width: 1px/);
  });

  it("draws no Inside its parent, with the sample shown", () => {
    mount();
    expect(
      screen.getByRole("region", { name: "Sample of Outline in each state" })
    ).toBeTruthy();
    expect(document.querySelector('[data-section="inside-parent"]')).toBeNull();
  });

  it("draws the Button's own defaults and Site text's Buttons row, on a page with no button", async () => {
    const { container } = mount([outline], {
      siteText: { button: { fontSize: "19px" } },
    });
    const frame = sampleFrame(container);
    // The Button's base look: its corners and its padding from the site's
    // button variables, compiled for the sample's own block.
    await waitFor(() =>
      expect(buttonDefaults(frame)).toContain("border-radius: 8px")
    );
    expect(buttonDefaults(frame)).toContain("--site-button-padding-x");
    // Site text's Buttons row, laid over the base.
    expect(buttonDefaults(frame)).toContain("font-size: 19px");
  });

  it("shows a reset own-look value at once, before the write is stored", async () => {
    const primary: NamedClass = {
      id: "look:core/button:primary",
      slug: "button-primary",
      label: "Primary",
      orderIndex: 0,
      blockType: "core/button",
      isDefault: true,
      styles: {
        base: { [BASE_BREAKPOINT]: { opacity: 0.4 } },
      } as NodeStyles,
    };
    // The canvas, its page compiled from the stored own look.
    const canvasFrame = document.createElement("iframe");
    document.body.append(canvasFrame);
    const canvasDoc = canvasFrame.contentDocument;
    if (canvasDoc === null) throw new Error("no canvas frame");
    const canvasRoot = canvasDoc.createElement("div");
    const stored = canvasDoc.createElement("style");
    stored.textContent =
      ".nx-pb-page :where(.nx-bt-core--button) { opacity: 0.4 }";
    canvasRoot.append(stored);
    canvasDoc.body.append(canvasRoot);
    const { container } = mount([primary, outline], {
      lookId: primary.id,
      canvasRoot,
    });
    const frame = sampleFrame(container);
    await waitFor(() =>
      expect(buttonDefaults(frame)).toContain("opacity: 0.4")
    );
    // Reset Opacity: the stored value goes from the sample before the store
    // answers.
    const effects = screen.getByRole("button", { name: /^Effects/ });
    if (effects.getAttribute("aria-expanded") !== "true") {
      fireEvent.click(effects);
    }
    fireEvent.click(screen.getByRole("button", { name: /^Reset Opacity/ }));
    await waitFor(() => expect(frameCss(frame)).not.toContain("opacity: 0.4"));
    // The own look's block wears no style: its sample is the type's own look.
    expect(
      frame.querySelector("[data-sample-state] button")?.className
    ).not.toMatch(/nx-l-/);
  });

  it("draws a background of None as no colour, and Not set as the base button's", async () => {
    const { container } = mount();
    const frame = sampleFrame(container);
    // None: the style states transparent, over the base button's colour.
    await waitFor(() =>
      expect(sampleRules(frame)).toContain("background-color: transparent")
    );
    // Not set: the style states nothing, so the base button's colour shows.
    cleanup();
    const unset: NamedClass = {
      ...outline,
      styles: {
        base: {
          [BASE_BREAKPOINT]: {
            border: { width: EVERY_SIDE("1px"), style: "solid" },
          },
        },
      } as NodeStyles,
    };
    const again = mount([unset]);
    const second = sampleFrame(again.container);
    await waitFor(() => expect(sampleRules(second)).toContain("1px"));
    expect(sampleRules(second)).not.toContain("background-color");
  });
});
