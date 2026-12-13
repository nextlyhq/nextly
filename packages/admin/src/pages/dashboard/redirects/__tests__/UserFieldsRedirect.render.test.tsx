/**
 * The user fields page's other addresses (the old create and edit pages, and
 * where the page was under Users) all arrive at the page, keeping the query
 * and hash they were opened with, and replace the old address in the
 * history, so Back does not land on it again.
 */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import UserFieldsRedirect from "../UserFieldsRedirect";

afterEach(() => {
  window.history.replaceState(null, "", "/");
});

const here = () =>
  `${window.location.pathname}${window.location.search}${window.location.hash}`;

describe("the user fields redirect", () => {
  it.each([
    "/admin/users/fields",
    "/admin/users/fields/create",
    "/admin/users/fields/edit/6f1c2b9e-4a0d-4d7e-9a51-3b8f2c1d0e77",
    "/admin/builder/user-fields/create",
    "/admin/builder/user-fields/edit/6f1c2b9e-4a0d-4d7e-9a51-3b8f2c1d0e77",
  ])("sends %s to the page", address => {
    window.history.pushState(null, "", address);
    render(<UserFieldsRedirect />);
    expect(here()).toBe("/admin/builder/user-fields");
  });

  it("keeps the query and hash, and replaces the old address", () => {
    window.history.pushState(null, "", "/admin/users/fields?from=builders#top");
    const before = window.history.length;
    render(<UserFieldsRedirect />);
    expect(here()).toBe("/admin/builder/user-fields?from=builders#top");
    expect(window.history.length).toBe(before);
  });
});
