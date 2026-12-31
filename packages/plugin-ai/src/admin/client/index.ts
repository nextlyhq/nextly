"use client";

/**
 * `@nextlyhq/plugin-ai/admin`: the AI settings pages, Settings › AI › Models,
 * Usage and Instructions, registered with the admin under the component paths the
 * plugin's settings pages name.
 *
 * The registration is what makes the pages render: a page names its
 * component by a string, which the admin resolves through its component
 * registry. A site's generated component map imports this module. It imports
 * no AI library and no server module of the package's, so the admin's bundle
 * holds none (`client-boundary.test.ts`).
 *
 * It also exports the two parts a feature of another package draws on its own
 * screen for an AI job over many entries.
 *
 * @module admin/client
 */
import { registerComponents } from "@nextlyhq/plugin-sdk/admin";

import { INSTRUCTIONS_PAGE, MODELS_PAGE, USAGE_PAGE } from "../contract";

import { AIInstructionsPage } from "./InstructionsPage";
import { AIModelsPage } from "./ModelsPage";
import { AIUsagePage } from "./UsagePage";

// Registered as the module loads, which is when the component map imports it.
registerComponents({
  [MODELS_PAGE.component]: AIModelsPage,
  [USAGE_PAGE.component]: AIUsagePage,
  [INSTRUCTIONS_PAGE.component]: AIInstructionsPage,
});

/**
 * @experimental What a feature draws for one of its AI tasks run over many
 * entries: the question before it starts, and the job as it goes.
 */
export { AIBulkConfirm, type AIBulkConfirmProps } from "./BulkConfirm";
export { AIBulkJobPanel, type AIBulkJobPanelProps } from "./BulkJob";
export type { AIBulkWords } from "./bulk-words";
export { AIInstructionsPage } from "./InstructionsPage";
export { AIModelsPage } from "./ModelsPage";
export { AIUsagePage } from "./UsagePage";
