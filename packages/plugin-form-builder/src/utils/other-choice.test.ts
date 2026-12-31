/**
 * The "Other" choice of a radio list or a set of checkboxes: which fields
 * offer it, what a post sends for it, and which answers are kept.
 *
 * The answer kept is what the visitor typed, so a send reads naturally in the
 * submissions list, an email and an export. A form sent with no script sends
 * the Other tick and its box apart, which a page's post folds into that one
 * answer before it is checked.
 */
import { describe, expect, it } from "vitest";

import type { AnyFormField } from "../types";

import { validateFormData, getValidationIssues } from "./generate-schema";
import {
  OTHER_ANSWER_LIMIT,
  OTHER_VALUE,
  foldOtherAnswer,
  otherChoiceOf,
  otherTextName,
} from "./other-choice";

const radio = (extras: Record<string, unknown> = {}): AnyFormField =>
  ({
    type: "radio",
    name: "colour",
    label: "Colour",
    options: [
      { label: "Red", value: "red" },
      { label: "Blue", value: "blue" },
    ],
    ...extras,
  }) as AnyFormField;

const checkboxes = (extras: Record<string, unknown> = {}): AnyFormField =>
  ({
    type: "select",
    name: "extras",
    label: "Extras",
    allowMultiple: true,
    options: [
      { label: "Milk", value: "milk" },
      { label: "Sugar", value: "sugar" },
    ],
    ...extras,
  }) as AnyFormField;

describe("which fields offer Other", () => {
  it("is a radio list's or a set of checkboxes', with its words", () => {
    expect(otherChoiceOf(radio({ otherChoice: {} }))).toEqual({
      label: "Other",
      placeholder: "Please say",
    });
    expect(
      otherChoiceOf(
        checkboxes({
          otherChoice: { label: "Something else", placeholder: "Tell us" },
        })
      )
    ).toEqual({ label: "Something else", placeholder: "Tell us" });
  });

  it("is never a one-choice dropdown's, nor a field's that didn't ask", () => {
    expect(
      otherChoiceOf(checkboxes({ allowMultiple: false, otherChoice: {} }))
    ).toBeUndefined();
    expect(otherChoiceOf(radio())).toBeUndefined();
  });

  it("names its box after its field", () => {
    expect(otherTextName("colour")).toBe("colour:other");
  });
});

describe("a post's Other tick and box, folded into one answer", () => {
  it("keeps what was typed where Other was ticked", () => {
    expect(foldOtherAnswer([OTHER_VALUE], "  Green ")).toEqual(["Green"]);
    expect(foldOtherAnswer(["milk", OTHER_VALUE], "Honey")).toEqual([
      "milk",
      "Honey",
    ]);
  });

  it("counts typed words as Other where nothing was picked", () => {
    expect(foldOtherAnswer([], "Green")).toEqual(["Green"]);
  });

  it("keeps a pick, and drops the box, where Other wasn't ticked", () => {
    expect(foldOtherAnswer(["red"], "Green")).toEqual(["red"]);
  });

  it("keeps the tick where nothing was typed, so the answer is refused", () => {
    expect(foldOtherAnswer([OTHER_VALUE], "   ")).toEqual([OTHER_VALUE]);
    expect(foldOtherAnswer([OTHER_VALUE], undefined)).toEqual([OTHER_VALUE]);
  });

  it("leaves a post with no box as it was", () => {
    expect(foldOtherAnswer(["red"], undefined)).toEqual(["red"]);
    expect(foldOtherAnswer([], undefined)).toEqual([]);
  });
});

describe("the answers a field with Other keeps", () => {
  it("keeps a radio list's typed answer, trimmed", () => {
    const fields = [radio({ otherChoice: {} })];
    const result = validateFormData({ colour: "  Green " }, fields);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ colour: "Green" });
  });

  it("keeps a set of checkboxes' typed answer beside its picks", () => {
    const fields = [checkboxes({ otherChoice: {} })];
    const result = validateFormData({ extras: ["milk", "Honey"] }, fields);
    expect(result.success).toBe(true);
    expect(result.data).toEqual({ extras: ["milk", "Honey"] });
  });

  it("refuses Other ticked with nothing typed, in plain words", () => {
    const fields = [radio({ otherChoice: {} })];
    const result = validateFormData({ colour: OTHER_VALUE }, fields);
    expect(result.success).toBe(false);
    expect(getValidationIssues(result, { colour: OTHER_VALUE })).toEqual([
      {
        path: "colour",
        code: "INVALID",
        message: "Please say what your other answer is.",
      },
    ]);
  });

  it(`refuses a typed answer longer than ${String(OTHER_ANSWER_LIMIT)} characters`, () => {
    const fields = [radio({ otherChoice: {} })];
    const long = "a".repeat(OTHER_ANSWER_LIMIT + 1);
    const result = validateFormData({ colour: long }, fields);
    expect(result.success).toBe(false);
    expect(getValidationIssues(result, { colour: long })[0]?.message).toBe(
      `Please keep your other answer to ${String(OTHER_ANSWER_LIMIT)} characters.`
    );
    // The control: one at the limit is kept.
    expect(
      validateFormData({ colour: "a".repeat(OTHER_ANSWER_LIMIT) }, fields)
        .success
    ).toBe(true);
  });

  it("still refuses an answer that isn't a choice where Other isn't offered", () => {
    expect(validateFormData({ colour: "Green" }, [radio()]).success).toBe(
      false
    );
    expect(
      validateFormData({ extras: ["Honey"] }, [checkboxes()]).success
    ).toBe(false);
  });
});
