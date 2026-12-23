// @vitest-environment jsdom

/**
 * A style editor's sample, drawn in its own frame: the header, one tile per
 * state with the state forced on its block, the working values compiled
 * into the frame, and the canvas's sheets and mode repeated there.
 *
 * jsdom never loads a frame's `srcdoc`, so the frame's page is taken as
 * loaded the way a browser does it: its marker put on the blank page and
 * `load` dispatched. Nothing here is measured; layout is the browser
 * suite's.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  DARK_MODE_ATTRIBUTE,
  previewStateClass,
  registerBlocks,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { useBlockEnvironment } from "@nextlyhq/blocks-react/environment";
import { createStandaloneContext } from "@nextlyhq/blocks-react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import * as React from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";

import { sampleNodeId, type SampleRender } from "./sample-document";
import { SAMPLE_FALLBACK_SHEET } from "./sample-frame";
import {
  sampleContext,
  StyleSample,
  type StyleSampleProps,
} from "./style-sample";

/** A block that says which document it measures in. */
function EnvironmentProbe(): React.JSX.Element {
  const environment = useBlockEnvironment();
  const where =
    environment === undefined
      ? "none"
      : environment.document === document
        ? "editor"
        : "own";
  return <span data-probe={where}>probe</span>;
}

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "style-sample-test" });
  registerBlocks(
    [
      {
        name: "acme/probe",
        version: 1,
        description: "A block reading its environment.",
        example: { props: {} },
        props: {},
        render: () => <EnvironmentProbe />,
      },
    ] as never,
    { source: "style-sample-probe" }
  );
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const SITE = { viewport: [], container: [] };

const outline: NodeStyles = {
  base: { [BASE_BREAKPOINT]: { opacity: 0.5 } },
  hover: { [BASE_BREAKPOINT]: { opacity: 0.75 } },
} as NodeStyles;

/** The stored Outline, as the site's library holds it. */
const stored: NamedClass = {
  id: "look:core/button:outline",
  slug: "button-outline",
  label: "Outline",
  orderIndex: 1,
  blockType: "core/button",
  styles: {
    base: { [BASE_BREAKPOINT]: { opacity: 0.9 } },
  } as NodeStyles,
};

/** The canvas's render inputs, as the host hands them. */
const inputs: SampleRender = {
  siteStyles: { breakpoints: SITE, classes: [stored] },
  render: {
    styleContext: {
      breakpoints: SITE,
      namedClasses: [stored],
      previewStates: true,
    },
  },
};

/** The sample of Outline, its values being edited as `styles`. */
function sampleOf(
  styles: NodeStyles,
  blockType = "core/button"
): StyleSampleProps["edit"] {
  return { id: stored.id, blockType, own: false, styles };
}

const props: StyleSampleProps = {
  name: "Outline",
  edit: sampleOf(outline),
  state: "hover",
  breakpoint: BASE_BREAKPOINT,
  device: "Desktop",
  inputs,
};

/** The sample's frame, its page loaded as a browser loads it. */
function loadedFrame(container: ParentNode): Document {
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

/** A canvas drawn in a frame of its own, with the site's sheet in it. */
function canvasInFrame(css: string): {
  root: HTMLElement;
  sheet: HTMLStyleElement;
  doc: Document;
} {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (doc === null) throw new Error("no canvas frame");
  const sheet = doc.createElement("style");
  sheet.textContent = css;
  doc.head.append(sheet);
  const root = doc.createElement("div");
  doc.body.append(root);
  return { root, sheet, doc };
}

describe("a style's sample", () => {
  it("names the device and the page's mode in its header", () => {
    render(<StyleSample {...props} />);
    const sample = screen.getByRole("region", {
      name: "Sample of Outline in each state",
    });
    expect(sample.querySelector(".nx-style-sample__title")?.textContent).toBe(
      "Sample"
    );
    expect(sample.querySelector("[data-sample-place]")?.textContent).toBe(
      "Desktop · Light"
    );
  });

  it("draws a Button in every state the State menu offers, each tile named by its state, the edited one current", () => {
    const { container } = render(<StyleSample {...props} />);
    const frame = loadedFrame(container);
    const tiles = Array.from(frame.querySelectorAll("[data-sample-state]"));
    expect(tiles.map(tile => tile.getAttribute("aria-label"))).toEqual([
      "Outline, Normal",
      "Outline, Hover",
      "Outline, Focus",
      "Outline, Pressed",
      "Outline, Disabled",
    ]);
    expect(new Set(tiles.map(tile => tile.getAttribute("role")))).toEqual(
      new Set(["img"])
    );
    expect(
      tiles.filter(tile => tile.getAttribute("aria-current") === "true")
    ).toEqual([tiles[1]]);
  });

  it("draws the real block, its state forced on it, wearing the style", async () => {
    const { container } = render(<StyleSample {...props} />);
    const frame = loadedFrame(container);
    // The renderer draws a block once its parts have resolved.
    await waitFor(() =>
      expect(
        frame.querySelector(`[data-nx-node="${sampleNodeId("hover")}"]`)
      ).not.toBeNull()
    );
    const hover = frame.querySelector(
      `[data-nx-node="${sampleNodeId("hover")}"]`
    );
    const normal = frame.querySelector(
      `[data-nx-node="${sampleNodeId("base")}"]`
    );
    expect(hover?.tagName).toBe("BUTTON");
    expect(hover?.textContent).toBe("Get started");
    expect(hover?.classList.contains(previewStateClass("hover"))).toBe(true);
    expect(hover?.classList.contains(`nx-l-${stored.slug}`)).toBe(true);
    expect(normal?.classList.contains(previewStateClass("hover"))).toBe(false);
  });

  it("compiles the working values into the frame, and again as they change", async () => {
    const { container, rerender } = render(<StyleSample {...props} />);
    const frame = loadedFrame(container);
    const sheetText = (): string =>
      Array.from(frame.querySelectorAll("style"))
        .map(style => style.textContent)
        .join("\n");
    await waitFor(() => expect(sheetText()).toContain("opacity: 0.75"));
    // The stored value is never drawn: the working one replaces it.
    expect(sheetText()).not.toContain("opacity: 0.9");
    rerender(
      <StyleSample
        {...props}
        edit={sampleOf({
          ...outline,
          hover: { [BASE_BREAKPOINT]: { opacity: 0.25 } },
        })}
      />
    );
    await waitFor(() => expect(sheetText()).toContain("opacity: 0.25"));
    expect(sheetText()).not.toContain("opacity: 0.75");
  });

  it("copies the canvas frame's own sheets before the tiles, never the page's, and follows them", async () => {
    const canvas = canvasInFrame(".site-rule { color: red }");
    // The page's own sheet, which the renderer draws inside the canvas root:
    // the sample compiles its own instead.
    const pageSheet = canvas.doc.createElement("style");
    pageSheet.textContent = ".stale-page-rule { opacity: 0.1 }";
    canvas.root.append(pageSheet);
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    const frame = loadedFrame(container);
    // After the sample's own fallback face, the canvas frame's sheets.
    const first = (): string | null | undefined =>
      frame.body.querySelectorAll("style")[1]?.textContent;
    await waitFor(() => expect(first()).toBe(".site-rule { color: red }"));
    expect(frame.body.innerHTML).not.toContain("stale-page-rule");
    act(() => {
      canvas.sheet.textContent = ".site-rule { color: blue }";
    });
    await waitFor(() => expect(first()).toBe(".site-rule { color: blue }"));
  });

  it("keeps the media a canvas sheet is limited to, and leaves out one switched off", async () => {
    const canvas = canvasInFrame(".site-rule { color: red }");
    const dark = canvas.doc.createElement("style");
    dark.setAttribute("media", "(prefers-color-scheme: dark)");
    dark.textContent = ".site-rule { color: white }";
    canvas.doc.head.append(dark);
    const off = canvas.doc.createElement("style");
    off.textContent = ".site-rule { color: green }";
    canvas.doc.head.append(off);
    if (off.sheet !== null) off.sheet.disabled = true;
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    const frame = loadedFrame(container);
    await waitFor(() =>
      expect(
        Array.from(frame.querySelectorAll("style")).find(
          style => style.textContent === ".site-rule { color: white }"
        )
      ).toBeDefined()
    );
    const copied = Array.from(frame.querySelectorAll("style"));
    expect(
      copied
        .find(style => style.textContent === ".site-rule { color: white }")
        ?.getAttribute("media")
    ).toBe("(prefers-color-scheme: dark)");
    expect(
      copied.some(style => style.textContent === ".site-rule { color: green }")
    ).toBe(false);
  });

  it("states the canvas page's direction and language on the sample's page", async () => {
    const canvas = canvasInFrame("");
    canvas.doc.documentElement.setAttribute("dir", "rtl");
    canvas.doc.documentElement.setAttribute("lang", "ar");
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    const frame = loadedFrame(container);
    await waitFor(() => expect(frame.documentElement.dir).toBe("rtl"));
    expect(frame.documentElement.lang).toBe("ar");
  });

  it("gives its blocks the sample frame's own document to measure in", async () => {
    const { container } = render(
      <StyleSample {...props} edit={sampleOf(outline, "acme/probe")} />
    );
    const frame = loadedFrame(container);
    await waitFor(() =>
      expect(
        frame.querySelector("[data-probe]")?.getAttribute("data-probe")
      ).toBe("own")
    );
  });

  it("draws an Image with no picture as the box the canvas draws for it", async () => {
    const { container } = render(
      <StyleSample
        {...props}
        name="Rounded"
        edit={sampleOf(outline, "core/image")}
      />
    );
    const frame = loadedFrame(container);
    await waitFor(() =>
      expect(frame.querySelector("[data-nx-image-empty]")).not.toBeNull()
    );
  });

  it("lays its frame out in the canvas window's height, never its own content's", async () => {
    const canvas = canvasInFrame("");
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    loadedFrame(container);
    const frame = container.querySelector<HTMLIFrameElement>(
      "iframe.nx-style-sample__frame"
    );
    const height = canvas.doc.defaultView?.innerHeight;
    await waitFor(() => expect(frame?.style.height).toBe(`${height}px`));
  });

  it("is never shorter than its tiles, where they are taller than the canvas window", async () => {
    const canvas = canvasInFrame("");
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    const frame = container.querySelector<HTMLIFrameElement>(
      "iframe.nx-style-sample__frame"
    );
    const view = frame?.contentWindow as (Window & typeof globalThis) | null;
    if (view === null || view === undefined) throw new Error("no frame window");
    const tall = (canvas.doc.defaultView?.innerHeight ?? 0) + 400;
    // The tiles as tall as a browser would lay them out.
    view.HTMLElement.prototype.getBoundingClientRect = () =>
      ({ height: tall }) as DOMRect;
    loadedFrame(container);
    await waitFor(() => expect(frame?.style.height).toBe(`${tall}px`));
  });

  it("hands its renderer one context per context the host gives, with the diagnostics on", () => {
    const canvasContext = createStandaloneContext({});
    const first = sampleContext(canvasContext);
    // The same value on every render, so a block's output the renderer keeps
    // per context is kept between renders.
    expect(sampleContext(canvasContext)).toBe(first);
    expect(first).toMatchObject({ diagnostics: true });
    expect(sampleContext(createStandaloneContext({}))).not.toBe(first);
  });

  it("draws in the canvas's fallback face, in the first and weakest layer, and leaves room for a block's shadow", () => {
    const { container } = render(<StyleSample {...props} />);
    const frame = loadedFrame(container);
    const styles = Array.from(frame.body.querySelectorAll("style")).map(
      style => style.textContent ?? ""
    );
    // The canvas's blank page face, declared before any other sheet in a
    // layer of its own, so a site's face wins even from a layer.
    expect(styles[0]).toBe(SAMPLE_FALLBACK_SHEET);
    expect(SAMPLE_FALLBACK_SHEET).toMatch(
      /^@layer [\w-]+ \{ :where\(html\) \{ font-family: system-ui, sans-serif; \} \}$/
    );
    // The block's clip has room for a shadow inside it.
    expect(styles.join("\n")).toMatch(
      /\.nx-sample-tile__block \{[^}]*padding: 12px;[^}]*overflow: hidden;/
    );
  });

  it("reads the site sheet's breakpoints where the host passes no render inputs", () => {
    const sheetOnly: SampleRender = {
      siteStyles: { breakpoints: SITE, classes: [stored] },
    };
    // A Box style with Hover values, Normal edited: Hover's tile is drawn,
    // which only the site's breakpoints can say.
    const { container } = render(
      <StyleSample
        {...props}
        state="base"
        edit={sampleOf(outline, "core/box")}
        inputs={sheetOnly}
      />
    );
    const frame = loadedFrame(container);
    expect(
      Array.from(frame.querySelectorAll("[data-sample-state]")).map(tile =>
        tile.getAttribute("data-sample-state")
      )
    ).toEqual(["base", "hover"]);
  });

  it("is drawn in the mode the canvas shows the page in", async () => {
    const canvas = canvasInFrame("");
    canvas.doc.documentElement.setAttribute(DARK_MODE_ATTRIBUTE, "dark");
    const { container } = render(
      <StyleSample {...props} canvasRoot={canvas.root} />
    );
    const frame = loadedFrame(container);
    await waitFor(() =>
      expect(frame.documentElement.getAttribute(DARK_MODE_ATTRIBUTE)).toBe(
        "dark"
      )
    );
    expect(container.querySelector("[data-sample-place]")?.textContent).toBe(
      "Desktop · Dark"
    );
  });
});
