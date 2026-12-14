import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { chromeStylesheetSource } from "../../styles/chrome-stylesheet";

import { GRID_COLUMNS } from "./insert-panel-tiles";

/**
 * How the Add panel's tiles look, asserted against the sheet that draws them.
 *
 * jsdom lays nothing out and applies no stylesheet, so whether a tile is a
 * row, where its name breaks and how a refused one reads are the sheet's
 * declarations. The plausible broken sheets are the ones these replace: a
 * column tile with its mark above the name, a name that breaks inside a word
 * (`overflow-wrap: anywhere`), and a refused tile whose name is greyed down
 * to the faint text it was.
 *
 * @module insert-tiles-look.test
 */
const SHEET = chromeStylesheetSource(url =>
  readFileSync(fileURLToPath(url), "utf8")
).replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of the one rule whose whole selector is `selector`. */
function rule(selector: string): string {
  for (const match of SHEET.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const found = (match[1] ?? "").replace(/\s+/g, " ").trim();
    if (found === selector) return match[2] ?? "";
  }
  throw new Error(`no rule for ${selector}`);
}

describe("the Add panel's tiles", () => {
  it("sit two across", () => {
    expect(GRID_COLUMNS).toBe(2);
  });

  it("draw a block's mark to the left of its name", () => {
    // Only a tile with a mark: a saved section's picture stays above its name.
    const tile = rule(".nx-insert-panel [cmdk-item]:has(> .nx-block-icon)");
    expect(tile).toMatch(/flex-direction:\s*row/);
    expect(tile).toMatch(/text-align:\s*start/);
  });

  it("set the mark in a soft square of the accent", () => {
    const mark = rule(".nx-insert-panel [cmdk-item] > .nx-block-icon");
    expect(mark).toMatch(/width:\s*1\.375rem/);
    expect(mark).toMatch(/height:\s*1\.375rem/);
    expect(mark).toMatch(/border-radius:/);
    expect(mark).toMatch(/background:\s*color-mix\([^;]*var\(--nx-primary\)/);
  });

  it("break a name only between its words, unless one word alone is wider than the tile", () => {
    const label = rule(".nx-insert-panel__label");
    // `break-word` breaks a word only when it cannot fit on a line of its
    // own, so a plugin's "CollectionLoop" stays inside its tile while every
    // name that fits keeps its words whole; `break-all` breaks every word.
    expect(label).not.toMatch(/overflow-wrap:\s*anywhere/);
    expect(label).not.toMatch(/word-break:\s*break-all/);
    expect(label).toMatch(/overflow-wrap:\s*break-word/);
    // Capped at its tile, so a word broken there breaks inside the tile: a
    // centred label in a picture tile would otherwise grow to its longest
    // word and spill out on both sides.
    expect(label).toMatch(/max-width:\s*100%/);
  });

  it("keep a refused tile's name at text contrast, greying its mark and border", () => {
    const refused = rule('.nx-insert-panel [cmdk-item][data-refused="true"]');
    expect(refused).toMatch(/color:\s*var\(--nx-foreground\)/);
    expect(refused).toMatch(/border-style:\s*dashed/);
    const mark = rule(
      '.nx-insert-panel [cmdk-item][data-refused="true"] > .nx-block-icon'
    );
    // A gray tint of its own, apart from the muted surface the refused tile
    // takes on hover, so the square stays drawn under the pointer.
    expect(mark).toMatch(
      /background:\s*color-mix\([^;]*var\(--nx-muted-foreground\)/
    );
    expect(mark).not.toMatch(/background:\s*var\(--nx-muted\)/);
    expect(mark).toMatch(/color:\s*var\(--nx-muted-foreground\)/);
  });

  it("keep a group's heading pinned over its tiles while they scroll", () => {
    const heading = rule(".nx-insert-panel [cmdk-group] [cmdk-group-heading]");
    expect(heading).toMatch(/position:\s*sticky/);
    expect(heading).toMatch(/top:\s*0/);
    // Opaque, on the panel's own surface, so the tiles pass under it unseen.
    expect(heading).toMatch(/background:\s*var\(--nx-builder-panel\)/);
    // Written as it is ("Text & lists"): the shared command group shouts its
    // headings, so the panel's says so outright.
    expect(heading).toMatch(/text-transform:\s*none/);
    expect(heading).toMatch(/letter-spacing:\s*normal/);
  });

  it("set the search in a bordered box with a focus ring", () => {
    const box = rule(".nx-insert-panel__search [cmdk-input-wrapper]");
    expect(box).toMatch(/border:\s*1px solid var\(--nx-builder-border\)/);
    expect(box).toMatch(/border-radius:/);
    const focused = rule(
      ".nx-insert-panel__search [cmdk-input-wrapper]:focus-within"
    );
    expect(focused).toMatch(/border-color:\s*var\(--nx-ring\)/);
    expect(focused).toMatch(/box-shadow:/);
  });

  it("draw saved sections as preview cards, one across in a narrow panel and two in a wider one", () => {
    // A group holding a tile with a picture lays out cards; the panel marks
    // such a tile (`data-insert-tile="picture"`, its own test).
    const cards = rule('[cmdk-group-items]:has([data-insert-tile="picture"])');
    // As many as fit at a card's least width: one in the narrowest panel,
    // two at its default, each wider than a block's tile can be.
    expect(cards).toMatch(
      /grid-template-columns:\s*repeat\(auto-fill, minmax\(8\.5rem, 1fr\)\)/
    );
    const card = rule('.nx-insert-panel [data-insert-tile="picture"]');
    expect(card).toMatch(/align-items:\s*stretch/);
    // The card's name at the editor's body size, its token rather than a
    // size of its own.
    // Under the card's name and mark, which sit together.
    const name = rule('[data-insert-tile="picture"] .nx-insert-panel__label');
    expect(name).toMatch(/font-size:\s*var\(--nx-builder-font-size\)/);
  });

  it("mark a linked thing in the component colour and a copy in the muted one, and a card's on its picture", () => {
    const mark = rule(".nx-reuse-mark");
    expect(mark).toMatch(/color:\s*var\(--nx-muted-foreground\)/);
    expect(mark).toMatch(/background:\s*var\(--nx-muted\)/);
    // Never the heading's capitals, wherever it sits.
    expect(mark).toMatch(/text-transform:\s*none/);
    const linked = rule('.nx-reuse-mark[data-family="linked"]');
    expect(linked).toMatch(/color:\s*var\(--nx-builder-component\)/);
    expect(linked).toMatch(/var\(--nx-builder-component\) 12%/);
    // Under a component's name, which keeps the tile's width.
    expect(rule(".nx-insert-panel__named")).toMatch(/display:\s*grid/);
    // On the corner of a saved section's picture.
    const onPicture = rule(
      '[data-insert-tile="picture"] > .nx-insert-panel__named .nx-reuse-mark'
    );
    expect(onPicture).toMatch(/position:\s*absolute/);
    // Its icon at its own size, over a menu item's icon size.
    const icon = rule(".nx-reuse-mark svg");
    expect(icon).toMatch(/width:\s*0\.6875rem/);
    expect(icon).toMatch(/height:\s*0\.6875rem/);
    // In a heading, the name keeps its ellipsis beside the mark, and the
    // mark the heading's own line.
    const name = rule(".nx-insert-panel__heading-text");
    expect(name).toMatch(/text-overflow:\s*ellipsis/);
    expect(name).toMatch(/min-width:\s*0/);
    expect(rule(".nx-insert-panel__heading .nx-reuse-mark")).toMatch(
      /height:\s*1rem/
    );
  });

  it("keep a pinned heading to one line, inside the clearance a reached tile keeps from it", () => {
    // A plugin names its own groups, and a long name wrapping in the narrow
    // panel would stand taller than the clearance, so a tile the arrows
    // reach would scroll in under the heading's lower line.
    const heading = rule(".nx-insert-panel [cmdk-group] [cmdk-group-heading]");
    expect(heading).toMatch(/white-space:\s*nowrap/);
    expect(heading).toMatch(/overflow:\s*hidden/);
    expect(heading).toMatch(/text-overflow:\s*ellipsis/);
    // Its one line and its padding fit within the list's scroll clearance.
    const rem = (value: string | undefined): number => {
      const token = /^var\((--[\w-]+)\)$/.exec(value ?? "")?.[1];
      const resolved =
        token === undefined
          ? value
          : new RegExp(`${token}:\\s*([^;]+);`).exec(SHEET)?.[1]?.trim();
      const found = /^([\d.]+)rem$/.exec(resolved ?? "");
      if (found === null) throw new Error(`not a rem length: ${value}`);
      return Number(found[1]);
    };
    const [top, , bottom] = (/padding:\s*([^;]+);/.exec(heading)?.[1] ?? "")
      .trim()
      .split(/\s+/);
    const line = /line-height:\s*([^;]+);/.exec(heading)?.[1]?.trim();
    const clearance = /scroll-padding-top:\s*([^;]+);/
      .exec(rule(".nx-insert-panel .nx-insert-panel__list"))?.[1]
      ?.trim();
    expect(rem(top) + rem(line) + rem(bottom)).toBeLessThanOrEqual(
      rem(clearance)
    );
  });
});
