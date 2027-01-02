/**
 * A value in a printed command stands as one word in the shells of the system
 * the command is printed on. On macOS and Linux a real shell reads it back.
 */
import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { placeholderNote, shellWord } from "../shell-word";

const VALUES = [
  "@acme/seo@1.0.0",
  "^1 || ^2",
  "/home/sam/my site",
  "it's",
  'a "b"',
  "$HOME `id` \\ !",
  "a,b",
  "100%",
  "",
];

describe("on macOS and Linux", () => {
  it.runIf(process.platform !== "win32").each(VALUES)(
    "%j is read back by the shell as it was",
    value => {
      expect(
        execFileSync(
          "/bin/sh",
          ["-c", `printf %s ${shellWord(value, "value", "linux")}`],
          { encoding: "utf8" }
        )
      ).toBe(value);
    }
  );

  it("leaves a word no shell reads apart as it is", () => {
    expect(shellWord("@acme/seo@1.0.0", "plugin", "linux")).toBe(
      "@acme/seo@1.0.0"
    );
    expect(shellWord("/srv/site", "folder", "darwin")).toBe("/srv/site");
  });
});

describe("on Windows", () => {
  it.each([
    ["@acme/seo@1.0.0", "@acme/seo@1.0.0"],
    ["C:\\Users\\Sam\\site", '"C:\\Users\\Sam\\site"'],
    ["C:\\my sites\\", '"C:\\my sites\\\\"'],
    ["^1 || ^2", '"^1 || ^2"'],
    ["it's", '"it\'s"'],
    // PowerShell reads a bare comma as a list.
    ["a,b", '"a,b"'],
    ["", '""'],
  ])("%j is printed as %s", (value, printed) => {
    expect(shellWord(value, "value", "win32")).toBe(printed);
  });
});

describe("a value a shell could act on", () => {
  it.each([
    "$(echo x)",
    "`echo x`",
    "%PATH%",
    "wow!",
    'a "b"',
    // PowerShell ends a quoted word at these too.
    "a \u201cb\u201d",
    "one\ntwo",
    "\u001b[2J",
  ])("%j is a placeholder on Windows", value => {
    expect(shellWord(value, "folder", "win32")).toBe("<folder>");
  });

  it.each(["one\ntwo", "one\r", "\u001b[2J"])(
    "%j is a placeholder on macOS and Linux, whose quotes hold the rest",
    value => {
      expect(shellWord(value, "folder", "linux")).toBe("<folder>");
    }
  );

  it("is said to be put in by hand, in a line that holds a placeholder alone", () => {
    expect(placeholderNote("nextly plugins add x --cwd <folder> --yes")).toBe(
      " Put your own value in place of <folder>: it holds a character a shell could act on, so it is not printed."
    );
    expect(placeholderNote("nextly plugins add 'x@>=1.0.0 <2.0.0' --yes")).toBe(
      ""
    );
  });
});
