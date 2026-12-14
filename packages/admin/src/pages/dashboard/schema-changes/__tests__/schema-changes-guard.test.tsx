// @vitest-environment jsdom
/**
 * The Schema changes page opens for super admins only: anyone else is told
 * they have no access, on the page they asked for; nothing is decided before
 * the permissions answer, and a failed answer is not read as a refusal.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";

import { SchemaChangesGuard } from "../schema-changes-guard";

vi.mock("@admin/hooks/useCurrentUserPermissions", () => ({
  useCurrentUserPermissions: vi.fn(),
}));
vi.mock("@admin/components/shared/loading-frame/screen-outline-for", () => ({
  ScreenOutlineFor: () => <div>outline</div>,
}));
vi.mock("@admin/context/RoutedPathnameContext", () => ({
  useRoutedPathname: () => "/admin/builder/schema-changes",
}));

const mockPermissions = vi.mocked(useCurrentUserPermissions);

function answer(state: {
  isSuperAdmin?: boolean;
  isLoading?: boolean;
  hasAnswer?: boolean;
  error?: Error | null;
}) {
  mockPermissions.mockReturnValue({
    isSuperAdmin: state.isSuperAdmin ?? false,
    isLoading: state.isLoading ?? false,
    hasAnswer: state.hasAnswer ?? true,
    error: state.error ?? null,
    retry: vi.fn(),
  } as unknown as ReturnType<typeof useCurrentUserPermissions>);
}

function draw(): void {
  render(
    <SchemaChangesGuard>
      <p>the changes</p>
    </SchemaChangesGuard>
  );
}

describe("SchemaChangesGuard", () => {
  it("opens the page for a super admin", () => {
    answer({ isSuperAdmin: true });
    draw();
    expect(screen.getByText("the changes")).toBeTruthy();
  });

  it("tells an admin who is not a super admin they have no access", () => {
    // Holding every other permission changes nothing: the page is a super admin's.
    answer({ isSuperAdmin: false });
    draw();
    expect(screen.queryByText("the changes")).toBeNull();
    expect(screen.getByRole("heading").textContent).toMatch(/access/i);
  });

  it("decides nothing while the permissions are on their way", () => {
    answer({ isLoading: true, hasAnswer: false });
    draw();
    expect(screen.queryByText("the changes")).toBeNull();
    expect(screen.getByText("outline")).toBeTruthy();
  });

  it("says the access couldn't be checked when the answer failed, rather than refusing", () => {
    answer({ hasAnswer: false, error: new Error("offline") });
    draw();
    expect(screen.queryByText("the changes")).toBeNull();
    expect(screen.getByText("Couldn't check your access")).toBeTruthy();
  });
});
