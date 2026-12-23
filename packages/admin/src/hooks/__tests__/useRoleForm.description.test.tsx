/**
 * A role's description is saved as it is stored.
 *
 * The role form loads the role through the real role API and saves it back
 * through it, so only the transport stands in here: a fallback label put into
 * the loaded role would reach the form's value and the save, and a rename
 * alone would then send a description nobody wrote.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetcherSpy } = vi.hoisted(() => ({ fetcherSpy: vi.fn() }));

vi.mock("../../lib/api/fetcher", () => ({ fetcher: fetcherSpy }));

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get: vi.fn(async () => ({ items: [] })) },
}));

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

vi.mock("@admin/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { roleApi } from "../../services/roleApi";
import { useRoleForm } from "../useRoleForm";

/** The stored role, as `GET /roles/:id` returns it. */
function storedRole(description: string | undefined) {
  return {
    id: "role-1",
    name: "Editors",
    slug: "editors",
    level: 0,
    isSystem: false,
    ...(description === undefined ? {} : { description }),
  };
}

/** Answers the role API's reads, and records its writes. */
function serve(description: string | undefined): void {
  fetcherSpy.mockImplementation(
    async (url: string, init?: { method?: string }) => {
      if (init?.method) return { message: "ok", item: { id: "role-1" } };
      if (url === "/roles/role-1") return storedRole(description);
      if (url === "/roles/role-1/permissions") return { permissions: [] };
      if (url === "/roles/role-1/parents") return { roles: [] };
      return { items: [], meta: {} };
    }
  );
}

/** The body the save sent to `PATCH /roles/role-1`. */
function detailsSaved(): Record<string, unknown> {
  const call = fetcherSpy.mock.calls.find(
    ([url, init]) =>
      url === "/roles/role-1" &&
      (init as { method?: string } | undefined)?.method === "PATCH"
  );
  expect(call, "the role's details were saved").toBeDefined();
  return JSON.parse((call![1] as { body: string }).body) as Record<
    string,
    unknown
  >;
}

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** Load the role into the form, rename it, and save. */
async function renameAndSave(): Promise<void> {
  const { result } = renderHook(() => useRoleForm("role-1"), { wrapper });
  await waitFor(() =>
    expect(result.current.form.getValues("name")).toBe("Editors")
  );
  act(() => {
    result.current.form.setValue("name", "Content editors");
  });
  await act(async () => {
    await result.current.onSubmit();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a role's description, loaded and saved", () => {
  it("reads an empty description as empty, not as a label", async () => {
    serve("");
    const role = await roleApi.getRoleById("role-1");
    expect(role.description).toBe("");
  });

  it("reads a role with no description as empty", async () => {
    serve(undefined);
    const role = await roleApi.getRoleById("role-1");
    expect(role.description).toBe("");
  });

  it("sends an empty description back empty when only the name is edited", async () => {
    serve("");
    await renameAndSave();
    const sent = detailsSaved();
    expect(sent.name).toBe("Content editors");
    expect(sent.description).toBe("");
  });

  it("sends a written description back as it was", async () => {
    // POSITIVE CONTROL: the save does carry the description, so the empty
    // value above is the stored one and not a field the save leaves out.
    serve("Writes and edits posts");
    await renameAndSave();
    expect(detailsSaved().description).toBe("Writes and edits posts");
  });
});
