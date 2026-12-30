/**
 * The groups and pages a plugin hosts in Settings are checked at boot: a
 * malformed one, a page under a group its plugin does not declare, and two
 * pages at one address stop the start, naming the plugin; a well-formed set
 * boots, and is published to the admin field by field.
 */
import { describe, expect, it } from "vitest";

import { NextlyError } from "../errors/nextly-error";

import { buildPluginAdminMeta } from "./admin-meta";
import type { PluginDefinition } from "./plugin-context";
import { pluginSettingsPageAddress } from "./plugin-slug";
import { validatePluginMenus } from "./validate-menus";
import { validatePluginSettingsPages } from "./validate-settings-pages";

function plugin(name: string, admin: unknown): PluginDefinition {
  return {
    name,
    version: "1.0.0",
    nextly: "*",
    contributes: { admin },
  } as unknown as PluginDefinition;
}

const tools = { id: "tools", label: "Tools", after: "people" };
const keysPage = {
  group: "tools",
  path: "keys",
  label: "Keys",
  component: "@acme/x/admin#Keys",
};

/** The reason a refused boot gives, from the error's log context. */
function refusal(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof NextlyError) {
      return { reason: error.logContext?.reason, message: error.logMessage };
    }
    throw error;
  }
  return undefined;
}

describe("validatePluginSettingsPages", () => {
  it("boots a plugin hosting a page in a group of its own", () => {
    expect(() =>
      validatePluginSettingsPages([
        plugin("@acme/x", {
          settingsGroups: [tools],
          settingsPages: [keysPage],
        }),
      ])
    ).not.toThrow();
  });

  it("boots two plugins declaring one group, each with its own page", () => {
    expect(() =>
      validatePluginSettingsPages([
        plugin("@acme/x", {
          settingsGroups: [tools],
          settingsPages: [keysPage],
        }),
        plugin("@acme/y", {
          settingsGroups: [{ id: "tools", label: "Tools" }],
          settingsPages: [{ ...keysPage, path: "apps" }],
        }),
      ])
    ).not.toThrow();
  });

  it.each([
    [
      "an id with a capital",
      { id: "Tools", label: "Tools" },
      "settings-group-id-invalid",
    ],
    [
      "an id with a slash",
      { id: "a/b", label: "A" },
      "settings-group-id-invalid",
    ],
    [
      "an id that is not text",
      { id: 3, label: "A" },
      "settings-group-id-invalid",
    ],
    [
      "an id core's own Settings pages use",
      { id: "webhooks", label: "Hooks" },
      "settings-group-id-taken",
    ],
    // A removed core page's segment stays taken, so no plugin answers an
    // address that once opened something else.
    [
      "an id a removed core page used",
      { id: "image-sizes", label: "Image sizes" },
      "settings-group-id-taken",
    ],
    ["no label", { id: "tools", label: " " }, "settings-group-label-missing"],
    [
      "an after that is not text",
      { id: "tools", label: "Tools", after: 1 },
      "settings-group-after-invalid",
    ],
  ])("refuses a group with %s", (_case, group, reason) => {
    expect(
      refusal(() =>
        validatePluginSettingsPages([
          plugin("@acme/x", { settingsGroups: [group] }),
        ])
      )
    ).toMatchObject({ reason, message: expect.stringContaining("@acme/x") });
  });

  it("refuses a group one plugin declares twice", () => {
    expect(
      refusal(() =>
        validatePluginSettingsPages([
          plugin("@acme/x", { settingsGroups: [tools, tools] }),
        ])
      )
    ).toMatchObject({ reason: "settings-group-duplicate" });
  });

  it("refuses a page under a group its own plugin does not declare, though another does", () => {
    const outcome = refusal(() =>
      validatePluginSettingsPages([
        plugin("@acme/x", { settingsGroups: [tools] }),
        plugin("@acme/y", { settingsPages: [keysPage] }),
      ])
    );
    expect(outcome).toMatchObject({
      reason: "settings-page-invalid",
      message: expect.stringContaining('Plugin "@acme/y"'),
    });
    expect(outcome).toMatchObject({
      message: expect.stringContaining('names group "tools"'),
    });
  });

  it.each([
    ["a path with a slash", { path: "keys/edit" }],
    ["a path with a capital", { path: "Keys" }],
    ["no label", { label: "" }],
    ["no component", { component: undefined }],
    ["an icon that is not a name", { icon: 4 }],
    ["an order that is not a number", { order: "1" }],
  ])("refuses a page with %s", (_case, change) => {
    expect(
      refusal(() =>
        validatePluginSettingsPages([
          plugin("@acme/x", {
            settingsGroups: [tools],
            settingsPages: [{ ...keysPage, ...change }],
          }),
        ])
      )
    ).toMatchObject({ reason: "settings-page-invalid" });
  });

  it("refuses two plugins hosting a page at one address, naming both", () => {
    const outcome = refusal(() =>
      validatePluginSettingsPages([
        plugin("@acme/x", {
          settingsGroups: [tools],
          settingsPages: [keysPage],
        }),
        plugin("@acme/y", {
          settingsGroups: [tools],
          settingsPages: [keysPage],
        }),
      ])
    );
    expect(outcome).toMatchObject({
      reason: "settings-page-address-taken",
      message: expect.stringContaining('"@acme/x" and "@acme/y"'),
    });
    expect(outcome).toMatchObject({
      message: expect.stringContaining("/admin/settings/tools/keys"),
    });
  });

  it("refuses one plugin hosting two pages at one address", () => {
    expect(
      refusal(() =>
        validatePluginSettingsPages([
          plugin("@acme/x", {
            settingsGroups: [tools],
            settingsPages: [keysPage, { ...keysPage, label: "Keys again" }],
          }),
        ])
      )
    ).toMatchObject({ reason: "settings-page-address-taken" });
  });
});

describe("the group core's AI access page sits in", () => {
  // `@nextlyhq/plugin-ai`'s own three pages, by address.
  const ai = { id: "ai", label: "AI", after: "people" };
  const aiPage = (path: string) => ({
    group: "ai",
    path,
    label: path,
    component: `@acme/ai/admin#${path}`,
  });

  it("stays open to plugins: one hosting Models, Usage and Instructions there boots", () => {
    expect(() =>
      validatePluginSettingsPages([
        plugin("@acme/ai", {
          settingsGroups: [ai],
          settingsPages: ["models", "usage", "instructions"].map(aiPage),
        }),
      ])
    ).not.toThrow();
  });

  it("keeps core's page's own address: a plugin's page at it is refused, naming both", () => {
    expect(
      refusal(() =>
        validatePluginSettingsPages([
          plugin("@acme/ai", {
            settingsGroups: [ai],
            settingsPages: [aiPage("models"), aiPage("access")],
          }),
        ])
      )
    ).toMatchObject({
      reason: "settings-page-address-taken",
      message: expect.stringMatching(
        /"@acme\/ai".*\/admin\/settings\/ai\/access/
      ),
    });
  });
});

describe("the boot's menu check", () => {
  it("checks the pages hosted in Settings with the rest", () => {
    expect(
      refusal(() =>
        validatePluginMenus([plugin("@acme/y", { settingsPages: [keysPage] })])
      )
    ).toMatchObject({ reason: "settings-page-invalid" });
  });

  it("refuses a hosted page whose requiredPermission nobody holds", () => {
    expect(
      refusal(() =>
        validatePluginMenus([
          plugin("@acme/x", {
            settingsGroups: [tools],
            settingsPages: [{ ...keysPage, requiredPermission: [] }],
          }),
        ])
      )
    ).toMatchObject({
      reason: "admin-permission-list-invalid",
      message: expect.stringContaining('a settings page ("keys")'),
    });
  });
});

describe("a hosted page's address", () => {
  it("is under Settings, by its group and path", () => {
    expect(pluginSettingsPageAddress("tools", "keys")).toBe(
      "/admin/settings/tools/keys"
    );
  });
});

describe("the admin metadata", () => {
  it("publishes an enabled plugin's groups and pages, field by field", () => {
    const [meta] = buildPluginAdminMeta(
      [
        plugin("@acme/x", {
          settingsGroups: [{ ...tools, extra: "not published" }],
          settingsPages: [
            {
              ...keysPage,
              icon: "Key",
              order: 5,
              requiredPermission: "manage-keys",
              extra: "not published",
            },
          ],
        }),
      ],
      undefined
    );
    expect(meta.settingsGroups).toEqual([tools]);
    expect(meta.settingsPages).toEqual([
      { ...keysPage, icon: "Key", order: 5, requiredPermission: "manage-keys" },
    ]);
  });

  it("publishes none for a disabled plugin, whose pages are not drawn", () => {
    const disabled = {
      ...plugin("@acme/x", {
        settingsGroups: [tools],
        settingsPages: [keysPage],
      }),
      enabled: false,
    } as PluginDefinition;
    const [meta] = buildPluginAdminMeta([disabled], undefined);
    expect(meta).not.toHaveProperty("settingsGroups");
    expect(meta).not.toHaveProperty("settingsPages");
    // Its groups' ids alone, so the admin can say the plugin is turned off.
    expect(meta?.settingsGroupIds).toEqual(["tools"]);
  });
});
