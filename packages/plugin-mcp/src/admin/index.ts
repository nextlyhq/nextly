"use client";

/**
 * `@nextlyhq/plugin-mcp/admin`: the page on which a person allows an AI app, and
 * Settings › AI › AI apps, each registered with the admin under the component
 * path the plugin names it by.
 * A site's generated component map imports this module. It imports no server
 * module of the package's (`client-boundary.test.ts`).
 *
 * @module admin
 */
import { registerComponents } from "@nextlyhq/plugin-sdk/admin";

import { ConsentPage } from "./consent/ConsentPage";
import { AI_APPS_PAGE, CONSENT_PAGE } from "./contract";
import { AiAppsPage } from "./status/AiAppsPage";

// Registered as the module loads, which is when the component map imports it.
registerComponents({
  [CONSENT_PAGE.component]: ConsentPage,
  [AI_APPS_PAGE.component]: AiAppsPage,
});

export { ConsentPage } from "./consent/ConsentPage";
export { AiAppsPage } from "./status/AiAppsPage";
