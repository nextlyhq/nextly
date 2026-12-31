/**
 * How a Menu's link is marked against the page being read: as the page
 * itself, as the area it sits in, or not at all.
 */
import { describe, expect, it } from "vitest";

import { comparableAddress, markOf, topMarkOf } from "./menu-marks";

describe("the address a mark compares", () => {
  it.each([
    ["/about", "/about"],
    ["/about/", "/about"],
    ["/about?x=1", "/about"],
    ["/about#team", "/about"],
    ["/about/?x=1#team", "/about"],
    ["/", "/"],
    ["/?x=1", "/"],
    ["/caf%C3%A9", "/café"],
    ["/café/", "/café"],
    ["/100%", "/100%"],
  ])("reads %s as %s", (address, expected) => {
    expect(comparableAddress(address)).toBe(expected);
  });

  it.each([
    "https://example.com/about",
    "//example.com/about",
    "#top",
    "mailto:a@b.c",
    "about",
  ])("reads %s as no address on this site", address => {
    expect(comparableAddress(address)).toBeUndefined();
  });
});

describe("a link's mark", () => {
  it("is current for the drawn entry, whatever its address", () => {
    expect(
      markOf({ picksThisPage: true, href: undefined, own: undefined })
    ).toBe("current");
  });

  it("is current for the page's own address, area for one it sits under", () => {
    const own = "/blog/hello";
    expect(markOf({ picksThisPage: false, href: "/blog/hello/", own })).toBe(
      "current"
    );
    expect(markOf({ picksThisPage: false, href: "/blog", own })).toBe("area");
    expect(markOf({ picksThisPage: false, href: "/blo", own })).toBeUndefined();
    expect(markOf({ picksThisPage: false, href: "/", own })).toBeUndefined();
  });

  it("is nothing where the page's own address is not known", () => {
    expect(
      markOf({ picksThisPage: false, href: "/blog", own: undefined })
    ).toBeUndefined();
  });

  it("marks a dropdown's top as the area while a sub-link is marked", () => {
    expect(topMarkOf(undefined, [undefined, "current"])).toBe("area");
    expect(topMarkOf(undefined, ["area"])).toBe("area");
    expect(topMarkOf("current", ["area"])).toBe("current");
    expect(topMarkOf(undefined, [undefined])).toBeUndefined();
  });
});
