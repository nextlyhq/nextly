// @vitest-environment jsdom

/**
 * Row previews that look like their values: a spacing bar as long as its
 * value, a radius drawn as a corner, a shadow worn by a small card, and the
 * content width against the screen's.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  BAR_TRACK,
  barLengths,
  ContentWidthBar,
  RadiusCorner,
  ShadowCard,
  SpacingBar,
} from "./variable-swatch";

afterEach(cleanup);

/** A drawn element's inline width in px. */
function widthOf(element: Element | null): number {
  return Number.parseFloat((element as HTMLElement | null)?.style.width ?? "");
}

describe("a spacing bar's length", () => {
  it("is as long as the value, up to the row's end", () => {
    expect(barLengths(4)).toEqual({ solid: 4, faded: 0, longer: false });
    expect(barLengths(16)).toEqual({ solid: 16, faded: 0, longer: false });
    expect(barLengths(64)).toEqual({ solid: 64, faded: 0, longer: false });
    // 64px is clearly four times 16px.
    expect(barLengths(64).solid / barLengths(16).solid).toBe(4);
  });

  it("draws a value too long for the row to its end, with the longer mark", () => {
    expect(barLengths(200)).toEqual({
      solid: BAR_TRACK,
      faded: 0,
      longer: true,
    });
  });

  it("draws a fluid value solid to its smallest and faded to its largest", () => {
    expect(barLengths(16, 40)).toEqual({ solid: 16, faded: 24, longer: false });
    expect(barLengths(48, 120)).toEqual({
      solid: 48,
      faded: BAR_TRACK - 48,
      longer: true,
    });
  });
});

describe("the row previews", () => {
  it("draws a spacing bar, with the longer mark only past the row's end", () => {
    const { container, rerender } = render(
      <SpacingBar value="64px" width={1280} />
    );
    expect(widthOf(container.querySelector(".nx-vars__bar-solid"))).toBe(64);
    expect(container.querySelector(".nx-vars__bar-longer")).toBeNull();
    rerender(<SpacingBar value="200px" width={1280} />);
    expect(widthOf(container.querySelector(".nx-vars__bar-solid"))).toBe(
      BAR_TRACK
    );
    expect(container.querySelector(".nx-vars__bar-longer")).not.toBeNull();
    rerender(
      <SpacingBar value="clamp(1rem, 0.875rem + 0.5vw, 2.5rem)" width={1280} />
    );
    expect(widthOf(container.querySelector(".nx-vars__bar-solid"))).toBe(16);
    expect(widthOf(container.querySelector(".nx-vars__bar-faded"))).toBe(24);
  });

  it("draws a radius as a corner with that radius", () => {
    const { container } = render(<RadiusCorner value="8px" width={1280} />);
    const corner = container.querySelector<HTMLElement>(".nx-vars__corner");
    expect(corner?.style.borderTopLeftRadius).toBe("8px");
  });

  it("draws a pill radius as a pill", () => {
    const { container } = render(<RadiusCorner value="9999px" width={1280} />);
    expect(
      container.querySelector(".nx-vars__corner")?.getAttribute("data-pill")
    ).toBe("");
  });

  it("draws a shadow as a small card wearing it", () => {
    const shadow = "0 4px 16px rgba(0, 0, 0, 0.1)";
    const { container } = render(<ShadowCard value={shadow} />);
    const card = container.querySelector<HTMLElement>(".nx-vars__shadow-card");
    expect(card?.style.boxShadow).toBe(shadow);
  });

  it("draws the content width as a bar against the screen's width", () => {
    const { container, rerender } = render(
      <ContentWidthBar px={640} screen={1280} />
    );
    const inner = (): HTMLElement | null =>
      container.querySelector<HTMLElement>(".nx-vars__width-content");
    expect(inner()?.style.width).toBe("50%");
    // Wider than the screen: the whole screen.
    rerender(<ContentWidthBar px={1440} screen={390} />);
    expect(inner()?.style.width).toBe("100%");
  });
});
