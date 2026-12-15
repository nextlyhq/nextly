/**
 * That each device is previewed at a typical screen of its kind, Desktop at
 * 1280, Tablet at 820 and Mobile at 390 with the built-in screen sizes, and
 * that the width is always inside the device's own range, so the layout on
 * screen is the layout being styled, whatever sizes a site states.
 *
 * @module canvas-typical-preview-width.test
 */
import { describe, expect, it } from "vitest";

import {
  BASE_BREAKPOINT,
  BUILT_IN_BREAKPOINTS,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";

import {
  deviceKind,
  editedBreakpointAtWidth,
  offeredTiers,
  previewWidth,
  typicalPreviewWidth,
} from "./canvas-width";

const viewport = (
  ...defs: Array<[id: string, maxWidth: number]>
): BreakpointSet => ({
  viewport: defs.map(([id, maxWidth]) => ({ id, label: id, maxWidth })),
  container: [],
});

/** Every device's preview edits that device: the width is inside its range. */
function expectEachInsideItsRange(set: BreakpointSet): void {
  for (const tier of offeredTiers(set)) {
    const width = previewWidth(set, tier.id);
    expect(width, tier.id).toBeDefined();
    expect(editedBreakpointAtWidth(set, width), tier.id).toBe(tier.id);
  }
  expect(editedBreakpointAtWidth(set, previewWidth(set, BASE_BREAKPOINT))).toBe(
    BASE_BREAKPOINT
  );
}

describe("the width each device is previewed at", () => {
  it("is Desktop 1280, Tablet 820 and Mobile 390 with the built-in screen sizes", () => {
    expect(previewWidth(BUILT_IN_BREAKPOINTS, BASE_BREAKPOINT)).toBe(1280);
    expect(previewWidth(BUILT_IN_BREAKPOINTS, "tablet")).toBe(820);
    expect(previewWidth(BUILT_IN_BREAKPOINTS, "mobile")).toBe(390);
    expectEachInsideItsRange(BUILT_IN_BREAKPOINTS);
  });

  it("leaves the site's screen sizes where they are", () => {
    // A sample, not a limit: the layout still switches at 1024 and 640.
    expect(offeredTiers(BUILT_IN_BREAKPOINTS)).toEqual([
      { id: "tablet", maxWidth: 1024 },
      { id: "mobile", maxWidth: 640 },
    ]);
    expect(editedBreakpointAtWidth(BUILT_IN_BREAKPOINTS, 640)).toBe("mobile");
    expect(editedBreakpointAtWidth(BUILT_IN_BREAKPOINTS, 641)).toBe("tablet");
  });

  it("brings the typical width inside a site's sizes that don't hold it", () => {
    // Tablet up to 768 can't hold 820, and a phone up to 360 can't hold 390:
    // each is shown at the nearest width it styles, its own bound.
    const small = viewport(["tablet", 768], ["phone", 360]);
    expect(previewWidth(small, "tablet")).toBe(768);
    expect(previewWidth(small, "phone")).toBe(360);
    expectEachInsideItsRange(small);
  });

  it("raises a tablet whose range starts above 820 to its narrowest width", () => {
    const set = viewport(["tablet", 1024], ["small-tablet", 900]);
    expect(previewWidth(set, "tablet")).toBe(901);
    expect(previewWidth(set, "small-tablet")).toBe(820);
    expectEachInsideItsRange(set);
  });

  it("previews a site's further devices by the same rule", () => {
    // A Tailwind-like set: a computer-sized device at 1280 inside its range,
    // two tablet-sized ones, one of which can't hold 820, and a phone.
    const set = viewport(
      ["xl", 1535],
      ["lg", 1279],
      ["md", 1023],
      ["sm", 767],
      ["xs", 639]
    );
    expect(previewWidth(set, BASE_BREAKPOINT)).toBe(1536);
    expect(previewWidth(set, "xl")).toBe(1280);
    expect(previewWidth(set, "lg")).toBe(1279);
    expect(previewWidth(set, "md")).toBe(820);
    expect(previewWidth(set, "sm")).toBe(767);
    expect(previewWidth(set, "xs")).toBe(390);
    expectEachInsideItsRange(set);
  });

  it("keeps a device narrower than every typical width at its bound", () => {
    const set = viewport(["tablet", 1024], ["watch", 280]);
    expect(previewWidth(set, "watch")).toBe(280);
    expectEachInsideItsRange(set);
  });
});

describe("the kind of screen a device is", () => {
  it("changes kind exactly past 640 and past 1024", () => {
    expect(deviceKind(640)).toBe("phone");
    expect(deviceKind(641)).toBe("tablet");
    expect(deviceKind(1024)).toBe("tablet");
    expect(deviceKind(1025)).toBe("computer");
  });

  it("takes the typical width only inside the range, both ends included", () => {
    expect(typicalPreviewWidth(640, undefined)).toBe(390);
    expect(typicalPreviewWidth(640, 389)).toBe(390);
    expect(typicalPreviewWidth(640, 390)).toBe(391);
    expect(typicalPreviewWidth(390, undefined)).toBe(390);
    expect(typicalPreviewWidth(389, undefined)).toBe(389);
  });
});
