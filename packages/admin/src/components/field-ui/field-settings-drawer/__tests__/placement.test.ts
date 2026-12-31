/**
 * Where a list's field drawer opens: docked from 1280px while the list keeps
 * 480px beside it, over the list on a narrower window (or a wide one whose
 * list would be left too narrow), and a full-screen sheet on a phone.
 */
import { describe, expect, it } from "vitest";

import { fieldDrawerPlacement } from "../placement";

describe("the field drawer's place", () => {
  it("docks on a wide window with room for the list beside it", () => {
    expect(fieldDrawerPlacement(true, true, 960)).toBe("docked");
    expect(fieldDrawerPlacement(true, true, 1440)).toBe("docked");
  });

  it("opens over the list when a docked drawer would leave it under 480px", () => {
    expect(fieldDrawerPlacement(true, true, 959)).toBe("over");
  });

  it("opens over the list below 1280px", () => {
    expect(fieldDrawerPlacement(false, true, 1200)).toBe("over");
  });

  it("is a sheet on a phone, however the rest measures", () => {
    expect(fieldDrawerPlacement(false, false, null)).toBe("sheet");
    expect(fieldDrawerPlacement(true, false, 2000)).toBe("sheet");
  });

  it("docks on a wide window whose list cannot be measured", () => {
    expect(fieldDrawerPlacement(true, true, null)).toBe("docked");
  });
});
