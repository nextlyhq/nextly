/**
 * What nextly relies on in the packages the Markdown parser is made of, beyond
 * what they promise. They are bundled at exact versions, so a new one comes in
 * by a change here, and this is what that change has to pass.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Construct, Resolver } from "micromark-util-types";
import { describe, expect, it } from "vitest";

import { CELL_TOKEN } from "../rich-text-from-markdown-parse";
import { fromMarkdown, gfmTable } from "../rich-text-from-markdown-parser";

const LOOK =
  "The bound on table cells hooks into micromark-extension-gfm-table, which has changed. Look at `boundedCells` in rich-text-from-markdown-parse.ts: it wraps the table construct's `resolveAll` and counts its `tableCellDivider` tokens, before the step whose time grows with the square of the cells.";

/** The table's constructs, as `boundedCells` finds them. */
const constructsOf = (table: ReturnType<typeof gfmTable>): Construct[] =>
  Object.values(table.flow ?? {}).flat() as Construct[];

describe("the table extension", () => {
  it("has one construct with a `resolveAll`, which the bound on cells wraps", () => {
    const constructs = constructsOf(gfmTable());
    expect(constructs, LOOK).toHaveLength(1);
    expect(typeof constructs[0]?.resolveAll, LOOK).toBe("function");
  });

  it("makes a new construct each time, so that wrapping one changes no other", () => {
    expect(constructsOf(gfmTable())[0], LOOK).not.toBe(
      constructsOf(gfmTable())[0]
    );
  });

  it("gives `resolveAll` a divider for each side of each cell, by the name that is counted", () => {
    const dividersIn = (markdown: string): number => {
      const table = gfmTable();
      const [construct] = constructsOf(table);
      const resolve = construct?.resolveAll;
      let dividers = 0;
      if (construct && resolve) {
        const counting: Resolver = (events, context) => {
          dividers = events.filter(
            ([event, token]) => event === "enter" && token.type === CELL_TOKEN
          ).length;
          return resolve(events, context);
        };
        construct.resolveAll = counting;
      }
      fromMarkdown(markdown, { extensions: [table] });
      return dividers;
    };
    const rows = (count: number): string =>
      `|a|b|\n|-|-|\n${"|c|d|\n".repeat(count)}`;
    expect(dividersIn(rows(1)), LOOK).toBeGreaterThan(0);
    expect(dividersIn(rows(11)) - dividersIn(rows(1)), LOOK).toBe(30);
  });
});

describe("the parser's packages", () => {
  const read = (path: string): string =>
    readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  const manifest = JSON.parse(read("../../../../package.json")) as Record<
    string,
    Record<string, string> | undefined
  >;
  const packages = [
    ...read("../rich-text-from-markdown-parser.ts").matchAll(
      /^export .* from "([^"]+)";$/gm
    ),
  ].map(([, name]) => name ?? "");

  it("are installed by no site, and bundled at one exact version", () => {
    expect(packages).toHaveLength(9);
    for (const name of packages) {
      expect(manifest.dependencies, name).not.toHaveProperty([name]);
      expect(manifest.devDependencies?.[name], name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});
