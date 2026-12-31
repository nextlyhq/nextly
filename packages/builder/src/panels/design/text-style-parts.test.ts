/**
 * The parts of a text style as Design's editor reads and writes them: the
 * devices its size is set for and the size one with none follows, its
 * case, and its letter spacing with its unit.
 */
import {
  BASE_BREAKPOINT,
  type BreakpointSet,
  type NodeStyles,
} from "@nextlyhq/blocks-engine";
import { describe, expect, it } from "vitest";

import {
  followedSize,
  textStyleTiers,
  letterSpacingParts,
  letterSpacingValue,
  partAt,
  TEXT_STYLE_CASES,
  textStyleDevices,
} from "./text-style-parts";

const breakpoints = {
  viewport: [
    { id: "tablet", label: "Tablet", maxWidth: 1024 },
    { id: "mobile", label: "Mobile", maxWidth: 640 },
  ],
  container: [],
} as unknown as BreakpointSet;

describe("the devices a size is set for", () => {
  it("are Desktop, then the site's own devices, widest first", () => {
    expect(textStyleDevices(breakpoints)).toEqual([
      { id: BASE_BREAKPOINT, label: "Desktop", preview: 1280 },
      { id: "tablet", label: "Tablet", preview: 1024 },
      { id: "mobile", label: "Mobile", preview: 640 },
    ]);
  });

  it("are Desktop alone on a site with no devices of its own", () => {
    // No width of its own: the canvas's, whatever the window gives it.
    expect(textStyleDevices(undefined)).toEqual([
      { id: BASE_BREAKPOINT, label: "Desktop", preview: undefined },
    ]);
  });
});

describe("a part's value", () => {
  const styles = {
    base: {
      [BASE_BREAKPOINT]: { fontSize: "56px" },
      mobile: { fontSize: "32px" },
    },
  } as NodeStyles;

  it("is read at the device it is set for", () => {
    expect(partAt(styles, BASE_BREAKPOINT, "fontSize")).toBe("56px");
    expect(partAt(styles, "mobile", "fontSize")).toBe("32px");
    expect(partAt(styles, "tablet", "fontSize")).toBeUndefined();
  });
});

describe("its case", () => {
  it("is drawn as four buttons, each named in the author's words, for each value it stores", () => {
    expect(TEXT_STYLE_CASES).toEqual([
      ["none", "Aa", "As typed"],
      ["uppercase", "AA", "Uppercase"],
      ["lowercase", "aa", "Lowercase"],
      ["capitalize", "Aa Bb", "Capitalize"],
    ]);
  });
});

describe("the size a device with none of its own follows", () => {
  const tiers = textStyleTiers(breakpoints);
  const at = (
    sizes: Partial<Record<"base" | "tablet" | "mobile", string>>
  ): NodeStyles =>
    ({
      base: {
        ...(sizes.base === undefined
          ? {}
          : { [BASE_BREAKPOINT]: { fontSize: sizes.base } }),
        ...(sizes.tablet === undefined
          ? {}
          : { tablet: { fontSize: sizes.tablet } }),
        ...(sizes.mobile === undefined
          ? {}
          : { mobile: { fontSize: sizes.mobile } }),
      },
    }) as NodeStyles;

  it("is Desktop's for Tablet and Mobile while neither has one", () => {
    const styles = at({ base: "13px" });
    expect(followedSize(styles, tiers, "tablet")).toMatchObject({
      from: { id: BASE_BREAKPOINT, label: "Desktop" },
      value: "13px",
    });
    expect(followedSize(styles, tiers, "mobile")).toMatchObject({
      from: { id: BASE_BREAKPOINT, label: "Desktop" },
      value: "13px",
    });
  });

  it("is Tablet's for Mobile once Tablet has one, as the page draws it", () => {
    const styles = at({ base: "13px", tablet: "14px" });
    expect(followedSize(styles, tiers, "mobile")).toMatchObject({
      from: { id: "tablet", label: "Tablet" },
      value: "14px",
    });
  });

  it("is none for Desktop, or for a device holding a size of its own", () => {
    const styles = at({ base: "13px", mobile: "12px" });
    expect(followedSize(styles, tiers, BASE_BREAKPOINT)).toBeUndefined();
    expect(followedSize(styles, tiers, "mobile")).toBeUndefined();
  });

  it("names Desktop with no size where Desktop sets none either", () => {
    expect(followedSize(at({}), tiers, "tablet")).toMatchObject({
      from: { id: BASE_BREAKPOINT, label: "Desktop" },
      value: undefined,
    });
  });

  it("counts a tier the switcher doesn't offer, sharing a width with one it does, as the page does", () => {
    // Two tiers at 991px: the page draws both, the later winning where both
    // set a size, though only the later is a device of its own.
    const shared = {
      viewport: [
        { id: "alpha", label: "Alpha", maxWidth: 991 },
        { id: "beta", label: "Beta", maxWidth: 991 },
        { id: "mobile", label: "Mobile", maxWidth: 640 },
      ],
      container: [],
    } as unknown as BreakpointSet;
    expect(textStyleDevices(shared).map(device => device.id)).toEqual([
      BASE_BREAKPOINT,
      "beta",
      "mobile",
    ]);
    const styles = {
      base: {
        [BASE_BREAKPOINT]: { fontSize: "13px" },
        alpha: { fontSize: "15px" },
      },
    } as NodeStyles;
    const sharedTiers = textStyleTiers(shared);
    expect(followedSize(styles, sharedTiers, "beta")).toMatchObject({
      from: { id: "alpha", label: "Alpha" },
      value: "15px",
    });
    expect(followedSize(styles, sharedTiers, "mobile")).toMatchObject({
      from: { id: "alpha", label: "Alpha" },
      value: "15px",
    });
  });
});

describe("its letter spacing", () => {
  it("takes em when a bare number is typed", () => {
    expect(letterSpacingValue("0.08", "em")).toBe("0.08em");
    expect(letterSpacingValue("+0.08", "em")).toBe("0.08em");
    expect(letterSpacingValue("1", "px")).toBe("1px");
    expect(letterSpacingValue("-0.5", "em")).toBe("-0.5em");
  });

  it("keeps a unit typed with the number, and clears when emptied", () => {
    expect(letterSpacingValue("2px", "em")).toBe("2px");
    expect(letterSpacingValue("", "em")).toBeNull();
    expect(letterSpacingValue("wide", "em")).toBeUndefined();
  });

  it("is read back as its number and unit, em when it holds none", () => {
    expect(letterSpacingParts("0.08em")).toEqual({
      amount: "0.08",
      unit: "em",
    });
    expect(letterSpacingParts("1px")).toEqual({ amount: "1", unit: "px" });
    expect(letterSpacingParts(undefined)).toEqual({ amount: "", unit: "em" });
  });
});
