// @vitest-environment jsdom

/**
 * "Fluid text range" where the site's code sets the range: a
 * range changed here says "Changed here", the code's range and "Use the code
 * value", which puts the code's range back; a range the code locks is shown
 * read-only with "Set by your developer".
 *
 * @module fluid-range-box.code-value.test
 */
import type { SiteTokenSet } from "@nextlyhq/blocks-engine";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { FLUID_WORDS } from "../../glossary/editor-words";

import { FluidRangeBox, type FluidRangeFromCode } from "./fluid-range-box";

afterEach(cleanup);

beforeAll(() => {
  (window as unknown as Record<string, unknown>).ResizeObserver =
    class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
});

const CHANGED: SiteTokenSet = {
  tokens: [],
  fluidRange: { min: 400, max: 1200 },
};

function box(): HTMLElement {
  return screen.getByRole("region", { name: FLUID_WORDS.range });
}

function draw(
  fromCode: FluidRangeFromCode,
  onChange: (tokens: SiteTokenSet) => void = () => {}
): void {
  render(
    <FluidRangeBox
      tokens={CHANGED}
      onChange={onChange}
      readOnly={false}
      fromCode={fromCode}
    />
  );
}

describe("a fluid range the site's code sets", () => {
  it("changed here, says so with the code's range, and puts it back", () => {
    const onChange = vi.fn<(tokens: SiteTokenSet) => void>();
    draw(
      { code: { min: 360, max: 1280 }, changed: true, locked: false },
      onChange
    );
    const here = box();
    expect(within(here).getByText("Changed here")).toBeTruthy();
    expect(within(here).getByText("Your code says 360 → 1280px")).toBeTruthy();
    fireEvent.click(
      within(here).getByRole("button", { name: "Use the code value" })
    );
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ fluidRange: { min: 360, max: 1280 } })
    );
  });

  it("as the code says, has no mark", () => {
    draw({ code: { min: 400, max: 1200 }, changed: false, locked: false });
    expect(within(box()).queryByText("Changed here")).toBeNull();
    expect(within(box()).queryByText("Set by your developer")).toBeNull();
  });

  it("locked by the code, is read-only and says who sets it", () => {
    draw({ code: { min: 400, max: 1200 }, changed: false, locked: true });
    const here = box();
    expect(within(here).getByText("Set by your developer")).toBeTruthy();
    const starts = within(here).getByLabelText("Starts growing at");
    expect((starts as HTMLInputElement).readOnly).toBe(true);
    expect(
      within(here).queryByRole("button", { name: "Use the code value" })
    ).toBeNull();
  });
});
