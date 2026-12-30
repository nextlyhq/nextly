/** Text from outside made safe to show beside the site's own words. */
import { describe, expect, it } from "vitest";

import { shownText } from "../shown-text";

describe("text from outside, as it is shown", () => {
  it.each([
    ["a direction override", "Ada\u202E moc.live", "Ada moc.live"],
    ["a line break", "Ada's\nMacBook", "Ada's MacBook"],
    ["a control character", "Ada\u0007\u001b[31m", "Ada[31m"],
    ["a zero-width space", "Cla\u200Bude", "Claude"],
    ["a line separator", "one\u2028two", "one two"],
    ["a letter and its accent apart", "Jose\u0301", "José"],
  ])("takes out %s", (_name, raw, shown) => {
    expect(shownText(raw, 40)).toBe(shown);
  });

  it("keeps a whole emoji, and the marks a written language puts on a letter", () => {
    expect(shownText("👩🏽‍💻 ❤️", 40)).toBe("👩🏽‍💻 ❤️");
    expect(shownText("လျှော့", 40)).toBe("လျှော့");
  });

  it("cuts a tower of marks and a long name, saying it was cut", () => {
    expect([...(shownText(`a${"\u0317".repeat(40)}`, 40) ?? "")]).toHaveLength(
      7
    );
    expect(shownText("abcdefgh", 5)).toBe("abcd…");
    expect(shownText("abcde", 5)).toBe("abcde");
    // By characters, so no half of one is left at the cut.
    expect(shownText("😀😀😀", 2)).toBe("😀…");
  });

  it.each([null, undefined, "", " \n ", "\u200B\u2800", "...\u0301"])(
    "answers null for %j, which would look blank",
    raw => {
      expect(shownText(raw, 40)).toBeNull();
    }
  );
});
