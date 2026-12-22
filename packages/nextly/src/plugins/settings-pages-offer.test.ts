/**
 * A reader is sent only the hosted Settings pages they may open: a page whose
 * permission they lack is left out of the payload, label, address and
 * permission name alike, and a group left with no page goes with it, named
 * only by id among the groups holding pages withheld from them.
 */
import { describe, expect, it } from "vitest";

import { holdsWidgetPermission } from "../domains/widgets/gate";

import type { PluginAdminMeta } from "./admin-meta";
import { offerSettingsPages } from "./settings-pages-offer";

function meta(): PluginAdminMeta {
  return {
    name: "@acme/ai",
    enabled: true,
    collections: [],
    settingsGroupIds: ["ai", "tools"],
    settingsGroups: [
      { id: "ai", label: "AI", after: "people" },
      { id: "tools", label: "Tools" },
    ],
    settingsPages: [
      {
        group: "ai",
        path: "models",
        label: "Models",
        component: "@acme/ai/admin#Models",
        requiredPermission: "manage-ai-secret-grant",
      },
      {
        group: "ai",
        path: "usage",
        label: "Usage",
        component: "@acme/ai/admin#Usage",
        requiredPermission: ["manage-ai-secret-grant", "read-ai-usage"],
      },
      {
        group: "tools",
        path: "open",
        label: "Open to all",
        component: "@acme/ai/admin#Open",
      },
    ],
  } as unknown as PluginAdminMeta;
}

/**
 * The reader's `holds`, built as production builds it: the widget gate over
 * verdicts for the slugs the reader holds. So a page's permission reaches the
 * gate in the form the gate reads, or the page is withheld here too.
 */
const holding =
  (...held: string[]) =>
  (required: unknown) =>
    holdsWidgetPermission(
      required,
      new Map(held.map(slug => [slug, true] as const))
    );

describe("the pages a plugin hosts in Settings, as one reader is sent them", () => {
  it("sends every page and group to a reader who may open them all", () => {
    const sent = meta();
    offerSettingsPages(sent, holding("manage-ai-secret-grant"));
    expect(sent.settingsPages?.map(page => page.path)).toEqual([
      "models",
      "usage",
      "open",
    ]);
    expect(sent.settingsGroups?.map(group => group.id)).toEqual([
      "ai",
      "tools",
    ]);
    expect(sent).not.toHaveProperty("settingsGroupsWithheld");
  });

  it("sends a reader holding one of a page's permissions that page alone of its group", () => {
    const sent = meta();
    offerSettingsPages(sent, holding("read-ai-usage"));
    expect(sent.settingsPages?.map(page => page.path)).toEqual([
      "usage",
      "open",
    ]);
    expect(sent.settingsGroupsWithheld).toEqual(["ai"]);
  });

  it("tells a reader without the permission nothing of the page: no label, address or permission name", () => {
    const sent = meta();
    offerSettingsPages(sent, holding());
    expect(sent.settingsPages?.map(page => page.path)).toEqual(["open"]);
    expect(sent.settingsGroups?.map(group => group.id)).toEqual(["tools"]);
    expect(sent.settingsGroupsWithheld).toEqual(["ai"]);
    const text = JSON.stringify(sent);
    for (const told of [
      "Models",
      "models",
      "Usage",
      "manage-ai-secret-grant",
      "read-ai-usage",
      "@acme/ai/admin#Models",
    ]) {
      expect(text).not.toContain(told);
    }
  });

  it("leaves a plugin hosting no pages as it is", () => {
    const sent = {
      name: "@acme/plain",
      enabled: true,
      collections: [],
    } as unknown as PluginAdminMeta;
    offerSettingsPages(sent, holding());
    expect(sent).toEqual({
      name: "@acme/plain",
      enabled: true,
      collections: [],
    });
  });
});
