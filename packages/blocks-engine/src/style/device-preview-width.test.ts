/**
 * The width a device is previewed at: the typical screen of its kind, 390,
 * 820 or 1280, always brought inside the widths the device styles, from one
 * past the next narrower bound up to its own.
 *
 * @module device-preview-width.test
 */
import { describe, expect, it } from "vitest";

import { deviceKind, typicalPreviewWidth } from "./device-preview-width";

describe("the kind of screen a device is", () => {
  it("changes kind exactly past 640 and past 1024", () => {
    expect(deviceKind(640)).toBe("phone");
    expect(deviceKind(641)).toBe("tablet");
    expect(deviceKind(1024)).toBe("tablet");
    expect(deviceKind(1025)).toBe("computer");
  });
});

describe("the width a device is previewed at", () => {
  it("is the typical width of its kind where its range holds it", () => {
    expect(typicalPreviewWidth(1024, [1024, 640])).toBe(820);
    expect(typicalPreviewWidth(640, [1024, 640])).toBe(390);
    expect(typicalPreviewWidth(1439, [1439, 1024])).toBe(1280);
  });

  it("takes the typical width only inside the range, both ends included", () => {
    // The narrower bound belongs to the narrower device: the range starts one
    // past it, and ends at the device's own bound.
    expect(typicalPreviewWidth(640, [640, 389])).toBe(390);
    expect(typicalPreviewWidth(640, [640, 390])).toBe(391);
    expect(typicalPreviewWidth(390, [390])).toBe(390);
    expect(typicalPreviewWidth(389, [389])).toBe(389);
  });

  it("reads the nearest narrower bound, in any order, duplicates included", () => {
    expect(typicalPreviewWidth(1024, [480, 900, 1024, 900])).toBe(901);
    expect(typicalPreviewWidth(768, [360, 768])).toBe(768);
    expect(typicalPreviewWidth(360, [768, 360])).toBe(360);
  });
});
