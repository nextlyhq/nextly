/**
 * Files that imported before a looser reading of names, string colors and
 * groups still import exactly as they did: a file this site exported, and a
 * Figma export whose colors sit under `color.`. Each read is held to the
 * reading recorded in fixtures/read-before, byte for byte, issues included.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { dtcgToTokens, tokensToDtcg } from "./dtcg";
import { modeFilesToTokens } from "./dtcg-modes";
import type { SiteTokenSet } from "./site-tokens";

/** A kit as a site holds one: grouped and ungrouped colors, and the rest. */
const kit: SiteTokenSet = {
  tokens: [
    {
      id: "c-brand",
      name: "color.brand",
      label: "Brand blue",
      kind: "color",
      group: "Brand",
      values: { light: "#1e40af", dark: "#93c5fd" },
    },
    {
      name: "color.brand-soft",
      kind: "color",
      group: "Brand",
      values: { light: "rgb(30 64 175 / 0.5)" },
    },
    { name: "color.ink", kind: "color", values: { light: "#0b1320" } },
    {
      name: "color.highlight",
      label: "Highlight",
      kind: "color",
      values: { light: "#FDE68A" },
    },
    { name: "space.gutter", kind: "dimension", values: { light: "24px" } },
    {
      name: "radius.card",
      label: "Card radius",
      kind: "dimension",
      values: { light: "12px" },
    },
  ],
  order: ["c-brand", "color.brand-soft", "color.ink", "color.highlight"],
};

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")
  ) as unknown;

/** What a read keeps: its variables and every line it said. */
function kept(read: {
  tokens: unknown;
  issues: readonly { message: string }[];
}): string {
  return `${JSON.stringify(
    { tokens: read.tokens, issues: read.issues.map(line => line.message) },
    null,
    2
  )}\n`;
}

describe("files that imported before import the same way", () => {
  it("reads this site's own export as before", async () => {
    const file = JSON.parse(
      JSON.stringify(tokensToDtcg(kit).document)
    ) as unknown;
    await expect(kept(dtcgToTokens(file))).toMatchFileSnapshot(
      "./fixtures/read-before/own-export.json"
    );
  });

  it("reads a Figma export, colors under color., as before", async () => {
    await expect(
      kept(dtcgToTokens(fixture("figma-Light.tokens.json")))
    ).toMatchFileSnapshot("./fixtures/read-before/figma-light.json");
  });

  it("reads Figma's light and dark files together as before", async () => {
    await expect(
      kept(
        modeFilesToTokens([
          {
            name: "Light.tokens.json",
            document: fixture("figma-Light.tokens.json"),
          },
          {
            name: "Dark.tokens.json",
            document: fixture("figma-Dark.tokens.json"),
          },
        ])
      )
    ).toMatchFileSnapshot("./fixtures/read-before/figma-modes.json");
  });
});
