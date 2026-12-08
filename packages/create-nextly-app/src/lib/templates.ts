/**
 * Template Registry
 *
 * The templates a run can start from, in the order the prompt shows them.
 * Every one is bundled with the installer (`bundled-templates.ts`), so a
 * scaffold reads it from the package, or from `--local-template` during
 * development, and downloads nothing. The CLI uses this registry to show the
 * template options in the interactive prompt and to validate template names.
 */

import path from "path";

import fs from "fs-extra";

import type { StartTemplate, TemplateManifest } from "../types.js";

// All available templates - ordered as they appear in the CLI prompt
export const AVAILABLE_TEMPLATES: readonly TemplateManifest[] = [
  {
    name: "blank",
    label: "Blank",
    description: "Start fresh with an empty config",
    hint: "Empty project, define your own schemas",
    collections: [],
    singles: [],
    hasFrontendPages: true,
    recommendedDatabase: "any",
    release: "alpha",
  },
  {
    name: "plugin",
    label: "Plugin",
    description: "Build a reusable Nextly plugin (publishable npm package)",
    hint: "Plugin package + embedded /dev playground",
    // Plugins ship no app frontend and bring their own collections — they
    // are a publishable library, not an app.
    collections: [],
    singles: [],
    hasFrontendPages: false,
    recommendedDatabase: "sqlite",
    release: "alpha",
  },
] as const;

/**
 * Look up a template by name. Returns undefined if not found.
 */
export function getTemplate(name: string): TemplateManifest | undefined {
  return AVAILABLE_TEMPLATES.find(t => t.name === name);
}

/**
 * Get all valid template names for CLI validation.
 */
export function getAvailableTemplateNames(): string[] {
  return AVAILABLE_TEMPLATES.map(t => t.name);
}

/**
 * Where a scaffold reads `name` from when `--local-template` names a copy of
 * the repository's `templates/` folder: the shared `base` and the template's
 * own folder, each checked to exist, so a wrong path is refused before the
 * scaffold empties or writes anything. Undefined without one, so the copy
 * reads the templates bundled in the package, which match the packages this
 * release installs.
 */
export async function localTemplateSource(
  name: StartTemplate,
  localTemplatePath: string | undefined
): Promise<{ basePath: string; templatePath: string } | undefined> {
  if (localTemplatePath === undefined) return undefined;
  const basePath = path.join(localTemplatePath, "base");
  const templatePath = path.join(localTemplatePath, name);
  for (const [what, dir] of [
    ["Base template", basePath],
    [`Template "${name}"`, templatePath],
  ] as const) {
    if (!(await fs.pathExists(dir))) {
      throw new Error(
        `${what} not found at ${dir}. Check the --local-template path points to the templates/ directory.`
      );
    }
  }
  return { basePath, templatePath };
}
