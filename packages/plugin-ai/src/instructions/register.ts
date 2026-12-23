import type { PluginArchiveDeclaration } from "@nextlyhq/plugin-sdk";

import type { FolderRegister } from "../plugin-builder";

import { AI_INSTRUCTIONS_SLUG, instructionsCollection } from "./collection";
import { INSTRUCTIONS_AUDIT_KIND, instructionsRoutes } from "./routes";
import { startInstructions } from "./started";

/**
 * How the instructions go into an archive: as content, every field of them,
 * so an export or a copy to another site carries them with the site's other
 * content. Said here rather than left to the default, beside the keys,
 * budgets and ledger, which the package marks as this site's own.
 */
const instructionsArchive: PluginArchiveDeclaration = {
  collections: { [AI_INSTRUCTIONS_SLUG]: { label: "content" } },
};

/**
 * The owner's instructions: brand voice, protected terms, and instructions
 * per collection or Single and per field. Adds their collection, their
 * routes and the activity-log kind a change writes, and at start keeps the
 * reader every run's instructions step reads them through.
 */
export const registerInstructions: FolderRegister = (builder, runtime) => {
  builder.contribute({
    collections: [instructionsCollection()],
    routes: instructionsRoutes(),
    audit: { kinds: [INSTRUCTIONS_AUDIT_KIND] },
    archive: instructionsArchive,
  });
  builder.onInit(ctx => {
    startInstructions(runtime, ctx);
  });
};
