/**
 * What `contract.ts` writes out because the browser imports it, and so it
 * imports nothing itself: the consent page is where core puts it, the AI apps
 * page stands beside core's Access, and the line that turns signing in on names
 * this plugin.
 */
import { pluginPageAddress, pluginSettingsPageAddress } from "nextly/config";
import { pluginAdminSlug } from "@nextlyhq/plugin-sdk";
import { expect, it } from "vitest";

import { EVERY_PART } from "../__tests__/oauth/every-part";
import { buildMcpPlugin } from "../plugin";

import {
  ACCESS_PAGE,
  AI_APPS_PAGE,
  CONSENT_PAGE_ADDRESS,
  MCP_PLUGIN,
  SIGN_IN_LINE,
} from "./contract";

it("a person is sent to the address core gives the page the plugin declares", () => {
  const { name, contributes } = buildMcpPlugin({ enabled: true }, EVERY_PART);
  const [page, ...others] = contributes?.admin?.pages ?? [];
  expect(others).toEqual([]);
  expect(
    pluginPageAddress(
      pluginAdminSlug(name),
      page?.path ?? "",
      page?.forbidsFraming
    )
  ).toBe(CONSENT_PAGE_ADDRESS);
});

it("the AI apps page is in the group of core's Access page", () => {
  const { contributes } = buildMcpPlugin({ enabled: true }, EVERY_PART);
  const [page, ...others] = contributes?.admin?.settingsPages ?? [];
  expect(others).toEqual([]);
  const group = page?.group ?? "";
  expect(pluginSettingsPageAddress(group, "access")).toBe(ACCESS_PAGE);
  expect(pluginSettingsPageAddress(group, page?.path ?? "")).toBe(
    "/admin/settings/ai/apps"
  );
  // Everyone may open it: a permission would take the menu item from editors.
  expect(page).not.toHaveProperty("requiredPermission");
  expect(AI_APPS_PAGE.order).toBeGreaterThan(100);
});

it("the line that turns signing in on names this plugin", () => {
  expect(SIGN_IN_LINE).toBe(`auth: { aiAppPassPlugins: ["${MCP_PLUGIN}"] },`);
});
