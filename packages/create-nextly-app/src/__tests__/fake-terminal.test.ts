/**
 * The fake terminal the prompt-flow tests read the screen from. Its screen is
 * only as good as its handling of each escape code, so every code it applies
 * is checked here, including ones the flow's own tests may never send.
 */
import { describe, expect, it } from "vitest";

import { terminal } from "./clack-recorder";

/** The screen after writing each chunk in turn. */
function screenAfter(...chunks: string[]): string {
  const term = terminal();
  for (const chunk of chunks) term.output.write(chunk);
  return term.screen();
}

describe("the fake terminal", () => {
  it("writes text, returns to the line's start on \\r and moves down on \\n", () => {
    expect(screenAfter("abc\rX")).toBe("Xbc");
    expect(screenAfter("one\ntwo")).toBe("one\ntwo");
  });

  it("moves the cursor up, down, back, forward and to a column", () => {
    expect(screenAfter("one\ntwo", "\x1b[1A\x1b[2DX")).toBe("oXe\ntwo");
    expect(screenAfter("a\x1b[2Bb")).toBe("a\n\n b");
    expect(screenAfter("\x1b[3Cx")).toBe("   x");
    expect(screenAfter("abc\x1b[3Gx")).toBe("abx");
    // A count left out is 1; the cursor stops at the top and the left edge.
    expect(screenAfter("ab\x1b[DX")).toBe("aX");
    expect(screenAfter("ab\x1b[5A\x1b[9DX")).toBe("Xb");
  });

  it("erases to the line's end, from its start, or all of it", () => {
    expect(screenAfter("abcdef\x1b[3D\x1b[K")).toBe("abc");
    expect(screenAfter("abcdef\x1b[3D\x1b[0K")).toBe("abc");
    expect(screenAfter("abcdef\x1b[3D\x1b[1K")).toBe("    ef");
    expect(screenAfter("abcdef\x1b[3D\x1b[2K")).toBe("");
  });

  it("erases the rest of the screen from the cursor", () => {
    // From "three"'s end: up one row, back four, to "two"'s second column.
    expect(screenAfter("one\ntwo\nthree", "\x1b[1A\x1b[4D\x1b[J")).toBe(
      "one\nt"
    );
  });

  it("leaves the screen alone for colour, the cursor's visibility and other codes", () => {
    expect(screenAfter("\x1b[32mgo\x1b[39m\x1b[?25l\x1b[?25h")).toBe("go");
    expect(screenAfter("a\x1b[5Sb")).toBe("ab");
    expect(screenAfter("a\x1bb")).toBe("ab");
  });
});
