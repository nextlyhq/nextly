/**
 * Where the Builder's form preview sits while it is on: as a column beside
 * the list when the window is wide enough to dock the drawer and leaves the
 * list 480 px beside both a 360 px preview and the docked drawer; otherwise
 * in the list's place.
 *
 * @module components/features/schema-builder/__tests__/preview-column.test
 */
import { describe, expect, it } from "vitest";

import { previewFitsBeside } from "../BuilderPageLayout";
import { DRAWER_WIDTH_PX } from "../BuilderFieldSettings";
import { PREVIEW_COLUMN_PX } from "../outline/Outline";

/** The least workspace that leaves the list 480 px beside both. */
const ENOUGH = 480 + PREVIEW_COLUMN_PX + DRAWER_WIDTH_PX;

describe("previewFitsBeside", () => {
  it("is a column on a wide window with room for the list, the preview and a docked drawer", () => {
    expect(PREVIEW_COLUMN_PX).toBe(360);
    expect(previewFitsBeside(true, ENOUGH)).toBe(true);
    expect(previewFitsBeside(true, 1920 - 72)).toBe(true);
  });

  it("takes the list's place when the list would be left under 480 px", () => {
    expect(previewFitsBeside(true, ENOUGH - 1)).toBe(false);
    // A 1280 px window with the admin's own columns beside the Builder.
    expect(previewFitsBeside(true, 1280 - 320)).toBe(false);
  });

  it("takes the list's place on a window too narrow to dock the drawer, whatever the room", () => {
    expect(previewFitsBeside(false, 4000)).toBe(false);
    expect(previewFitsBeside(false, null)).toBe(false);
  });

  it("counts a workspace that cannot be measured as roomy, as the drawer's docking does", () => {
    expect(previewFitsBeside(true, null)).toBe(true);
  });
});
