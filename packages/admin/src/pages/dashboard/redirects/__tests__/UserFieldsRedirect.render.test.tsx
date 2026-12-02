/**
 * The redirect from an old user fields address keeps the query and hash it
 * was opened with, and replaces the old address in the history, so Back
 * does not land on it again.
 */
import { render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const params = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock("@admin/hooks/useRouter", () => ({
  useRouter: () => ({ route: { params: params.value } }),
}));

import UserFieldsRedirect from "../UserFieldsRedirect";

afterEach(() => {
  window.history.replaceState(null, "", "/");
  params.value = {};
});

describe("the user fields redirect", () => {
  it("keeps the query and hash, and replaces the old address", () => {
    window.history.pushState(null, "", "/admin/users/fields?from=builders#top");
    const before = window.history.length;
    render(<UserFieldsRedirect />);
    expect(
      `${window.location.pathname}${window.location.search}${window.location.hash}`
    ).toBe("/admin/builder/user-fields?from=builders#top");
    expect(window.history.length).toBe(before);
  });

  it("sends a field's old edit address to its own, by its id", () => {
    const id = "6f1c2b9e-4a0d-4d7e-9a51-3b8f2c1d0e77";
    params.value = { id };
    window.history.pushState(null, "", `/admin/users/fields/edit/${id}`);
    render(<UserFieldsRedirect />);
    expect(window.location.pathname).toBe(
      `/admin/builder/user-fields/edit/${id}`
    );
  });
});
