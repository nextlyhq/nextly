import type { FolderRegister } from "../plugin-builder";

import {
  AI_SETTINGS_GROUP,
  INSTRUCTIONS_PAGE,
  MANAGE_AI_SETTINGS_SLUG,
  MODELS_PAGE,
  USAGE_PAGE,
} from "./contract";
import { adminViewRoutes } from "./routes";

/**
 * The AI settings in the admin: the "AI" group of the Settings menu, after
 * People, with the Models, Usage and Instructions pages in it, each opened only by those
 * who may manage the AI settings, and the read-only routes the pages compose
 * their screens from. The pages' components come from the package's
 * `./admin` entry, which a site's generated component map imports.
 */
export const registerAdmin: FolderRegister = (builder, runtime) => {
  builder.contribute({
    routes: adminViewRoutes(runtime.options),
    admin: {
      settingsGroups: [{ ...AI_SETTINGS_GROUP }],
      settingsPages: [MODELS_PAGE, USAGE_PAGE, INSTRUCTIONS_PAGE].map(page => ({
        group: AI_SETTINGS_GROUP.id,
        path: page.path,
        label: page.label,
        icon: page.icon,
        order: page.order,
        component: page.component,
        requiredPermission: MANAGE_AI_SETTINGS_SLUG,
      })),
    },
  });
};
