/**
 * What is said of a block's settings before a page is saved: a value the setting doesn't take is a
 * warning with its block and place, and what the site's own blocks come with is never one.
 *
 * What separates it from a plausible broken one: one that looks at names alone calls a heading of the
 * level "h99" right; one stricter than the blocks are warns of what the editor itself writes; and one
 * that doesn't look at what is stored warns of a value nobody changed.
 */
import {
  createBlockRegistry,
  type AnyBlockDefinition,
  type BlockDocument,
} from "@nextlyhq/blocks-engine";
import { coreBlocks } from "@nextlyhq/blocks-react/blocks";
import { describe, expect, it } from "vitest";

import type { Definition } from "../plugin-definition/state";

import { settingWarnings } from "./judge";

const blocks = createBlockRegistry();
blocks.register(coreBlocks as unknown as AnyBlockDefinition[], {
  source: "core",
});
const def = { blocks } as unknown as Definition;

const page = (type: string, props: Record<string, unknown>): BlockDocument => ({
  formatVersion: 1,
  kind: "page",
  nodes: [{ id: "a", type, version: 1, props }],
});

const told = (
  props: Record<string, unknown>,
  stored?: Record<string, unknown>,
  type = "core/heading"
) =>
  settingWarnings(
    page(type, props),
    stored && page(type, stored),
    def
  ).map(({ path, code }) => [path, code]);

const WRONG = "WRONG_SETTING";

describe("what is said of a block's settings", () => {
  it("names a value the setting doesn't take", () => {
    expect(told({ level: "h99" })).toEqual([["blocks[a].props.level", WRONG]]);
    expect(told({ text: 5 })).toEqual([["blocks[a].props.text", WRONG]]);
    expect(told({ text: { words: "x" } })).toEqual([
      ["blocks[a].props.text", WRONG],
    ]);
    expect(told({ tocExclude: "yes" })).toEqual([
      ["blocks[a].props.tocExclude", WRONG],
    ]);
    expect(told({ href: 7 })).toEqual([["blocks[a].props.href", WRONG]]);
    expect(told({ colour: "red" })).toEqual([
      ["blocks[a].props.colour", "UNKNOWN_SETTING"],
    ]);
    const [warning] = settingWarnings(
      page("core/heading", { level: "h99" }),
      undefined,
      def
    );
    expect(warning).toMatchObject({ block: "a", severity: "warning" });
    expect(warning?.message).toContain("h1, h2, h3");
  });

  it("says nothing of a value it takes, of none, or of one the page has already", () => {
    expect(told({ text: "Menu", level: "h1", tocExclude: true })).toEqual([]);
    expect(told({ text: "", level: null, href: undefined })).toEqual([]);
    expect(told({ level: "h99" }, { level: "h99" })).toEqual([]);
    expect(told({ level: "h98" }, { level: "h99" })).toHaveLength(1);
  });

  it("says nothing of what the site's own blocks come with", () => {
    let looked = 0;
    for (const { name, defaultProps, example } of coreBlocks) {
      for (const props of [defaultProps ?? {}, example.props]) {
        looked += Object.keys(props).length;
        expect(
          told({ ...props } as Record<string, unknown>, undefined, name),
          name
        ).toEqual([]);
      }
    }
    expect(looked).toBeGreaterThan(20);
  });
});
