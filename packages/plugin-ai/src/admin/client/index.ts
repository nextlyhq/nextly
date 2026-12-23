"use client";

/**
 * `@nextlyhq/plugin-ai/admin`: the AI settings pages, Settings › AI › Models
 * and Usage, registered with the admin under the component paths the
 * plugin's settings pages name.
 *
 * The registration is what makes the pages render: a page names its
 * component by a string, which the admin resolves through its component
 * registry. A site's generated component map imports this module. It imports
 * no AI library and no server module of the package's, so the admin's bundle
 * holds none (`client-boundary.test.ts`).
 *
 * @module admin/client
 */
import { registerComponents } from "@nextlyhq/plugin-sdk/admin";

import { MODELS_PAGE, USAGE_PAGE } from "../contract";

import { AIModelsPage } from "./ModelsPage";
import { AIUsagePage } from "./UsagePage";

// Registered as the module loads, which is when the component map imports it.
registerComponents({
  [MODELS_PAGE.component]: AIModelsPage,
  [USAGE_PAGE.component]: AIUsagePage,
});

export { AIModelsPage } from "./ModelsPage";
export { AIUsagePage } from "./UsagePage";
