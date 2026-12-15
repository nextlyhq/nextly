import { describe, it } from "vitest";

import { chainedAxeAnswer as chained } from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { axeAnswer } from "../accessibility";

/** An axe answer reads as the chained-API schema it replaced read it. */
describe("axe answer schema on zod/mini", () => {
  it("reads every answer as the chained schema did", () => {
    const violation = {
      id: "label",
      impact: "serious",
      help: "Form elements must have labels",
      nodes: [{}, {}],
    };
    expectSameOutcomes(chained, axeAnswer, [
      { violations: [] },
      { violations: [violation] },
      { violations: [{ ...violation, impact: null }] },
      { violations: [{ id: "x", help: "y", nodes: [] }] },
      { violations: [violation], passes: [], incomplete: [] },
      { violations: [{ ...violation, impact: "fatal" }] },
      { violations: [{ ...violation, nodes: "two" }] },
      { violations: [{ id: 1, help: 2, nodes: [] }] },
      { violations: "none" },
      {},
      null,
    ]);
  });
});
