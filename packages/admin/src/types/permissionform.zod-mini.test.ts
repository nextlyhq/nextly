import { describe, it } from "vitest";

import { chainedPermissionForm as chained } from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import {
  createPermissionFormSchema,
  editPermissionFormSchema,
} from "./permissionform";

/**
 * The permission form judges as the chained-API schema did: its names are
 * trimmed before they are required, so spaces alone are refused and the saved
 * value carries none.
 */
describe("permission form schema on zod/mini", () => {
  const inputs = [
    { name: "Publish posts", slug: "publish-posts" },
    { name: "  Publish posts  ", slug: " publish-posts " },
    { name: "", slug: "" },
    { name: "   ", slug: "publish-posts" },
    { name: "Publish posts" },
    { name: 1, slug: null },
    { name: "Publish", slug: "publish", description: "dropped" },
    undefined,
  ];

  it("judges a new permission as the chained schema did", () => {
    expectSameOutcomes(chained, createPermissionFormSchema, inputs);
  });

  it("judges an edited permission as the chained schema did", () => {
    expectSameOutcomes(chained, editPermissionFormSchema, inputs);
  });
});
