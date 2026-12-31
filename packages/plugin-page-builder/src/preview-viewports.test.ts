/**
 * A site's own breakpoints, offered as preview viewports.
 *
 * The cases below are all about DECLINING, because that is where a preset stops
 * being useful and becomes a claim: an option sized to a width the compiled
 * sheet has no rule for sits the frame at a tier the site never renders, and
 * the author cannot tell that from a working one by looking.
 */
import { describe, expect, it } from "vitest";

import {
  BUILT_IN_BREAKPOINTS,
  type BreakpointSet,
} from "@nextlyhq/blocks-engine";
import { previewWidth } from "@nextlyhq/builder/shell";

import {
  previewViewportsFromSiteStyle,
  siteStyleViewports,
} from "./preview-viewports";

/** A set with only the fields this reader consults. */
function set(
  viewport: BreakpointSet["viewport"],
  container: BreakpointSet["container"] = []
): BreakpointSet {
  return { viewport, container };
}

describe("siteStyleViewports", () => {
  it("offers nothing when the site declares no breakpoints", () => {
    expect(siteStyleViewports(undefined)).toEqual([]);
  });

  it("offers each viewport tier by the author's own name", () => {
    expect(
      siteStyleViewports(
        set([
          { id: "base", label: "Desktop" },
          { id: "tablet", label: "Tablet", maxWidth: 1024 },
          { id: "mobile", label: "Mobile", maxWidth: 640 },
        ])
      )
    ).toEqual([
      { label: "Tablet", width: 820 },
      { label: "Mobile", width: 390 },
    ]);
  });

  it("skips the BASE tier, which has no upper bound to offer", () => {
    /*
     * Base is "everything wider", so there is no width a preset could name for
     * it. The pane's own Responsive option is what covers that case honestly —
     * inventing a number here would be a claim about the widest device rather
     * than about this site.
     */
    const offered = siteStyleViewports(
      set([
        { id: "base", label: "Desktop" },
        { id: "sm", label: "Small", maxWidth: 480 },
      ])
    );

    expect(offered).toEqual([{ label: "Small", width: 390 }]);
    expect(offered.map(v => v.label)).not.toContain("Desktop");
  });

  it("offers VIEWPORT tiers only, never container ones", () => {
    /*
     * A container tier answers a question about a BOX inside the page, so a
     * frame sized to one previews a viewport no visitor has. The two axes share
     * an id namespace, which is exactly why this filters on the axis rather
     * than on the shape of the definition.
     */
    expect(
      siteStyleViewports(
        set(
          [{ id: "tablet", label: "Tablet", maxWidth: 1024 }],
          [{ id: "card", label: "Card", maxWidth: 320 }]
        )
      )
    ).toEqual([{ label: "Tablet", width: 820 }]);
  });

  it("skips a tier with no usable label rather than showing its id", () => {
    // A control showing `bp_2` is a row the author can see and cannot identify,
    // which is worse than one option fewer.
    expect(
      siteStyleViewports(
        set([
          { id: "bp_2", label: "   ", maxWidth: 900 },
          { id: "tablet", label: "Tablet", maxWidth: 1024 },
        ])
      )
      // The unnamed tier still switches the layout at 900, so Tablet's range
      // starts at 901, and its typical 820 is brought up inside it.
    ).toEqual([{ label: "Tablet", width: 901 }]);
  });

  it("names a duplicated id after the definition the COMPILER kept", () => {
    /*
     * Two definitions can claim one id — config defaults do not pass through
     * the stored-breakpoint check, so nothing upstream refuses them — and the
     * two sides then disagree about which one is real. `breakpointContexts`
     * sorts width-descending and keeps the first claim, so the WIDEST survives;
     * a plain `new Map(...)` over the raw array keeps the LAST label. Between
     * them they produce a preset carrying one tier's name at another's width,
     * which is worse than either alone: the author reads a label they wrote and
     * gets a frame the compiled sheet has no rule for at that name.
     *
     * Joined on the surviving definition instead, so the name and the number
     * come from one row or the row is not offered.
     */
    const offered = siteStyleViewports(
      set([
        { id: "tablet", label: "Wide tablet", maxWidth: 1024 },
        { id: "tablet", label: "Narrow tablet", maxWidth: 640 },
      ])
    );

    expect(offered).toEqual([{ label: "Wide tablet", width: 820 }]);
    // Stated separately: a pairing test that only checked membership would pass
    // on the mismatched result, which contains both of these strings.
    expect(offered.find(v => v.width === 820)?.label).not.toBe("Narrow tablet");
  });

  it("keeps the FIRST label when two definitions are identical but named apart", () => {
    /*
     * Keying on id AND width identifies the surviving definition wherever the
     * two differ — but two rows can repeat both, and then the pair no longer
     * separates them. `breakpointContexts` keeps the first it claims; a map
     * built by overwriting keeps the last. So the compiler emits one definition
     * and the preset is named after the other, which is the same mispairing as
     * before in the one case the pair cannot tell apart.
     *
     * The label is not interchangeable just because the width is. An author
     * reads the name, and the name should belong to the row that survived.
     */
    const offered = siteStyleViewports(
      set([
        { id: "tablet", label: "First", maxWidth: 768 },
        { id: "tablet", label: "Second", maxWidth: 768 },
      ])
    );

    expect(offered).toEqual([{ label: "First", width: 768 }]);
  });

  it("joins the label to the width by ID, not by position", () => {
    /*
     * The separating property. The label comes from the STORED definition and
     * the width from the engine's reader, and the reader is free to drop a
     * definition or reorder what it returns — so a positional join would put
     * one tier's name on another's width, which is a preset that is confidently
     * wrong rather than absent.
     */
    const offered = siteStyleViewports(
      set([
        { id: "wide", label: "Wide", maxWidth: 1440 },
        { id: "narrow", label: "Narrow", maxWidth: 480 },
      ])
    );

    expect(offered).toContainEqual({ label: "Wide", width: 1280 });
    expect(offered).toContainEqual({ label: "Narrow", width: 390 });
    // The pairing, not merely the membership: a swap would satisfy both lines
    // above and neither of these.
    expect(offered.find(v => v.width === 1280)?.label).toBe("Wide");
    expect(offered.find(v => v.width === 390)?.label).toBe("Narrow");
  });
});

describe("previewViewportsFromSiteStyle", () => {
  it("offers the built-in Tablet and Mobile to a site that states no sizes", async () => {
    // The same sizes the canvas and the published page draw with, so a
    // preview frame sits at a width the page has rules for.
    const read = previewViewportsFromSiteStyle({
      reader: () => ({ findSingle: async () => null }),
    });
    expect(await read()).toEqual([
      { label: "Tablet", width: 820 },
      { label: "Mobile", width: 390 },
    ]);
  });
});

describe("the width each device is offered at", () => {
  it("is a typical screen, Tablet 820 and Mobile 390, inside the site's own sizes", () => {
    expect(
      siteStyleViewports(
        set([
          { id: "tablet", label: "Tablet", maxWidth: 1024 },
          { id: "mobile", label: "Mobile", maxWidth: 640 },
        ])
      )
    ).toEqual([
      { label: "Tablet", width: 820 },
      { label: "Mobile", width: 390 },
    ]);
  });

  it("brings the typical width inside sizes that don't hold it", () => {
    // Tablet up to 768 can't hold 820, and a phone size up to 360 can't hold
    // 390: each is offered at the nearest width it styles.
    expect(
      siteStyleViewports(
        set([
          { id: "tablet", label: "Tablet", maxWidth: 768 },
          { id: "phone", label: "Phone", maxWidth: 360 },
        ])
      )
    ).toEqual([
      { label: "Tablet", width: 768 },
      { label: "Phone", width: 360 },
    ]);
  });

  it("agrees with the width the editor's canvas previews each device at", () => {
    // Both read the engine's rule, each from its own view of the site's
    // sizes (the compiler's contexts here, the switcher's tiers there): held
    // to the same answers so the two never show one device at two widths.
    const sets = [
      BUILT_IN_BREAKPOINTS,
      set([
        { id: "tablet", label: "Tablet", maxWidth: 768 },
        { id: "phone", label: "Phone", maxWidth: 360 },
      ]),
      set([
        { id: "xl", label: "XL", maxWidth: 1535 },
        { id: "lg", label: "LG", maxWidth: 1279 },
        { id: "md", label: "MD", maxWidth: 1023 },
        { id: "sm", label: "SM", maxWidth: 767 },
        { id: "xs", label: "XS", maxWidth: 639 },
      ]),
      set([
        { id: "tablet", label: "Tablet", maxWidth: 1024 },
        { id: "small-tablet", label: "Small tablet", maxWidth: 900 },
        { id: "watch", label: "Watch", maxWidth: 280 },
      ]),
    ];
    for (const each of sets) {
      const offered = siteStyleViewports(each);
      expect(offered.length).toBeGreaterThan(0);
      for (const def of each.viewport) {
        const width = offered.find(v => v.label === def.label)?.width;
        expect(width, def.label).toBe(previewWidth(each, def.id));
      }
    }
  });
});
