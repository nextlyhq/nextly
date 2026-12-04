/**
 * A set of checkboxes (a dropdown taking several) may ask for a number of
 * picks: at least, at most, or between. The server refuses any other count
 * with words that say the rule, and lets an optional field be left alone.
 */
import { describe, expect, it } from "vitest";

import type { FormFieldConfig } from "../types";

import { getValidationErrors, validateFormData } from "./generate-schema";

function toppings(
  limits: { min?: number; max?: number },
  required = true
): FormFieldConfig {
  return {
    name: "toppings",
    label: "Toppings",
    type: "select",
    allowMultiple: true,
    required,
    options: ["ham", "egg", "kale", "corn", "leek"].map(value => ({
      label: value,
      value,
    })),
    choiceLimits: limits,
  };
}

function refusal(field: FormFieldConfig, picked: string[]): string | undefined {
  return getValidationErrors(validateFormData({ toppings: picked }, [field]))
    .toppings;
}

describe("the number of picks a set of checkboxes asks for", () => {
  it("refuses fewer or more than a range, saying the range", () => {
    const field = toppings({ min: 2, max: 3 });
    expect(refusal(field, ["ham"])).toBe("Please choose 2 to 3.");
    expect(refusal(field, ["ham", "egg", "kale", "corn"])).toBe(
      "Please choose 2 to 3."
    );
    expect(refusal(field, ["ham", "egg"])).toBeUndefined();
    expect(refusal(field, ["ham", "egg", "kale"])).toBeUndefined();
  });

  it("says a lower bound alone, an upper bound alone, and an exact count", () => {
    expect(refusal(toppings({ min: 2 }), ["ham"])).toBe(
      "Please choose at least 2."
    );
    expect(refusal(toppings({ max: 2 }), ["ham", "egg", "kale"])).toBe(
      "Please choose no more than 2."
    );
    expect(refusal(toppings({ min: 2, max: 2 }), ["ham"])).toBe(
      "Please choose 2."
    );
  });

  it("counts each choice once, however often it is sent", () => {
    // A post can repeat a value the checkboxes would send once.
    expect(refusal(toppings({ min: 2 }), ["ham", "ham"])).toBe(
      "Please choose at least 2."
    );
  });

  it("counts every answer that is none of its choices as one Other", () => {
    const field = {
      ...toppings({ min: 2 }),
      otherChoice: {},
    } as FormFieldConfig;
    // One box offers Other, so two typed answers are still one pick.
    expect(refusal(field, ["unlisted-a", "unlisted-b"])).toBe(
      "Please choose at least 2."
    );
    expect(refusal(field, ["ham", "something else"])).toBeUndefined();
    // Other picked and its box saying a choice's own words: still two picks.
    expect(refusal(field, ["ham", "ham"])).toBeUndefined();
  });

  it("lets an optional field be left with no picks, but holds any picks to the rule", () => {
    const field = toppings({ min: 2, max: 3 }, false);
    expect(refusal(field, [])).toBeUndefined();
    expect(refusal(field, ["ham"])).toBe("Please choose 2 to 3.");
  });
});
