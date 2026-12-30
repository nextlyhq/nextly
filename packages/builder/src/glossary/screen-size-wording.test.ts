/**
 * A screen size is described one way on every surface that names one: its
 * name, then the widths it styles, "Desktop · 1025px and wider" and "Tablet
 * · up to 1024px", from `describeScreenSize`. This searches the shipped
 * source of the builder and the Page Builder plugin for the other ways it was
 * said (Settings' "from 1025 pixels", the editor's "the base, always
 * applies", the device buttons' "1280px · styles for 1025px and wider"), and
 * for screen-size words on the container width editor, so none comes back.
 *
 * Read as text, comments aside, so a wording assembled in a template is
 * found as written.
 *
 * @module glossary/screen-size-wording.test
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = join(HERE, "..", "..", "..");
const SEARCHED = [
  join(PACKAGES, "builder", "src"),
  join(PACKAGES, "plugin-page-builder", "src"),
];

/** Shipped source only: tests, declarations and fixtures say what they like. */
const NOT_SHIPPED = /\.(?:test|spec|test-d|stories)\.[jt]sx?$|\.d\.ts$/;

/** A file's path under `packages/`, written with `/` on Windows too. */
const named = (file: string) => relative(PACKAGES, file).split(sep).join("/");

function sourceFiles(at: string): string[] {
  return readdirSync(at).flatMap(name => {
    const path = join(at, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(path);
    }
    return /\.[jt]sx?$/.test(name) && !NOT_SHIPPED.test(name) ? [path] : [];
  });
}

/** A file's lines that are not comments, numbered as the file numbers them. */
function codeLines(path: string): { line: number; text: string }[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((text, index) => ({ line: index + 1, text }))
    .filter(({ text }) => !/^\s*(?:\*|\/\/|\/\*|\{\/\*)/.test(text));
}

/** The other ways a screen size's range was said, and the editor's mix-ups. */
const RETIRED: readonly [string, RegExp][] = [
  ["a range in pixels", /\b(?:from|up to) \$\{[^}]*\} pixels\b/],
  ["styles for", /\bstyles for \$\{|· styles for\b/],
  ["the base, always applies", /\balways applies\b/],
  ["each applies at that width", /\bEach applies at that width\b/],
  ["a count of sizes left", /\bYou can add up to \$\{/],
  ["screen sizes for fluid text", /\bScreen sizes for fluid text\b/],
  ["a container width's add button", /\bAdd a container width\b/],
  ["a label asked of a screen size", /\bGive this screen size a label\b/],
];

describe("the screen size wording", () => {
  it("searches the shipped source it means to", () => {
    const files = SEARCHED.flatMap(sourceFiles).map(named);
    expect(files).toEqual(
      expect.arrayContaining([
        "builder/src/shell/breakpoint-switcher.tsx",
        "builder/src/shell/breakpoint-editor.tsx",
        "builder/src/shell/breakpoint-manager.tsx",
        "plugin-page-builder/src/admin/editor/site-settings/settings-site.tsx",
      ])
    );
    expect(files.filter(file => NOT_SHIPPED.test(file))).toEqual([]);
  });

  it("says none of the ways a screen size's range was said before", () => {
    const found = SEARCHED.flatMap(sourceFiles).flatMap(file =>
      codeLines(file).flatMap(({ line, text }) =>
        RETIRED.filter(([, pattern]) => pattern.test(text)).map(
          ([name]) => `${named(file)}:${String(line)} ${name}`
        )
      )
    );
    expect(found).toEqual([]);
  });
});
