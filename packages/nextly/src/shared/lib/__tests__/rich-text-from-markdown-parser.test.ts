/**
 * What nextly relies on in the packages the Markdown parser is made of, beyond
 * what they promise. They are bundled at exact versions, so a new one comes in
 * by a change here, and this is what that change has to pass.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import type { Construct, Effects, Resolver } from "micromark-util-types";
import { describe, expect, it } from "vitest";

import { readRichTextMarkdown } from "../rich-text-from-markdown";
import { CELL_TOKEN } from "../rich-text-from-markdown-parse";
import {
  fromMarkdown,
  gfmAutolinkLiteral,
  gfmTable,
} from "../rich-text-from-markdown-parser";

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

describe("the extension for bare addresses", () => {
  const LOOK =
    "The reader remembers an open bracket for micromark-extension-gfm-autolink-literal, which has changed. Look at `boundedAddresses` in rich-text-from-markdown-parse.ts: it reads the marks `_balanced` and `_gfmAutolinkLiteralWalkedInto`, which say whether a bracket is open and how far back that was looked for.";

  /** The marks on the tokens of the paragraph `markdown`, at the `$` it ends in. */
  const marksIn = (markdown: string) => {
    const marks = { walked: 0, open: 0, balanced: 0 };
    const last: Construct = {
      tokenize(_effects, _ok, nok) {
        for (const [event, token] of this.events) {
          if (event !== "enter") continue;
          if (token._gfmAutolinkLiteralWalkedInto === true) marks.walked += 1;
          if (token.type !== "labelLink" && token.type !== "labelImage") {
            continue;
          }
          if (token._balanced === undefined) marks.open += 1;
          if (token._balanced === true) marks.balanced += 1;
        }
        return nok;
      },
    };
    fromMarkdown(markdown, {
      extensions: [
        gfmAutolinkLiteral(),
        { text: { ["$".charCodeAt(0)]: last } },
      ],
    });
    return marks;
  };
  const linksIn = async (markdown: string): Promise<boolean> => {
    const reading = await readRichTextMarkdown(markdown);
    return JSON.stringify(reading).includes('"type":"autolink"');
  };

  it("marks how far back it looked, where no bracket is open", async () => {
    const { walked, ...brackets } = marksIn("a www.b.c d $");
    expect(walked, LOOK).toBeGreaterThan(0);
    expect(brackets, LOOK).toEqual({ open: 0, balanced: 0 });
    expect(await linksIn("a www.b.c d"), LOOK).toBe(true);
  });

  it.each(["[a www.b.c d", "![a www.b.c d"])(
    "leaves an open bracket unmarked, and links nothing after it: %s",
    async markdown => {
      expect(marksIn(`${markdown} $`), LOOK).toEqual({
        walked: 0,
        open: 1,
        balanced: 0,
      });
      expect(await linksIn(markdown), LOOK).toBe(false);
    }
  );

  it.each(["[a] www.b.c d", "![a] www.b.c d"])(
    "marks a bracket that is closed, and links what comes after it: %s",
    async markdown => {
      const { walked, ...brackets } = marksIn(`${markdown} $`);
      expect(walked, LOOK).toBeGreaterThan(0);
      expect(brackets, LOOK).toEqual({ open: 0, balanced: 1 });
      expect(await linksIn(markdown), LOOK).toBe(true);
    }
  );
});

describe("the parser's steps", () => {
  const LOOK =
    "The bound on steps counts in the parser's `effects`, which has changed. Look at `boundedSteps` in rich-text-from-markdown-parse.ts: it wraps `consume`, `enter`, `attempt` and `check` where a tokenizer first asks the construct under `null`.";

  it("are taken on `effects`, by the constructs that come after the one that counts", () => {
    const steps = { consume: 0, enter: 0, attempt: 0, check: 0 };
    const counted = new Set<Effects>();
    const counting: Construct = {
      tokenize(effects, _ok, nok) {
        if (counted.has(effects)) return nok;
        counted.add(effects);
        for (const name of ["consume", "enter", "attempt", "check"] as const) {
          const step = effects[name] as (...args: unknown[]) => unknown;
          Object.assign(effects, {
            [name]: (...args: unknown[]) => {
              steps[name] += 1;
              return step(...args);
            },
          });
        }
        return nok;
      },
    };
    fromMarkdown("a `b [c](d) http://e.f/g_h.", {
      extensions: [gfmAutolinkLiteral(), { text: { null: counting } }],
    });
    expect(counted.size, LOOK).toBe(1);
    for (const [name, count] of Object.entries(steps)) {
      expect(count, `${name}: ${LOOK}`).toBeGreaterThan(0);
    }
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
