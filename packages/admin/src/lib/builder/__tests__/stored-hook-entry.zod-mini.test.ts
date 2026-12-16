import { describe, it } from "vitest";

import { chainedStoredHookEntry as chained } from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { storedHookEntry } from "../stored-hook-summary";

/** A stored hook entry reads as the chained-API schema read it. */
describe("stored hook entry schema on zod/mini", () => {
  it("reads every entry as the chained schema did", () => {
    const entry = {
      hookId: "auto-slug",
      hookType: "beforeChange",
      enabled: true,
      order: 0,
    };
    expectSameOutcomes(chained, storedHookEntry, [
      entry,
      { ...entry, config: { sourceField: "title" } },
      { ...entry, config: {} },
      { ...entry, hookType: "beforeOperation", extra: "dropped" },
      { ...entry, config: undefined },
      { ...entry, config: null },
      { ...entry, config: ["title"] },
      { ...entry, enabled: "yes" },
      { ...entry, order: "1" },
      { hookId: "auto-slug" },
      null,
      "auto-slug",
    ]);
  });
});
