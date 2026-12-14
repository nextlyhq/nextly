/**
 * Each kind of stage drawn as its own shape, as the editor's status line, the
 * Review section and the Languages panel show it: a dashed ring while still
 * being written, a half-filled circle in review, a ticked disc once approved,
 * and a triangle with a mark where changes were asked for. The shape carries
 * the kind, so a stage never rests on its colour.
 *
 * The plausible broken drawing: one shape for every kind told apart by colour
 * alone, or a ring with a tick where the design draws a solid disc. Each case
 * below names the part of its drawing that tells it from the others, and the
 * last asserts that no two kinds draw alike with no colour given at all.
 *
 * Measured from the tokens' values in theme.css as well: a shape drawn in a
 * stage's colour stands out from every surface it sits on at the 3:1 a
 * graphical object needs, in light and dark, and the tick knocked out of the
 * approved disc stands out from the disc.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { oklchToRgb, type Rgb } from "@nextlyhq/ui/color";
import { describe, expect, it } from "vitest";

import { render } from "@admin/__tests__/utils";
import {
  NEUTRAL_SWATCH,
  STAGE_SWATCHES,
} from "@admin/components/features/settings/workflows/stage-colours";

import {
  StageGlyph,
  stageShapeOf,
  type StagedPart,
  type StageShapeKind,
} from "../StageShape";

function glyph(shape: StageShapeKind, colour?: string): SVGSVGElement {
  const { container } = render(<StageGlyph shape={shape} colour={colour} />);
  const svg = container.querySelector("svg");
  if (svg === null) throw new Error(`no shape drawn for ${shape}`);
  return svg;
}

describe("a stage's shape", () => {
  it("is a dashed ring, unfilled, for a stage still being written", () => {
    const svg = glyph("drafting");
    const ring = svg.querySelector("circle");
    expect(ring).toHaveAttribute("stroke-dasharray");
    expect(svg.querySelector("[fill='currentColor']")).toBeNull();
  });

  it("is a solid ring half filled for a stage in review", () => {
    const svg = glyph("in-review");
    const ring = svg.querySelector("circle");
    expect(ring).not.toHaveAttribute("stroke-dasharray");
    // The half: a path filled with the shape's colour inside the ring.
    expect(svg.querySelector("path[fill='currentColor']")).not.toBeNull();
  });

  it("is a filled disc with a tick knocked out of it for an approved stage", () => {
    const svg = glyph("approved");
    expect(svg.querySelector("circle[fill='currentColor']")).not.toBeNull();
    // The tick is drawn in the page's background token, not the disc's
    // colour, so it reads as a cut through the disc.
    const tick = svg.querySelector("path");
    expect(tick).toHaveClass("stroke-background");
  });

  it("is a triangle with an exclamation mark where changes were asked for", () => {
    const svg = glyph("changes-requested");
    const paths = [...svg.querySelectorAll("path")];
    // The triangle closes on itself; the mark's stem and dot sit inside it.
    expect(paths.some(path => /z$/i.test(path.getAttribute("d") ?? ""))).toBe(
      true
    );
    expect(paths.length).toBeGreaterThanOrEqual(2);
    expect(svg.querySelector("circle[fill='currentColor']")).not.toBeNull();
  });

  it("is a dashed square with a cross in it for a stage the workflow no longer has", () => {
    const svg = glyph("removed");
    // Square where every other kind is round or a triangle, dashed as a stage
    // that is not there.
    const square = svg.querySelector("rect");
    expect(square).not.toBeNull();
    expect(square).toHaveAttribute("stroke-dasharray");
    expect(svg.querySelector("circle")).toBeNull();
    expect(svg.querySelector("[fill='currentColor']")).toBeNull();
  });

  it("draws a removed stage's square in red, whatever colour it is given", () => {
    const blue = STAGE_SWATCHES.find(swatch => swatch.id === "info");
    for (const colour of [undefined, blue?.value, "#123456"]) {
      const svg = glyph("removed", colour);
      expect(svg).toHaveClass("text-danger-text");
      expect(svg).not.toHaveClass("text-info-text");
      expect(svg.getAttribute("style") ?? "").not.toMatch(/color/);
    }
  });

  it("draws every kind apart from the others with no colour to tell them by", () => {
    const kinds: StageShapeKind[] = [
      "drafting",
      "in-review",
      "approved",
      "changes-requested",
      "removed",
    ];
    const drawings = kinds.map(kind => glyph(kind).innerHTML);
    expect(new Set(drawings).size).toBe(kinds.length);
  });

  it("is hidden from assistive technology: the words beside it are what is read", () => {
    const blue = STAGE_SWATCHES.find(swatch => swatch.id === "info");
    const svg = glyph("in-review", blue?.value);
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveClass("text-info-text");
  });
});

/** A part as the review state and a list row both describe it, in a writing stage, never moved. */
function staged(over: Partial<StagedPart> = {}): StagedPart {
  return {
    stage: "writing",
    publishable: false,
    reviewStage: false,
    removedStage: null,
    lastMove: null,
    ...over,
  };
}

const SENT_BACK = { kind: "workflow-request-changes", to: "writing" };

/**
 * The kind of a part's stage, the one answer the editor and the entry list both draw from. The
 * stages are named as no kind is, so a kind read from a stage's name would fail every case.
 */
describe("the kind of stage a part stands in", () => {
  it.each<[StageShapeKind | null, Partial<StagedPart>]>([
    [null, { stage: null }],
    ["drafting", {}],
    // Submitted into the writing stage by a plain move: still being written.
    ["drafting", { lastMove: { kind: "workflow-move", to: "writing" } }],
    ["in-review", { stage: "legal", reviewStage: true }],
    ["approved", { stage: "cleared", publishable: true }],
    ["changes-requested", { lastMove: SENT_BACK }],
    // Sent back, then moved on: the request is no longer what it waits on.
    [
      "in-review",
      { stage: "legal", reviewStage: true, lastMove: { ...SENT_BACK } },
    ],
    // Left in a stage the code removed: read as the first stage, drawn as removed, whatever
    // its last move was.
    [
      "removed",
      {
        removedStage: { name: "factCheck", label: "Fact check" },
        lastMove: SENT_BACK,
      },
    ],
  ])("is %s for %j", (kind, over) => {
    expect(stageShapeOf(staged(over))).toBe(kind);
  });
});

const here = dirname(fileURLToPath(import.meta.url));
const theme = readFileSync(
  resolve(here, "../../../../../../../ui/src/styles/theme.css"),
  "utf8"
);
const light = theme.slice(theme.indexOf(":root {"), theme.indexOf(".dark {"));
const dark = theme.slice(theme.indexOf(".dark {"));

/** A token's colour in one mode, read from its own block of theme.css. */
function tokenIn(block: string, token: string): Rgb {
  const match = new RegExp(
    `--nx-${token}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`
  ).exec(block);
  if (!match) throw new Error(`--nx-${token} has no oklch value here`);
  return oklchToRgb({
    l: Number(match[1]),
    c: Number(match[2]),
    h: Number(match[3]),
  });
}

/** WCAG 2.x contrast, written out here so the test does not grade itself with the code's own. */
function contrast(a: Rgb, b: Rgb): number {
  const lin = (c: number) =>
    c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  const lum = ({ r, g, b: blue }: Rgb) =>
    0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(blue);
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** The token a `text-` class paints with: `text-info-text` → `info-text`. */
const textToken = (classes: string): string => {
  const found = classes.split(" ").find(each => each.startsWith("text-"));
  if (!found) throw new Error(`no text- class in "${classes}"`);
  return found.slice("text-".length);
};

/**
 * The colours a shape is drawn in: each swatch's label token, the neutral
 * swatch's (a pill with no colour), and the muted text the status line uses
 * for a stage with none.
 */
const SHAPE_COLOURS = [
  ...STAGE_SWATCHES.map(swatch => ({
    name: swatch.name,
    token: textToken(swatch.label),
  })),
  { name: NEUTRAL_SWATCH.name, token: textToken(NEUTRAL_SWATCH.label) },
  { name: "the status line's text", token: "muted-foreground" },
];

/** Where a shape sits: the editor's page, a card, and the page's own background. */
const SURFACES = ["page-background", "card", "background"] as const;

describe.each([
  ["light", light],
  ["dark", dark],
] as const)("a stage's shape in %s", (_mode, block) => {
  it.each(SHAPE_COLOURS)(
    "$name: stands out from every surface it sits on at 3:1",
    ({ token }) => {
      for (const surface of SURFACES) {
        expect(
          contrast(tokenIn(block, token), tokenIn(block, surface))
        ).toBeGreaterThanOrEqual(3);
      }
    }
  );

  // The removed square's red sits on the same surfaces, and on the Review section's pill, which
  // is drawn red for it, and on a row's muted fill.
  it("the removed square's red stands out from every surface it sits on at 3:1", () => {
    for (const surface of [...SURFACES, "muted", "danger-surface"]) {
      expect(
        contrast(tokenIn(block, "danger-text"), tokenIn(block, surface))
      ).toBeGreaterThanOrEqual(3);
    }
  });

  it.each(SHAPE_COLOURS)(
    "$name: the approved disc's tick stands out from the disc at 3:1",
    ({ token }) => {
      expect(
        contrast(tokenIn(block, "background"), tokenIn(block, token))
      ).toBeGreaterThanOrEqual(3);
    }
  );
});
