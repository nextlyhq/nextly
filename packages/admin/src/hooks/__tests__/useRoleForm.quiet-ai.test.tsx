/**
 * The roles screen while AI is turned off: the permissions a plugin kept
 * quiet for AI declared are not listed, and come back when AI is on. Every
 * other plugin's and core's stay listed, and the role's stored grants are
 * untouched: loading writes nothing, and a save sends the hidden grants back
 * as they were.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { AIStatus } from "nextly/ai-contract";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@admin/lib/api/protectedApi", () => ({
  protectedApi: { get: vi.fn() },
}));

vi.mock("@admin/lib/navigation", () => ({ navigateTo: vi.fn() }));

vi.mock("@admin/components/ui", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("@admin/services/aiApi", () => ({
  aiApi: { getAIStatus: vi.fn() },
}));

vi.mock("../../services/roleApi", () => ({
  roleApi: {
    getRoleDetails: vi.fn(),
    updateRole: vi.fn(async () => undefined),
    updateRolePermissions: vi.fn(async () => undefined),
    createRole: vi.fn(async () => undefined),
    fetchRoles: vi.fn(),
  },
}));

import { protectedApi } from "@admin/lib/api/protectedApi";
import { aiApi } from "@admin/services/aiApi";

import { roleApi } from "../../services/roleApi";
import { useRoleForm } from "../useRoleForm";

const AI_PLUGIN = "@nextlyhq/plugin-ai";

/** Every permission, as `GET /permissions` lists them. */
const LISTED = [
  { id: "use-ai", action: "use", resource: "ai", owner: AI_PLUGIN },
  {
    id: "run-bulk-ai-jobs",
    action: "run",
    resource: "bulk-ai-jobs",
    owner: AI_PLUGIN,
  },
  {
    id: "manage-ai-settings",
    action: "manage",
    resource: "ai-settings",
    owner: AI_PLUGIN,
  },
  // A plugin the config turned off for its own reasons: not quiet for AI.
  {
    id: "export-submissions",
    action: "export",
    resource: "submissions",
    owner: "@acme/forms-off",
  },
  {
    id: "manage-redirects",
    action: "manage",
    resource: "redirects",
    owner: "@nextlyhq/plugin-seo",
  },
  {
    id: "manage-api-keys",
    action: "manage",
    resource: "api-keys",
    owner: null,
  },
].map(p => ({ ...p, name: p.id, description: null }));

const AI_IDS = ["use-ai", "run-bulk-ai-jobs", "manage-ai-settings"];

/** What the screen lists while AI is off: every permission but the AI ones. */
const SHOWN_WHILE_OFF = [
  "export-submissions",
  "manage-api-keys",
  "manage-redirects",
];

const NO_ROLES = {
  fast: false,
  writer: false,
  vision: false,
  embedding: false,
  image: false,
};
const NO_PERMISSIONS = { use: false, bulk: false, manage: false };

const TURNED_OFF: AIStatus = {
  configured: false,
  reason: "turned-off",
  quietPlugins: [AI_PLUGIN],
  roles: NO_ROLES,
  permissions: NO_PERMISSIONS,
  tasks: [],
};

const ON: AIStatus = {
  configured: true,
  roles: NO_ROLES,
  permissions: NO_PERMISSIONS,
  tasks: [],
};

function render(roleId?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(() => useRoleForm(roleId), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

/** Every permission the screen lists: its plugin groups' and the grid's. */
function listed(current: ReturnType<typeof useRoleForm>): string[] {
  return [
    ...current.pluginGroups.flatMap(group => [
      ...group.rows.flatMap(row => row.permissions.map(p => p.id)),
      ...group.permissions.map(p => p.id),
    ]),
    ...current.otherPermissions.map(p => p.id),
  ].sort();
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(roleApi.fetchRoles).mockResolvedValue({ items: [] } as never);
  vi.mocked(protectedApi.get).mockImplementation(async path =>
    String(path).startsWith("/permissions")
      ? { items: LISTED, meta: { hasNext: false } }
      : { items: [] }
  );
  // A role holding every AI permission and one other.
  vi.mocked(roleApi.getRoleDetails).mockResolvedValue({
    role: {
      id: "role-1",
      roleName: "Content team",
      slug: "content-team",
      description: "",
      type: "Custom",
      permissions: [...AI_IDS, "manage-redirects"],
    },
    childRoleIds: [],
    childRolePermissionsMap: {},
  } as never);
});

describe("the roles screen while AI is turned off", () => {
  it("does not list the permissions of the plugin kept quiet, and lists every other", async () => {
    vi.mocked(aiApi.getAIStatus).mockResolvedValue(TURNED_OFF);
    const { result } = render();

    await waitFor(() =>
      expect(listed(result.current)).toEqual(SHOWN_WHILE_OFF)
    );
  });

  it("lists them again when AI is on", async () => {
    vi.mocked(aiApi.getAIStatus).mockResolvedValue(ON);
    const { result } = render();

    await waitFor(() =>
      expect(listed(result.current)).toEqual(LISTED.map(p => p.id).sort())
    );
  });

  it("keeps the role's grants of them: loading writes nothing, and a save sends them back", async () => {
    vi.mocked(aiApi.getAIStatus).mockResolvedValue(TURNED_OFF);
    const { result } = render("role-1");

    // Hidden from the screen once both the list and the status are in: the
    // list is read whole, so an empty one before it loads cannot pass.
    await waitFor(() =>
      expect(listed(result.current)).toEqual(SHOWN_WHILE_OFF)
    );
    await waitFor(() =>
      expect(result.current.form.getValues("permissions")).toEqual([
        ...AI_IDS,
        "manage-redirects",
      ])
    );
    expect(roleApi.updateRole).not.toHaveBeenCalled();
    expect(roleApi.updateRolePermissions).not.toHaveBeenCalled();

    await act(async () => {
      await result.current.onSubmit();
    });
    expect(roleApi.updateRolePermissions).toHaveBeenCalledWith(
      "role-1",
      [...AI_IDS, "manage-redirects"],
      [...AI_IDS, "manage-redirects"]
    );
  });
});
