import { describe, expect, it } from "vitest";

import { AI_PERMISSION_REFS, AI_PERMISSIONS } from "./permissions";

describe("the AI permissions", () => {
  it("name the preset roles they are for: Use AI for Admin, Editor and Author, the other two for Admin", () => {
    expect(
      Object.fromEntries(
        AI_PERMISSIONS.map(permission => [
          `${permission.action}-${permission.resource}`,
          permission.presets,
        ])
      )
    ).toEqual({
      "use-ai": ["admin", "editor", "author"],
      "run-bulk-ai-jobs": ["admin"],
      "manage-ai-settings": ["admin"],
    });
  });

  it("are the three, stored as use-ai, run-bulk-ai-jobs and manage-ai-settings", () => {
    expect(
      AI_PERMISSIONS.map(permission => [
        `${permission.action}-${permission.resource}`,
        permission.label,
      ])
    ).toEqual([
      ["use-ai", "Use AI"],
      ["run-bulk-ai-jobs", "Run bulk AI jobs"],
      ["manage-ai-settings", "Manage AI settings"],
    ]);
  });

  it("are the ones core is told to check, each one the package contributes", () => {
    const contributed = new Set(
      AI_PERMISSIONS.map(
        permission => `${permission.action}-${permission.resource}`
      )
    );
    expect(
      Object.fromEntries(
        Object.entries(AI_PERMISSION_REFS).map(([key, ref]) => [
          key,
          `${ref.action}-${ref.resource}`,
        ])
      )
    ).toEqual({
      use: "use-ai",
      bulk: "run-bulk-ai-jobs",
      manage: "manage-ai-settings",
    });
    for (const ref of Object.values(AI_PERMISSION_REFS)) {
      expect(contributed.has(`${ref.action}-${ref.resource}`)).toBe(true);
    }
  });
});
