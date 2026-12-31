/**
 * Template prompt configuration.
 *
 * Labels and hints shown in the CLI select prompt for template selection.
 * The AVAILABLE_TEMPLATES registry (in lib/templates.ts) is the source
 * of truth for what templates exist. This file only provides display labels.
 * Only starts the installer carries are offered, and no entry that is not a
 * start: picking one must make what it says.
 */

import type { StartTemplate } from "../types";

/**
 * Options for the template selection prompt.
 */
export function getTemplatePromptOptions(): Array<{
  value: StartTemplate;
  label: string;
  hint: string;
}> {
  return [
    {
      value: "blank",
      label: "Blank project",
      hint: "Start fresh with an empty config",
    },
    {
      value: "plugin",
      label: "Plugin",
      hint: "Build a reusable Nextly plugin + embedded /dev playground",
    },
  ];
}
