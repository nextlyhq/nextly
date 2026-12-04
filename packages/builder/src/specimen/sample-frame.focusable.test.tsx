// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SampleFrame } from "./sample-frame";

afterEach(cleanup);

const MODE = { marker: undefined, dark: false, dir: "", lang: "" };

function frameOf(focusable?: boolean): HTMLIFrameElement {
  const { container } = render(
    <SampleFrame
      title="Sample"
      canvasRoot={null}
      mode={MODE}
      accent={undefined}
      tokenPrefix={undefined}
      {...(focusable === undefined ? {} : { focusable })}
    >
      <p>tiles</p>
    </SampleFrame>
  );
  const frame = container.querySelector("iframe");
  if (frame === null) throw new Error("no frame drawn");
  return frame;
}

describe("a sample's frame in the tab order", () => {
  it("is left out of it by default: a style editor's sample is only looked at", () => {
    expect(frameOf().getAttribute("tabindex")).toBe("-1");
  });

  it("is in it when asked to be focusable, so what it holds can be reached by key", () => {
    expect(frameOf(true).hasAttribute("tabindex")).toBe(false);
  });
});
