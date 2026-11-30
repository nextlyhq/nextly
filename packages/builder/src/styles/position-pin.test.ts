/**
 * "Pin to": what each point writes (offsets, and the self-alignment that
 * centers a middle point), in physical words through the element's axes,
 * and the point a block's values read back as.
 */
import { describe, expect, it } from "vitest";

import {
  PIN_POINTS,
  pinPointOf,
  pinWrites,
  type PinPoint,
  type PinWrite,
} from "./position-pin";

const LTR = { writingMode: "horizontal-tb", direction: "ltr" };
const RTL = { writingMode: "horizontal-tb", direction: "rtl" };
const VERTICAL = { writingMode: "vertical-rl", direction: "ltr" };

/** A point's writes as one flat record: offsets by side, self-alignments by name. */
function flat(
  writes: readonly PinWrite[] | undefined
): Record<string, unknown> {
  return Object.fromEntries(
    (writes ?? []).map(write => [
      write.property === "position" ? write.path[1] : write.property,
      write.value,
    ])
  );
}

/** What a block holds after a point's writes. */
function heldAfter(writes: readonly PinWrite[] | undefined) {
  const record = flat(writes);
  const inset = Object.fromEntries(
    Object.entries(record).filter(
      ([key]) => !["alignSelf", "justifySelf"].includes(key)
    )
  );
  return {
    inset,
    alignSelf: record.alignSelf ?? undefined,
    justifySelf: record.justifySelf ?? undefined,
  };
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

describe("what each point writes, left to right", () => {
  const expected: Record<PinPoint, Record<string, unknown>> = {
    "top-left": {
      blockStart: "0",
      blockEnd: "auto",
      inlineStart: "0",
      inlineEnd: "auto",
      alignSelf: null,
      justifySelf: null,
    },
    "top-center": {
      blockStart: "0",
      blockEnd: "auto",
      inlineStart: "0",
      inlineEnd: "0",
      alignSelf: null,
      justifySelf: "center",
    },
    "top-right": {
      blockStart: "0",
      blockEnd: "auto",
      inlineStart: "auto",
      inlineEnd: "0",
      alignSelf: null,
      justifySelf: null,
    },
    "middle-left": {
      blockStart: "0",
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "auto",
      alignSelf: "center",
      justifySelf: null,
    },
    "middle-center": {
      blockStart: "0",
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "0",
      alignSelf: "center",
      justifySelf: "center",
    },
    "middle-right": {
      blockStart: "0",
      blockEnd: "0",
      inlineStart: "auto",
      inlineEnd: "0",
      alignSelf: "center",
      justifySelf: null,
    },
    "bottom-left": {
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "auto",
      alignSelf: null,
      justifySelf: null,
    },
    "bottom-center": {
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "0",
      alignSelf: null,
      justifySelf: "center",
    },
    "bottom-right": {
      blockStart: "auto",
      blockEnd: "0",
      inlineStart: "auto",
      inlineEnd: "0",
      alignSelf: null,
      justifySelf: null,
    },
  };

  for (const point of PIN_POINTS) {
    it(`writes ${point}`, () => {
      expect(flat(pinWrites(point, LTR))).toEqual(expected[point]);
    });
  }

  it("pins a right-to-left page's right edge, its inline start", () => {
    // "Bottom right" is the bottom right the author sees, whatever the
    // direction: in a right-to-left page that is the inline START.
    expect(flat(pinWrites("bottom-right", RTL))).toMatchObject({
      blockEnd: "0",
      inlineStart: "0",
      inlineEnd: "auto",
    });
  });

  it("reads left to right until the canvas has measured the block", () => {
    expect(pinWrites("top-left", undefined)).toEqual(
      pinWrites("top-left", LTR)
    );
  });

  it("writes nothing in a vertical writing mode, which has no plain top and left", () => {
    expect(pinWrites("top-left", VERTICAL)).toBeUndefined();
  });
});

describe("the point a block's values read back as", () => {
  it("is every point's own, for what pinning to it writes, either way round", () => {
    for (const axes of [LTR, RTL]) {
      for (const point of PIN_POINTS) {
        expect(pinPointOf(heldAfter(pinWrites(point, axes)), axes)).toBe(point);
      }
    }
  });

  it("counts an unset offset as auto and an unset self-alignment as not centered", () => {
    expect(
      pinPointOf(
        {
          inset: { blockEnd: "0", inlineEnd: "0" },
          alignSelf: undefined,
          justifySelf: undefined,
        },
        LTR
      )
    ).toBe("bottom-right");
  });

  it("tells Top center from a block stretched across the top", () => {
    const across = {
      inset: { blockStart: "0", inlineStart: "0", inlineEnd: "0" },
      alignSelf: undefined,
      justifySelf: undefined,
    };
    expect(pinPointOf(across, LTR)).toBe("custom");
    expect(pinPointOf({ ...across, justifySelf: "center" }, LTR)).toBe(
      "top-center"
    );
  });

  it("is Custom for any other offsets", () => {
    expect(
      pinPointOf(
        {
          inset: { blockEnd: "12px", inlineEnd: "0" },
          alignSelf: undefined,
          justifySelf: undefined,
        },
        LTR
      )
    ).toBe("custom");
    // A corner whose axis is still centered is no corner.
    expect(
      pinPointOf(
        {
          inset: { blockStart: "0", inlineStart: "0" },
          alignSelf: undefined,
          justifySelf: "center",
        },
        LTR
      )
    ).toBe("custom");
  });

  it("is nothing while no offset is set", () => {
    const none = { alignSelf: undefined, justifySelf: undefined };
    expect(pinPointOf({ inset: undefined, ...none }, LTR)).toBeUndefined();
    expect(pinPointOf({ inset: {}, ...none }, LTR)).toBeUndefined();
  });
});
