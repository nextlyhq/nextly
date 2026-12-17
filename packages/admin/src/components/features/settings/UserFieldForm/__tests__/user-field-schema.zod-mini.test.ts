import { describe, it } from "vitest";

import { chainedUserFieldSchema } from "@admin/test-utils/classic-zod/user-field-schema";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import {
  buildUserFieldSchema,
  DEFAULT_VALUES,
} from "../schemas/userFieldSchema";

/**
 * The user field form judges as the chained-API schema it replaced did: the
 * generated name's length and pattern (create only), the label's bounds, an
 * optional text held as "", and every refinement — a reserved name, options a
 * choice needs, duplicate option values, and bounds that are not numbers or
 * that cross.
 */
const field = { ...DEFAULT_VALUES, label: "Team", name: "team" };

const shared = [
  field,
  { ...field, placeholder: "e.g. Engines", description: "" },
  { ...field, placeholder: undefined, description: undefined },
  { ...field, label: "" },
  { ...field, label: "a".repeat(256) },
  { ...field, type: "" },
  { ...field, name: "Team Name" },
  { ...field, name: "a".repeat(65) },
  { ...field, name: "" },
  { ...field, name: "email" },
  { ...field, name: "IsActive" },
  { ...field, type: "select", options: [] },
  {
    ...field,
    type: "select",
    options: [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ],
  },
  {
    ...field,
    type: "radio",
    options: [
      { label: "A", value: "a" },
      { label: "Also A", value: "a" },
      { label: "B", value: "b" },
      { label: "Also B", value: "b" },
    ],
  },
  { ...field, type: "select", options: [{ label: " ", value: "a" }] },
  { ...field, minLength: "2", maxLength: "10" },
  { ...field, minLength: "10", maxLength: "2" },
  { ...field, minLength: "1.5", maxLength: "0" },
  { ...field, minLength: "-1", maxLength: "x" },
  { ...field, type: "number", minValue: "1.5", maxValue: "2" },
  { ...field, type: "number", minValue: "5", maxValue: "1" },
  { ...field, type: "number", minValue: "x", maxValue: "" },
  { ...field, type: "checkbox", minLength: "10", maxLength: "2" },
  { ...field, required: "yes", isActive: undefined },
  { ...field, extra: "dropped" },
  {},
];

describe("user field schema on zod/mini", () => {
  it("judges a new field as the chained schema did", () => {
    expectSameOutcomes(
      chainedUserFieldSchema("create"),
      buildUserFieldSchema("create"),
      shared
    );
  });

  it("judges an edited field as the chained schema did", () => {
    expectSameOutcomes(
      chainedUserFieldSchema("edit"),
      buildUserFieldSchema("edit"),
      shared
    );
  });
});
