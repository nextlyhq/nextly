// @vitest-environment jsdom

/**
 * The sample frame's width: the canvas frame's own, as the device being
 * edited lays the page out, unless the sample asks for one device's width,
 * as a text style's sample does once per device.
 *
 * jsdom lays nothing out, so a window's width is its default `innerWidth`;
 * only the width the frame element is given is read here.
 */
import { cleanup, render } from "@testing-library/react";
import * as React from "react";
import { afterEach, describe, expect, it } from "vitest";

import { SampleFrame, type SampleFrameProps } from "./sample-frame";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

/** A canvas root inside a frame of its own, as the canvas draws its page. */
function canvasRootInFrame(): HTMLElement {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const doc = frame.contentDocument;
  if (doc === null) throw new Error("no canvas frame");
  const root = doc.createElement("div");
  doc.body.append(root);
  return root;
}

const props: Omit<SampleFrameProps, "canvasRoot"> = {
  title: "Sample",
  mode: { dark: false, marker: undefined, dir: "", lang: "" },
  accent: undefined,
  tokenPrefix: undefined,
  children: null,
};

/** The width the sample's frame element is laid out at. */
function frameWidth(container: ParentNode): string | undefined {
  return (
    container.querySelector<HTMLIFrameElement>("iframe.nx-style-sample__frame")
      ?.style.width ?? undefined
  );
}

describe("the sample frame's width", () => {
  it("is the canvas frame's, by default", () => {
    const canvasRoot = canvasRootInFrame();
    const view = canvasRoot.ownerDocument.defaultView;
    const { container } = render(
      <SampleFrame {...props} canvasRoot={canvasRoot} />
    );
    expect(frameWidth(container)).toBe(`${String(view?.innerWidth)}px`);
  });

  it("is the device's asked for, with or without a canvas", () => {
    const canvasRoot = canvasRootInFrame();
    const { container, rerender } = render(
      <SampleFrame {...props} canvasRoot={canvasRoot} viewportWidth={390} />
    );
    expect(frameWidth(container)).toBe("390px");
    rerender(
      <SampleFrame {...props} canvasRoot={undefined} viewportWidth={768} />
    );
    expect(frameWidth(container)).toBe("768px");
  });

  it("fills the panel without a canvas or a width asked for", () => {
    const { container } = render(
      <SampleFrame {...props} canvasRoot={undefined} />
    );
    expect(frameWidth(container)).toBe("100%");
  });
});
