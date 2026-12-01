/**
 * What a length comes to at a page width, as the browser works it out, and
 * a fluid length's range.
 */
import { describe, expect, it } from "vitest";

import {
  fluidRange,
  fluidReading,
  fluidValue,
  nearestFluidSizes,
  previewTextPx,
  pxAtWidth,
  readableNumber,
  SAMPLE_CURVE,
  SPECIMEN_CURVE,
} from "./fluid-size";

describe("a length at a page width", () => {
  it("is a plain length as it is", () => {
    expect(pxAtWidth("20px", 1280)).toBe(20);
    expect(pxAtWidth("1.25rem", 1280)).toBe(20);
  });

  it("holds a clamp between its bounds, with a sum in its preferred term", () => {
    // 0.875rem + 0.5vw at 1280 is 20.4px, held to 1.25rem.
    expect(pxAtWidth("clamp(1rem, 0.875rem + 0.5vw, 1.25rem)", 1280)).toBe(20);
    expect(pxAtWidth("clamp(1rem, 0.875rem + 0.5vw, 1.25rem)", 320)).toBe(16);
    expect(pxAtWidth("clamp(1rem, 4vw, 3rem)", 800)).toBe(32);
  });

  it("lets the minimum win where it is larger than the maximum, as CSS does", () => {
    expect(pxAtWidth("clamp(32px, 2vw, 16px)", 1280)).toBe(32);
  });

  it("says nothing for what it cannot read", () => {
    expect(pxAtWidth("var(--x)", 1280)).toBeUndefined();
    expect(pxAtWidth("clamp(1rem, 50%, 2rem)", 1280)).toBeUndefined();
  });
});

describe("a fluid length's range", () => {
  it("is its clamp's bounds in px, and nothing for a plain length", () => {
    expect(fluidRange("clamp(1rem, 0.875rem + 0.5vw, 1.25rem)")).toEqual({
      minPx: 16,
      maxPx: 20,
    });
    expect(fluidRange("20px")).toBeUndefined();
  });
});

describe("a fluid size made from two sizes", () => {
  const range = { min: 360, max: 1280 };

  it("grows evenly across the range and stays at each end outside it", () => {
    const value = fluidValue({ small: 16, large: 20 }, range);
    const at = (width: number) => pxAtWidth(value, width) ?? Number.NaN;
    // 16 at 360, 20 at 1280, 18 halfway at 820; held at each end beyond.
    expect(at(320)).toBeCloseTo(16, 2);
    expect(at(360)).toBeCloseTo(16, 2);
    expect(at(820)).toBeCloseTo(18, 2);
    expect(at(1280)).toBeCloseTo(20, 2);
    expect(at(1600)).toBeCloseTo(20, 2);
    // And it reads back as the same two sizes.
    expect(fluidRange(value)).toEqual({ minPx: 16, maxPx: 20 });
  });

  it("shrinks as evenly where the large-screen size is the smaller", () => {
    const value = fluidValue({ small: 24, large: 16 }, range);
    expect(pxAtWidth(value, 820)).toBeCloseTo(20, 2);
    expect(pxAtWidth(value, 1600)).toBeCloseTo(16, 2);
    expect(pxAtWidth(value, 320)).toBeCloseTo(24, 2);
  });

  it("offers a hand-written fluid value's sizes at the range's two ends", () => {
    expect(
      nearestFluidSizes("clamp(1rem, 0.875rem + 0.5vw, 1.25rem)", range)
    ).toEqual({ small: 16, large: 20 });
    expect(nearestFluidSizes("var(--x)", range)).toBeUndefined();
  });
});

describe("a text preview's size", () => {
  // H1 made fluid from 32 to 48px over the default screen sizes.
  const h1 = fluidValue({ small: 32, large: 48 }, { min: 360, max: 1280 });

  it("keeps a fluid H1 larger than a 22px H3 at the canvas's width", () => {
    for (const width of [360, 820, 1280]) {
      for (const curve of [SAMPLE_CURVE, SPECIMEN_CURVE]) {
        const large = previewTextPx(h1, width, curve);
        const small = previewTextPx("22px", width, curve);
        expect(large).toBeDefined();
        expect(large ?? 0).toBeGreaterThan(small ?? Infinity);
      }
    }
  });

  it("measures a fluid size at the width given, not at its smallest", () => {
    expect(previewTextPx(h1, 1280, SAMPLE_CURVE) ?? 0).toBeGreaterThan(
      previewTextPx(h1, 360, SAMPLE_CURVE) ?? Infinity
    );
  });

  it("keeps every size in order, the largest ones too", () => {
    const sizes = [12, 14, 16, 22, 28, 36, 48, 56, 96];
    const drawn = sizes.map(
      px => previewTextPx(`${String(px)}px`, 1280, SAMPLE_CURVE) ?? 0
    );
    for (let at = 1; at < drawn.length; at += 1) {
      expect(drawn[at] ?? 0).toBeGreaterThan(drawn[at - 1] ?? Infinity);
    }
    expect(Math.max(...drawn)).toBeLessThanOrEqual(SAMPLE_CURVE.ceiling);
  });

  it("keeps small type sizes apart in the specimen", () => {
    const drawn = [12, 13, 14, 16].map(
      px => previewTextPx(`${String(px)}px`, 1280, SPECIMEN_CURVE) ?? 0
    );
    for (let at = 1; at < drawn.length; at += 1) {
      expect(drawn[at] ?? 0).toBeGreaterThan(drawn[at - 1] ?? Infinity);
    }
  });

  it("is nothing for a value it cannot measure", () => {
    expect(previewTextPx("var(--x)", 1280, SAMPLE_CURVE)).toBeUndefined();
  });
});

describe("a number as people say it", () => {
  it("is a whole number from 10 up, with one decimal below 10", () => {
    expect(readableNumber(47.9997)).toBe("48");
    expect(readableNumber(56.1596)).toBe("56");
    expect(readableNumber(6.48)).toBe("6.5");
  });

  it("drops a decimal that rounds to nothing, and never says minus zero", () => {
    expect(readableNumber(6.02)).toBe("6");
    expect(readableNumber(9.96)).toBe("10");
    expect(readableNumber(0.04)).toBe("0");
    expect(readableNumber(-0.04)).toBe("0");
    expect(readableNumber(-6.48)).toBe("-6.5");
    expect(readableNumber(1200)).toBe("1200");
  });
});

describe("a fluid value read the way people say it", () => {
  it("reads a fluid type size by its two ends, the sentence in full", () => {
    const h1 = fluidValue({ small: 32, large: 48 }, { min: 360, max: 1280 });
    expect(fluidReading(h1)).toEqual({
      short: "32 → 48 px",
      full: "32 px on small screens, growing to 48 px on large ones",
    });
  });

  it("reads a fluid spacing value, rounded as a measured number is", () => {
    // The built-in spacing's step: 1rem to 1.25rem.
    expect(fluidReading("clamp(1rem, 0.875rem + 0.5vw, 1.25rem)")).toEqual({
      short: "16 → 20 px",
      full: "16 px on small screens, growing to 20 px on large ones",
    });
    expect(fluidReading("clamp(0.405rem, 1vw, 0.6rem)")?.short).toBe(
      "6.5 → 9.6 px"
    );
  });

  it("reads the sizes the clamp reaches, not bounds it never comes to", () => {
    // Never below 32px at any page width: its preferred term starts at 2rem.
    expect(fluidReading("clamp(1rem, 2rem + 1vw, 3rem)")).toEqual({
      short: "32 → 48 px",
      full: "32 px on small screens, growing to 48 px on large ones",
    });
  });

  it("says a size that shrinks as shrinking", () => {
    const shrinking = fluidValue(
      { small: 48, large: 32 },
      { min: 360, max: 1280 }
    );
    expect(fluidReading(shrinking)?.full).toBe(
      "48 px on small screens, shrinking to 32 px on large ones"
    );
  });

  it("says nothing for a plain length or what it cannot read", () => {
    expect(fluidReading("16px")).toBeUndefined();
    expect(fluidReading("clamp(1rem, 4vw, 50%)")).toBeUndefined();
  });
});
