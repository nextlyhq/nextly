// @vitest-environment jsdom

/**
 * A sample frame laid out wider than its panel, on purpose, and the strip
 * an author sees of it.
 *
 * The frame is laid out at the device's width, so the site's `@media` tiers
 * and `vw` answer for that device, and its view clips it to the panel. So
 * the frame element ends past the panel by design, and a check of what fits
 * a panel has to tell that frame from content that is cut off:
 *
 * - the frame says the device width it is laid out at, and only then;
 * - the strip the tiles fill, the part an author sees, is never wider than
 *   the panel, nor than the device where the device is narrower.
 *
 * jsdom lays nothing out and never loads a frame's `srcdoc`: the panel's
 * width is given to the view, and the frame's page is taken as loaded the
 * way a browser does it.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BLANK_PAGE_ATTRIBUTE } from "../canvas/canvas-frame-sheet";

import { SampleFrame, type SampleFrameProps } from "./sample-frame";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const props: Omit<SampleFrameProps, "canvasRoot"> = {
  title: "Sample",
  mode: { dark: false, marker: undefined, dir: "", lang: "" },
  accent: undefined,
  tokenPrefix: undefined,
  children: <p>tiles</p>,
};

function frameOf(container: ParentNode): HTMLIFrameElement {
  const frame = container.querySelector<HTMLIFrameElement>(
    "iframe.nx-style-sample__frame"
  );
  if (frame === null) throw new Error("no sample frame");
  return frame;
}

/** The view the frame sits in, `width` pixels wide as the panel lays it out. */
function panelWide(width: number): void {
  const real = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientWidth"
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.classList.contains("nx-style-sample__view")
        ? width
        : ((real?.get?.call(this) as number | undefined) ?? 0);
    }
  );
}

/** The strip the tiles fill, inside the frame's page once it has loaded. */
function stripOf(frame: HTMLIFrameElement): HTMLElement {
  const doc = frame.contentDocument;
  if (doc === null) throw new Error("no frame page");
  act(() => {
    doc.documentElement.setAttribute(BLANK_PAGE_ATTRIBUTE, "");
    frame.dispatchEvent(new Event("load"));
  });
  const strip = doc.querySelector<HTMLElement>(".nx-sample-content");
  if (strip === null) throw new Error("no strip of tiles");
  return strip;
}

describe("a sample frame wider than its panel", () => {
  it("says the device width it is laid out at", () => {
    const { container } = render(
      <SampleFrame {...props} canvasRoot={undefined} viewportWidth={1280} />
    );
    const frame = frameOf(container);
    expect(frame.style.width).toBe("1280px");
    expect(frame.getAttribute("data-device-width")).toBe("1280");
  });

  it("says the canvas frame's width, the width it takes by default", () => {
    const canvas = document.createElement("iframe");
    document.body.append(canvas);
    const doc = canvas.contentDocument;
    if (doc === null) throw new Error("no canvas frame");
    const canvasRoot = doc.createElement("div");
    doc.body.append(canvasRoot);
    const width = String(doc.defaultView?.innerWidth);
    const { container } = render(
      <SampleFrame {...props} canvasRoot={canvasRoot} />
    );
    const frame = frameOf(container);
    expect(frame.style.width).toBe(`${width}px`);
    expect(frame.getAttribute("data-device-width")).toBe(width);
  });

  it("says nothing when it fills the panel", () => {
    const { container } = render(
      <SampleFrame {...props} canvasRoot={undefined} />
    );
    const frame = frameOf(container);
    expect(frame.style.width).toBe("100%");
    expect(frame.hasAttribute("data-device-width")).toBe(false);
  });

  it("fills a strip no wider than the panel, at a device wider than it", () => {
    panelWide(280);
    const { container } = render(
      <SampleFrame {...props} canvasRoot={undefined} viewportWidth={1280} />
    );
    expect(stripOf(frameOf(container)).style.width).toBe("280px");
  });

  it("fills a strip no wider than the device, at a device narrower than the panel", () => {
    panelWide(280);
    const { container } = render(
      <SampleFrame {...props} canvasRoot={undefined} viewportWidth={200} />
    );
    expect(stripOf(frameOf(container)).style.width).toBe("200px");
  });
});
