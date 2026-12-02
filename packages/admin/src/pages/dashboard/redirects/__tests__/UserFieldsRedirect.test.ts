/**
 * Each old user fields address under Users arrives at its own address under
 * Builders: the list at the list, create at create, and a field's edit page
 * at that field's, so a link or bookmark to any of them still lands where it
 * meant to.
 */
import { describe, expect, it } from "vitest";

import { userFieldsAddress } from "../UserFieldsRedirect";

describe("the user fields pages' old addresses", () => {
  it("send the list to the list under Builders", () => {
    expect(userFieldsAddress("/admin/users/fields")).toBe(
      "/admin/builder/user-fields"
    );
    expect(userFieldsAddress("/admin/users/fields/")).toBe(
      "/admin/builder/user-fields"
    );
  });

  it("send create to create under Builders", () => {
    expect(userFieldsAddress("/admin/users/fields/create")).toBe(
      "/admin/builder/user-fields/create"
    );
  });

  it("send a field's edit page to that field's, keeping its id", () => {
    const id = "6f1c2b9e-4a0d-4d7e-9a51-3b8f2c1d0e77";
    expect(userFieldsAddress(`/admin/users/fields/edit/${id}`, id)).toBe(
      `/admin/builder/user-fields/edit/${id}`
    );
  });
});
