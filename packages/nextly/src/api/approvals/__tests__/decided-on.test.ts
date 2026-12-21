/**
 * Where an approval was decided, read from the deciding request: a phone
 * from the client hint or from the user agent's `Mobi` token, a browser
 * otherwise; and the device as the user agent names it, its control
 * characters made spaces and cut to 200 characters, counted by code point.
 *
 * What separates a correct reading from a plausible broken one: a hint read
 * without its `?1` value (`?0` would read as a phone), a user agent ignored
 * when the hint is absent (Safari on an iPhone would read as a browser), a
 * cut by UTF-16 units (a character outside the basic plane would be split,
 * and fewer characters kept), and control characters kept as they came.
 */
import { describe, expect, it } from "vitest";

import {
  decidedDevice,
  decidedVia,
  DEVICE_MOST_CHARACTERS,
} from "../decided-on";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const headers = (values: Record<string, string>) => new Headers(values);

describe("decidedVia", () => {
  it("reads a phone from the client hint, whatever the user agent says", () => {
    expect(
      decidedVia(headers({ "sec-ch-ua-mobile": "?1", "user-agent": MAC }))
    ).toBe("phone");
  });

  it("reads a browser from a hint that says it is not a phone", () => {
    expect(
      decidedVia(headers({ "sec-ch-ua-mobile": "?0", "user-agent": MAC }))
    ).toBe("browser");
  });

  it("reads a phone from the user agent's Mobi token where no hint came", () => {
    expect(decidedVia(headers({ "user-agent": IPHONE }))).toBe("phone");
  });

  it("reads a browser from a desktop user agent, and from none", () => {
    expect(decidedVia(headers({ "user-agent": MAC }))).toBe("browser");
    expect(decidedVia(headers({}))).toBe("browser");
  });
});

describe("decidedDevice", () => {
  it("keeps the user agent as it came", () => {
    expect(decidedDevice(MAC)).toBe(MAC);
  });

  it("is null without a user agent, or with only spaces and controls", () => {
    expect(decidedDevice(null)).toBeNull();
    expect(decidedDevice(" \u0007 ")).toBeNull();
  });

  it("makes each control character a space", () => {
    expect(decidedDevice("Phone\tAgent\u001b[31m\u0085X\nY")).toBe(
      "Phone Agent [31m X Y"
    );
  });

  it("cuts at 200 characters counted by code point, never splitting one", () => {
    // Each is one character and two UTF-16 units: a cut by units would keep
    // 100 of them, and could end on half of one.
    const agent = "\u{1F4F1}".repeat(DEVICE_MOST_CHARACTERS + 50);
    const device = decidedDevice(agent);
    expect(Array.from(device ?? "")).toHaveLength(DEVICE_MOST_CHARACTERS);
    expect(device).toBe("\u{1F4F1}".repeat(DEVICE_MOST_CHARACTERS));
  });
});
