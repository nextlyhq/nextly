/**
 * "Pin to": what each point writes (offsets, and on a centered axis its
 * `auto` margins and, for a block with no size there, Fit), in physical
 * words through the element's axes, and the point a block's values read
 * back as.
 */
import { describe, expect, it } from "vitest";

import {
  PIN_POINTS,
  pinPointOf,
  pinSizesOf,
  pinWrites,
  type PinnedValues,
  type PinPoint,
  type PinSizes,
  type PinWrite,
} from "./position-pin";

const LTR = { writingMode: "horizontal-tb", direction: "ltr" };
const RTL = { writingMode: "horizontal-tb", direction: "rtl" };
const VERTICAL = { writingMode: "vertical-rl", direction: "ltr" };

/** A block with no width or height of its own. */
const UNSIZED: PinSizes = { inline: false, block: false };

/**
 * A point's writes as one flat record: offsets by side, margins as
 * `margin.<side>`, sizes by name.
 */
function flat(
  writes: readonly PinWrite[] | undefined
): Record<string, unknown> {
  return Object.fromEntries(
    (writes ?? []).map(write => [
      write.property === "position"
        ? write.path[1]
        : write.property === "margin"
          ? `margin.${write.path[0]}`
          : write.property,
      write.value,
    ])
  );
}

/** What a block holds after a point's writes, with any sizes of its own. */
function heldAfter(
  writes: readonly PinWrite[] | undefined,
  own: Partial<Pick<PinnedValues, "width" | "height">> = {}
): PinnedValues {
  const inset: Record<string, unknown> = {};
  const margin: Record<string, unknown> = {};
  const sizes: Record<string, unknown> = { ...own };
  for (const write of writes ?? []) {
    if (write.property === "position") inset[write.path[1]!] = write.value;
    else if (write.property === "margin") margin[write.path[0]!] = write.value;
    else sizes[write.property] = write.value;
  }
  return { inset, margin, width: sizes.width, height: sizes.height };
}

describe("the nine points", () => {
  it("are listed row by row, top left first", () => {
    expect(PIN_POINTS).toEqual([
      "top-left",
      "top-center",
      "top-right",
      "middle-left",
      "middle-center",
      "middle-right",
      "bottom-left",
      "bottom-center",
      "bottom-right",
    ]);
  });
});

describe("what a point writes, left to right, for a block with no size", () => {
  const CENTER_INLINE = {
    inlineStart: "0",
    inlineEnd: "0",
    "margin.inlineStart": "auto",
    "margin.inlineEnd": "auto",
    width: "fit-content",
  };
  const CENTER_BLOCK = {
    blockStart: "0",
    blockEnd: "0",
    "margin.blockStart": "auto",
    "margin.blockEnd": "auto",
    height: "fit-content",
  };
  const expected: Record<PinPoint, Record<string, unknown>> = {
    "top-left": {
      blockStart: "0",
      blockEnd: "auto",
      inlineStart: "0",
      inlineEnd: "auto",
    },
    "top-center": { blockStart: "0", blockEnd: "auto", ...CENTER_INLINE },
    "top-right": {
      blockStart: "0",
      blockEnd: "auto",
      inlineStart: "auto",
      inlineEnd: "0",
    },
    "middle-left": { ...CENTER_BLOCK, inlineStart: "0", inlineEnd: "auto" },
    "middle-center": { ...CENTER_BLOCK, ...CENTER_INLINE },
    "middle-right": { ...CENTER_BLOCK, inlineStart: "auto", inlineEnd: "0" },
    "bottom-left": {
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "auto",
    },
    "bottom-center": { blockStart: "auto", blockEnd: "0", ...CENTER_INLINE },
    "bottom-right": {
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "auto",
      inlineEnd: "0",
    },
  };

  for (const point of PIN_POINTS) {
    it(`writes ${point}`, () => {
      expect(flat(pinWrites(point, LTR, UNSIZED))).toEqual(expected[point]);
    });
  }

  it("writes no self-alignment, which old engines don't center by", () => {
    for (const point of PIN_POINTS) {
      for (const write of pinWrites(point, LTR, UNSIZED) ?? []) {
        expect(["position", "margin", "width", "height"]).toContain(
          write.property
        );
      }
    }
  });

  it("writes no margin on an edge axis, so an author's margin there is kept", () => {
    expect(
      Object.keys(flat(pinWrites("bottom-right", LTR, UNSIZED))).filter(key =>
        key.startsWith("margin.")
      )
    ).toEqual([]);
    expect(
      Object.keys(flat(pinWrites("top-center", LTR, UNSIZED))).filter(key =>
        key.startsWith("margin.")
      )
    ).toEqual(["margin.inlineStart", "margin.inlineEnd"]);
  });

  it("keeps a width or height the block has of its own", () => {
    // A Fixed or Custom size is centered as it is, by the auto margins.
    const writes = flat(
      pinWrites("middle-center", LTR, { inline: true, block: true })
    );
    expect(writes).not.toHaveProperty("width");
    expect(writes).not.toHaveProperty("height");
    expect(writes).toMatchObject({
      "margin.inlineStart": "auto",
      "margin.blockEnd": "auto",
    });
    // Each axis on its own: a width of its own, no height.
    expect(
      flat(pinWrites("middle-center", LTR, { inline: true, block: false }))
    ).toMatchObject({ height: "fit-content" });
    expect(
      flat(pinWrites("middle-center", LTR, { inline: true, block: false }))
    ).not.toHaveProperty("width");
  });

  it("pins a right-to-left page's right edge, its inline start", () => {
    // "Bottom right" is the bottom right the author sees, whatever the
    // direction: in a right-to-left page that is the inline START.
    expect(flat(pinWrites("bottom-right", RTL, UNSIZED))).toMatchObject({
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "auto",
    });
  });

  it("writes nothing until the canvas has measured the block's axes", () => {
    // Not known is not left to right: a right-to-left block's top left is
    // its inline end.
    expect(pinWrites("top-left", undefined, UNSIZED)).toBeUndefined();
    expect(
      pinPointOf(heldAfter(pinWrites("top-left", LTR, UNSIZED)), undefined)
    ).toBeUndefined();
  });

  it("writes nothing in a vertical writing mode, which has no plain top and left", () => {
    expect(pinWrites("top-left", VERTICAL, UNSIZED)).toBeUndefined();
  });
});

describe("the point a block's values read back as", () => {
  it("is every point's own, for what pinning to it writes, either way round", () => {
    for (const axes of [LTR, RTL]) {
      for (const point of PIN_POINTS) {
        expect(
          pinPointOf(heldAfter(pinWrites(point, axes, UNSIZED)), axes)
        ).toBe(point);
        // And for a block with sizes of its own, which the pin keeps.
        const own = { width: "120px", height: "40px" };
        expect(
          pinPointOf(
            heldAfter(
              pinWrites(point, axes, { inline: true, block: true }),
              own
            ),
            axes
          )
        ).toBe(point);
      }
    }
  });

  it("counts an unset offset as auto", () => {
    expect(
      pinPointOf(
        {
          inset: { blockEnd: "0", inlineEnd: "0" },
          margin: undefined,
          width: undefined,
          height: undefined,
        },
        LTR
      )
    ).toBe("bottom-right");
  });

  it("is the edge an edge pin wrote, over a centering left on that axis", () => {
    // Center first, on this device or a wider one, leaves `auto` margins and
    // Fit: the edge's `auto` offset makes those margins 0, so it is the edge.
    const centered = heldAfter(pinWrites("middle-center", LTR, UNSIZED));
    const cornered = heldAfter(pinWrites("bottom-right", LTR, UNSIZED));
    expect(
      pinPointOf(
        {
          ...cornered,
          margin: centered.margin,
          width: centered.width,
          height: centered.height,
        },
        LTR
      )
    ).toBe("bottom-right");
  });

  it("tells Top center from a block stretched across the top", () => {
    const across = {
      inset: { blockStart: "0", inlineStart: "0", inlineEnd: "0" },
      margin: undefined,
      width: undefined,
      height: undefined,
    };
    expect(pinPointOf(across, LTR)).toBe("custom");
    // Margins auto but no size: still stretched from offset to offset.
    const margins = { inlineStart: "auto", inlineEnd: "auto" };
    expect(pinPointOf({ ...across, margin: margins }, LTR)).toBe("custom");
    expect(pinPointOf({ ...across, margin: margins, width: "auto" }, LTR)).toBe(
      "custom"
    );
    expect(
      pinPointOf({ ...across, margin: margins, width: "fit-content" }, LTR)
    ).toBe("top-center");
    expect(pinPointOf({ ...across, margin: margins, width: "8rem" }, LTR)).toBe(
      "top-center"
    );
  });

  it("counts a size that computes to auto as none, and gives it Fit", () => {
    for (const autoish of [
      "initial",
      "unset",
      "revert",
      "revert-layer",
      " AUTO ",
      "\\61 uto",
      // The parent's, most often `auto` itself: not claimed as a size.
      "inherit",
    ]) {
      expect(pinSizesOf({ width: autoish, height: autoish })).toEqual({
        inline: false,
        block: false,
      });
      // Stretched from offset to offset: not Center.
      const centered = heldAfter(pinWrites("middle-center", LTR, UNSIZED));
      expect(
        pinPointOf({ ...centered, width: autoish, height: autoish }, LTR)
      ).toBe("custom");
    }
    // A definite size, or Fit, is one.
    for (const size of ["120px", "50%", "fit-content"]) {
      expect(pinSizesOf({ width: size, height: size })).toEqual({
        inline: true,
        block: true,
      });
    }
  });

  it("is Custom for anything a pin doesn't write", () => {
    const corner = {
      margin: undefined,
      width: undefined,
      height: undefined,
    };
    expect(
      pinPointOf(
        { ...corner, inset: { blockEnd: "12px", inlineEnd: "0" } },
        LTR
      )
    ).toBe("custom");
    // A centered axis with a margin of the author's, not `auto`.
    const center = heldAfter(pinWrites("middle-center", LTR, UNSIZED));
    expect(
      pinPointOf(
        { ...center, margin: { ...center.margin, inlineStart: "8px" } },
        LTR
      )
    ).toBe("custom");
  });

  it("is nothing while no offset is set", () => {
    const none = { margin: undefined, width: undefined, height: undefined };
    expect(pinPointOf({ inset: undefined, ...none }, LTR)).toBeUndefined();
    expect(pinPointOf({ inset: {}, ...none }, LTR)).toBeUndefined();
  });
});
