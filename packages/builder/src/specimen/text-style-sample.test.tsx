// @vitest-environment jsdom

/**
 * A text style drawn at one device's width: a Text block wearing the style,
 * through the renderer a page is drawn with, in a frame laid out at that
 * device's width, compiled from the style's working values.
 *
 * jsdom never loads a frame's `srcdoc`, so the frame's page is taken as
 * loaded the way a browser does it. Nothing here is measured; which tier
 * applies at which width is the browser suite's.
 */
import {
  BASE_BREAKPOINT,
  clearBlocks,
  registerBlocks,
  type BreakpointSet,
  type NamedClass,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";

import type { SampleRender } from "./sample-document";
import {
  TEXT_STYLE_SAMPLE_TEXT,
  TextStyleSample,
  type TextStyleSampleProps,
} from "./text-style-sample";

beforeAll(() => {
  registerBlocks(coreBlocks, { source: "text-style-sample-test" });
});
afterAll(clearBlocks);
afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

const SITE = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as unknown as BreakpointSet;

/** Eyebrow as the site stores it. */
const stored: NamedClass = {
  id: "t-eyebrow",
  slug: "eyebrow",
  label: "Eyebrow",
  orderIndex: 0,
  role: "text",
  styles: {
    base: { [BASE_BREAKPOINT]: { fontSize: "12px" } },
  } as NodeStyles,
};

const inputs: SampleRender = {
  siteStyles: { breakpoints: SITE, classes: [stored] },
  render: { styleContext: { breakpoints: SITE, namedClasses: [stored] } },
};

const props: TextStyleSampleProps = {
  name: "Eyebrow, Mobile",
  id: stored.id,
  styles: {
    base: {
      [BASE_BREAKPOINT]: { fontSize: "13px" },
      mobile: { fontSize: "11px" },
    },
  } as NodeStyles,
  width: 640,
  inputs,
};

/** The sample's frame, its page loaded as a browser loads it. */
function loadedFrame(container: ParentNode): {
  frame: HTMLIFrameElement;
  doc: Document;
} {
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
  return { frame, doc };
}

/** Every rule the frame's page holds, as text. */
function sheetText(doc: Document): string {
  return Array.from(doc.querySelectorAll("style"))
    .map(style => style.textContent)
    .join("\n");
}

describe("a text style's sample at one device", () => {
  it("is laid out at the device's width, named for the style and the device", () => {
    const { container } = render(<TextStyleSample {...props} />);
    const { frame } = loadedFrame(container);
    expect(frame.style.width).toBe("640px");
    expect(screen.getByTitle("Eyebrow, Mobile")).toBe(frame);
  });

  it("draws a Text block wearing the style, with the sample's words", async () => {
    const { container } = render(<TextStyleSample {...props} />);
    const { doc } = loadedFrame(container);
    await waitFor(() =>
      expect(doc.body.textContent).toContain(TEXT_STYLE_SAMPLE_TEXT)
    );
    const block = Array.from(doc.querySelectorAll("[data-nx-node]")).find(
      element => element.textContent === TEXT_STYLE_SAMPLE_TEXT
    );
    expect(block?.tagName).toBe("P");
    expect(block?.className).toMatch(/eyebrow/);
  });

  it("compiles the working values, each device's own, and again as they change", async () => {
    const { container, rerender } = render(<TextStyleSample {...props} />);
    const { doc } = loadedFrame(container);
    await waitFor(() => expect(sheetText(doc)).toContain("font-size: 11px"));
    expect(sheetText(doc)).toContain("font-size: 13px");
    // The stored Desktop size is never drawn: the working one replaces it.
    expect(sheetText(doc)).not.toContain("font-size: 12px");
    rerender(
      <TextStyleSample
        {...props}
        styles={{
          base: {
            [BASE_BREAKPOINT]: { fontSize: "13px" },
            mobile: { fontSize: "9px" },
          },
        }}
      />
    );
    await waitFor(() => expect(sheetText(doc)).toContain("font-size: 9px"));
    expect(sheetText(doc)).not.toContain("font-size: 11px");
  });
});
