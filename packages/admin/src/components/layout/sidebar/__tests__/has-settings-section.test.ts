import { describe, expect, it } from "vitest";

import { buildCapabilities } from "@admin/hooks/useCurrentUserPermissions";

import {
  canAccessApiKeys,
  canAccessWebhooks,
  hasSettingsSection,
} from "../lib/has-settings-section";

const only =
  (...grants: string[]) =>
  (slug: string) =>
    grants.includes(slug);

const NONE = {
  canViewSettings: false,
  canViewUsers: false,
  canViewRoles: false,
};

describe("canAccessApiKeys", () => {
  it("admits the grants that open the list", () => {
    expect(canAccessApiKeys(only("read-api-keys"))).toBe(true);
    expect(canAccessApiKeys(only("update-api-keys"))).toBe(true);
  });

  /**
   * These act through the API without listing, and the panel's only api-key
   * entry is the list — so treating them as access showed a link that turned
   * the reader away.
   */
  it("refuses the grants that cannot list", () => {
    expect(canAccessApiKeys(only("create-api-keys"))).toBe(false);
    expect(canAccessApiKeys(only("delete-api-keys"))).toBe(false);
  });
});

describe("canAccessWebhooks", () => {
  it("admits any grant the list route accepts", () => {
    for (const grant of [
      "read-webhooks",
      "update-webhooks",
      "create-webhooks",
    ]) {
      expect(canAccessWebhooks(only(grant)), grant).toBe(true);
    }
  });

  it("refuses a reader holding none of them", () => {
    expect(canAccessWebhooks(only("read-users"))).toBe(false);
  });
});

describe("hasSettingsSection", () => {
  const settled = { isPending: false, hasPermission: only() };

  it("hides the entry from a reader with no way in", () => {
    expect(hasSettingsSection(NONE, settled)).toBe(false);
  });

  it("shows the entry to that reader where the panel lists a page open to everyone", () => {
    expect(hasSettingsSection(NONE, { ...settled, openToEveryone: true })).toBe(
      true
    );
  });

  /**
   * Shown while the grants resolve, matching the rest of the rail: an entry
   * appearing a moment after the page settles reads as the UI changing its
   * mind, and every destination refuses on its own anyway.
   */
  it("shows it while permissions are still loading", () => {
    expect(hasSettingsSection(NONE, { ...settled, isPending: true })).toBe(
      true
    );
  });

  it.each(["canViewSettings", "canViewUsers", "canViewRoles"] as const)(
    "shows it for a reader holding %s alone",
    capability => {
      expect(hasSettingsSection({ ...NONE, [capability]: true }, settled)).toBe(
        true
      );
    }
  );

  /**
   * The two that arrive as permissions rather than capabilities. A reader whose
   * only access is the API-keys or webhooks screen still needs the icon, or the
   * destination they can open has no route to it.
   */
  it("shows it for an api-key or webhook grant alone", () => {
    expect(
      hasSettingsSection(NONE, {
        ...settled,
        hasPermission: only("read-api-keys"),
      })
    ).toBe(true);
    expect(
      hasSettingsSection(NONE, {
        ...settled,
        hasPermission: only("read-webhooks"),
      })
    ).toBe(true);
  });

  it("is not revealed by an api-key grant that opens nothing", () => {
    expect(
      hasSettingsSection(NONE, {
        ...settled,
        hasPermission: only("create-api-keys"),
      })
    ).toBe(false);
  });

  /**
   * A plugin may place an item inside Settings or Users, behind a permission
   * of its own. A reader who may open it, and nothing else in the panel, still
   * needs the entry, or the item they may open has no way to it in the menu.
   */
  it("shows it for a plugin item placed there that the reader may open", () => {
    expect(hasSettingsSection(NONE, { ...settled, hasPluginItem: true })).toBe(
      true
    );
    expect(hasSettingsSection(NONE, { ...settled, hasPluginItem: false })).toBe(
      false
    );
  });
});

describe("the Settings entry for a reader whose only destination is Email", () => {
  /*
   * Email lives in the Settings panel, so a reader who may only see its tabs
   * reaches it through the Settings entry or not at all. Derived as the
   * product derives it: the capability comes from the reader's grants.
   */
  it.each(["read-email-templates", "read-email-providers"])(
    "shows it for %s alone",
    grant => {
      const capabilities = buildCapabilities([grant], false, undefined);
      expect(capabilities.canViewSettings).toBe(true);
      expect(
        hasSettingsSection(capabilities, {
          isPending: false,
          hasPermission: only(grant),
        })
      ).toBe(true);
    }
  );

  it("does not show it for an email grant that shows no tab", () => {
    const capabilities = buildCapabilities(
      ["create-email-templates"],
      false,
      undefined
    );
    expect(
      hasSettingsSection(capabilities, {
        isPending: false,
        hasPermission: only("create-email-templates"),
      })
    ).toBe(false);
  });
});
