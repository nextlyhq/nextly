import { describe, it } from "vitest";

import {
  chainedCollectionNameForm,
  chainedFieldGroupNameForm,
  chainedSingleNameForm,
} from "@admin/test-utils/classic-zod/boundary-schemas";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import {
  collectionNameFormSchema,
  singularNameFormSchema,
} from "../name-form-schemas";

const LONG = "a".repeat(256);

/**
 * The Builder's name forms judge as the chained-API schemas their pages held
 * did. A Single and a field group shared one rule written twice; it is one
 * schema now, held to both.
 */
describe("builder name form schemas on zod/mini", () => {
  it("judges a collection's names as the chained schema did", () => {
    expectSameOutcomes(chainedCollectionNameForm, collectionNameFormSchema, [
      { singularName: "Post", pluralName: "Posts" },
      { singularName: "  Post  ", pluralName: "  Posts " },
      { singularName: "Post" },
      { singularName: "Post", pluralName: "" },
      { singularName: "", pluralName: "Posts" },
      { singularName: "   " },
      { singularName: LONG, pluralName: LONG },
      { singularName: ` ${"a".repeat(255)} ` },
      { singularName: 5 },
      {},
    ]);
  });

  const singularInputs = [
    { singularName: "Home" },
    { singularName: "  Home  " },
    { singularName: "   " },
    { singularName: "" },
    { singularName: LONG },
    { singularName: "a".repeat(255) },
    { singularName: "Home", slug: "dropped" },
    { singularName: null },
    {},
  ];

  it("judges a Single's name as the chained schema did", () => {
    expectSameOutcomes(
      chainedSingleNameForm,
      singularNameFormSchema,
      singularInputs
    );
  });

  it("judges a field group's name as the chained schema did", () => {
    expectSameOutcomes(
      chainedFieldGroupNameForm,
      singularNameFormSchema,
      singularInputs
    );
  });
});
