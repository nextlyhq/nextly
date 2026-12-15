import { describe, it } from "vitest";

import { chainedUserFormSchema } from "@admin/test-utils/classic-zod/user-form";
import { expectSameOutcomes } from "@admin/test-utils/same-outcome";

import { createUserFormSchema, editUserFormSchema } from "./userform";

/**
 * The user forms judge as the chained-API schemas they replaced did: names
 * and addresses trimmed before they are checked, the email format, a URL or a
 * media path for the avatar (or none), a role required by the refinement, each
 * unmet password rule as its own issue, the sign-in method's default, and the
 * custom user fields passing through untouched.
 */
const person = {
  fullName: "Ada Lovelace",
  email: "ada@example.com",
  roles: ["editor"],
};

const shared = [
  person,
  { ...person, fullName: "  Ada  ", email: "  ada@example.com  " },
  { ...person, avatarUrl: "https://cdn.example.com/ada.png" },
  { ...person, avatarUrl: "/uploads/ada.png" },
  { ...person, avatarUrl: "" },
  { ...person, avatarUrl: "   " },
  { ...person, avatarUrl: "ada.png" },
  { ...person, active: false },
  { ...person, active: "yes" },
  { ...person, customFields: { team: "Engines" }, department: "R&D" },
  { ...person, fullName: "" },
  { ...person, fullName: "   " },
  { ...person, email: "ada@example" },
  { ...person, email: "" },
  { ...person, roles: [] },
  { ...person, roles: undefined },
  { ...person, roles: [""] },
  { fullName: "Ada", email: "ada@example.com" },
  {},
];

describe("user form schemas on zod/mini", () => {
  it("judges a new account as the chained schema did", () => {
    expectSameOutcomes(chainedUserFormSchema(false), createUserFormSchema, [
      ...shared,
      { ...person, signInMethod: "invite" },
      { ...person, signInMethod: "password", password: "Passw0rd-x" },
      { ...person, signInMethod: "password", password: "" },
      { ...person, signInMethod: "password" },
      { ...person, signInMethod: "password", password: "password" },
      { ...person, signInMethod: "password", password: "short" },
      { ...person, signInMethod: "email" },
      { ...person, password: "short" },
    ]);
  });

  it("judges an edited account as the chained schema did", () => {
    expectSameOutcomes(chainedUserFormSchema(true), editUserFormSchema, [
      ...shared,
      { ...person, password: "" },
      { ...person, password: "Passw0rd-x" },
      { ...person, password: "password" },
      { ...person, password: "short" },
      { ...person, password: " Passw0rd-x " },
      { ...person, password: 12345678 },
      { ...person, signInMethod: "password" },
    ]);
  });
});
