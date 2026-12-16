/**
 * Where a part stands (`partPlacement`), and the stage its review state holds where the workflow
 * no longer has it. A part stored in a removed stage still reads as the first stage, as every
 * step reads it, and names the stage it was stored in; a part in a stage the workflow has, or
 * with no review state, names none. The stage alone (`partStage`) is the placement's, so the two
 * cannot disagree.
 */
import { describe, expect, it } from "vitest";

import { partPlacement, partStage } from "../implicit-stage";

import { editorial } from "./helpers/step-workflows";

const NOT_LIVE = { live: false, pending: false };
const LIVE_WITH_DRAFT = { live: true, pending: true };

describe("partPlacement", () => {
  it("reads a part stored in a stage the workflow no longer has as the first stage, and names it", () => {
    expect(partPlacement(editorial, { stage: "archive" }, NOT_LIVE)).toEqual({
      stage: "writing",
      removedStage: "archive",
    });
    // Whatever its content says: the stored stage decides, not where its content would put it.
    expect(
      partPlacement(editorial, { stage: "archive" }, LIVE_WITH_DRAFT)
    ).toEqual({ stage: "writing", removedStage: "archive" });
  });

  it("names no removed stage for a part in a stage the workflow has", () => {
    for (const stage of editorial.stages) {
      expect(partPlacement(editorial, { stage: stage.name }, NOT_LIVE)).toEqual(
        { stage: stage.name, removedStage: null }
      );
    }
  });

  it("names no removed stage for a part with no review state", () => {
    expect(partPlacement(editorial, null, NOT_LIVE)).toEqual({
      stage: "writing",
      removedStage: null,
    });
    expect(
      partPlacement(editorial, null, { live: true, pending: false })
    ).toEqual({ stage: null, removedStage: null });
  });

  it("gives partStage the placement's stage", () => {
    for (const state of [null, { stage: "legal" }, { stage: "archive" }]) {
      expect(partStage(editorial, state, NOT_LIVE)).toBe(
        partPlacement(editorial, state, NOT_LIVE).stage
      );
    }
  });
});
