/**
 * The variables a document's WORDS use. A site colour on a run of rich text
 * counts as a use of that colour, wherever the passage sits in a block's
 * props, and a string that only looks like one does not.
 */
import { describe, expect, it } from "vitest";

import type { BlockNode } from "../document";
import { DEFAULT_LIMITS } from "../limits";

import { documentTokenUsage } from "./document-token-usage";

const run = (style: string) => ({
  type: "text",
  text: "word",
  format: 0,
  style,
});

const passage = (...children: unknown[]) => ({
  root: { type: "root", children: [{ type: "paragraph", children }] },
});

const block = (
  id: string,
  props: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): BlockNode =>
  ({ id, type: "core/text", version: 2, props, ...extra }) as BlockNode;

const usageOf = (...nodes: BlockNode[]) =>
  documentTokenUsage({ formatVersion: 1, kind: "page", nodes }, DEFAULT_LIMITS);

describe("a document's use of variables, in its words", () => {
  it("counts a text colour and a highlight, once for each block", () => {
    const usage = usageOf(
      block("a", {
        text: passage(
          run("color: site-color(color.brand)"),
          run(
            "color: site-color(color.brand); background-color: site-color(sun)"
          )
        ),
      }),
      block("b", { text: passage(run("color: site-color(color.brand)")) })
    );
    expect(usage.ids).toEqual(["color.brand", "sun"]);
    expect(usage.blocks.get("color.brand")).toBe(2);
    expect(usage.blocks.get("sun")).toBe(1);
    expect(usage.complete).toBe(true);
  });

  it("counts a block once for a colour its style and its words both use", () => {
    const usage = usageOf(
      block(
        "a",
        { text: passage(run("color: site-color(color.brand)")) },
        { styles: { base: { base: { color: { $token: "color.brand" } } } } }
      )
    );
    expect(usage.blocks.get("color.brand")).toBe(1);
  });

  it("reads words inside a link, and a passage held deeper in the props", () => {
    const usage = usageOf(
      block("a", {
        text: passage({
          type: "link",
          url: "/",
          children: [run("color: site-color(inside-link)")],
        }),
        items: [{ body: passage(run("color: site-color(in-a-list)")) }],
      })
    );
    expect(usage.ids).toEqual(["in-a-list", "inside-link"]);
  });

  it("reads the settings beside one named root", () => {
    const usage = usageOf(
      block("a", {
        overrides: {
          root: { type: "root", children: [] },
          words: passage(run("color: site-color(beside)")),
        },
      })
    );
    expect(usage.ids).toEqual(["beside"]);
  });

  it("counts the words a binding falls back to", () => {
    const usage = usageOf(
      block(
        "a",
        {},
        {
          bindings: {
            text: {
              source: "entry",
              path: "body",
              fallback: passage(run("color: site-color(fallback)")),
            },
          },
        }
      )
    );
    expect(usage.blocks.get("fallback")).toBe(1);
  });

  it("names a colour only a component's variant gives words, as no block's own", () => {
    const usage = documentTokenUsage(
      {
        formatVersion: 1,
        kind: "component",
        nodes: [block("a", { text: passage(run("")) })],
        variants: {
          loud: {
            overrides: { words: passage(run("color: site-color(loud)")) },
          },
        },
      },
      DEFAULT_LIMITS
    );
    expect(usage.ids).toEqual(["loud"]);
    expect(usage.blocks.size).toBe(0);
  });

  it("reads no reference out of a plain string", () => {
    const usage = usageOf(
      block("a", {
        text: "color: site-color(typed)",
        style: "color: site-color(typed)",
        nested: { type: "text", style: "color: site-color(typed)" },
      })
    );
    expect(usage.ids).toEqual([]);
  });

  it("counts a colour the words fall back to when the one written over it is none", () => {
    const usage = usageOf(
      block("a", {
        text: passage(run("color: site-color(under); color: no-such-colour")),
      })
    );
    expect(usage.ids).toEqual(["under"]);
  });

  it("does not count a value that is not exactly one reference, or another property's", () => {
    const usage = usageOf(
      block("a", {
        text: passage(
          run("color: site-color(a) red"),
          run("font-family: site-color(b)")
        ),
      })
    );
    expect(usage.ids).toEqual([]);
  });
});
