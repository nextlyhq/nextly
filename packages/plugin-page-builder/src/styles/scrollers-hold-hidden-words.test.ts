/**
 * Every part of the editor that scrolls holds what its rows hide.
 *
 * Words for a screen reader alone, and the native inputs behind some
 * controls, are absolute boxes. Inside a scroller with no position they are
 * placed in whatever is positioned around it, which grows as tall as the
 * scrolled list: bringing one of those rows into view then scrolled the
 * editor's own frame, and its top bar went off the screen.
 *
 * Asserted over the source of both packages' sheets: jsdom applies none.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parse, walk, generate } from "css-tree";
import { describe, expect, it } from "vitest";

const STYLES = dirname(fileURLToPath(import.meta.url));
const FOLDERS = [
  STYLES,
  join(STYLES, "editor"),
  resolve(STYLES, "../../../builder/src/styles"),
];

/** The positions that make an element hold the absolute boxes inside it. */
const HOLDS = new Set(["relative", "absolute", "fixed", "sticky"]);

/** Each rule that scrolls down its content, and whether it is positioned. */
function scrollers(css: string): { rule: string; positioned: boolean }[] {
  const found: { rule: string; positioned: boolean }[] = [];
  walk(parse(css), node => {
    if (node.type !== "Rule") return;
    const declared = new Map<string, string>();
    for (const each of node.block.children) {
      if (each.type === "Declaration") {
        declared.set(each.property, generate(each.value));
      }
    }
    const scrolls = ["overflow", "overflow-y", "overflow-block"].some(name =>
      /\b(auto|scroll)$/.test(declared.get(name) ?? "")
    );
    if (scrolls) {
      found.push({
        rule: generate(node.prelude),
        positioned: HOLDS.has(declared.get("position") ?? "static"),
      });
    }
  });
  return found;
}

describe("a part of the editor that scrolls", () => {
  const all = FOLDERS.flatMap(folder =>
    readdirSync(folder)
      .filter(file => file.endsWith(".css"))
      .flatMap(file => scrollers(readFileSync(join(folder, file), "utf8")))
  );

  it("is found in the sheets", () => {
    expect(all.length).toBeGreaterThan(20);
  });

  it("is told from one with no position, or with one that holds nothing", () => {
    const read = (position: string) =>
      scrollers(`.list{${position}overflow-y:auto}`)[0]?.positioned;
    expect(read("position:relative;")).toBe(true);
    expect(read("position:sticky;")).toBe(true);
    expect(read("position:static;")).toBe(false);
    expect(read("")).toBe(false);
  });

  it("is positioned, so the words its rows hide scroll with them", () => {
    expect(
      all
        // A text field holds no elements.
        .filter(({ rule }) => !rule.includes("textarea"))
        .filter(({ positioned }) => !positioned)
        .map(({ rule }) => rule)
    ).toEqual([]);
  });
});
