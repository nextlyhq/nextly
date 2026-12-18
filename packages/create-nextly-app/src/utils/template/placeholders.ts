/**
 * The placeholders a template's text files carry, and replacing them with
 * the project's values.
 */

import path from "path";

import fs from "fs-extra";

import { MIGRATIONS_DIR } from "../../lib/project-paths";
import type { DatabaseConfig } from "../../types";

// ============================================================
// Text File Extensions (for placeholder replacement)
// ============================================================

const TEXT_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".json",
  ".env",
  ".md",
  ".css",
  ".html",
  ".mjs",
  ".cjs",
]);

// ============================================================
// Placeholder Replacement
// ============================================================

/**
 * Build the placeholder map from user selections.
 */
export function buildPlaceholderMap(options: {
  database?: DatabaseConfig;
  /** The new project's name → fills `{{projectName}}` (its pages' titles). */
  projectName?: string;
  /** Plugin package name → fills `{{pluginName}}` (plugin template, D44). */
  pluginName?: string;
  /** Plugin's `nextly` compat range → fills `{{nextlyRange}}` (D44). */
  nextlyRange?: string;
}): Record<string, string> {
  const { database, projectName, pluginName, nextlyRange } = options;

  // Where migrations are written, from the one place the scaffold states it,
  // so the agent guide names the folder the project really has.
  const map: Record<string, string> = { "{{migrationsDir}}": MIGRATIONS_DIR };
  if (projectName) map["{{projectName}}"] = projectName;
  if (database) {
    map["{{databaseDialect}}"] = database.type;
    // The token fills only .env.example, which a project commits, so it is the
    // database's generic example: a URL typed during setup carries a password
    // and belongs in .env, which the env generator writes.
    map["{{databaseUrl}}"] = database.envExample;
  }
  if (pluginName) map["{{pluginName}}"] = pluginName;
  if (nextlyRange) map["{{nextlyRange}}"] = nextlyRange;
  return map;
}

/**
 * Replace `{{placeholder}}` markers in a file's content.
 * Only processes text files; skips binary files.
 */
async function replacePlaceholdersInFile(
  filePath: string,
  placeholders: Record<string, string>
): Promise<void> {
  const ext = path.extname(filePath).toLowerCase();
  // .env.example has no extension from extname — check basename
  const basename = path.basename(filePath);

  const isTextFile =
    TEXT_EXTENSIONS.has(ext) ||
    basename.startsWith(".env") ||
    basename === ".gitignore";

  if (!isTextFile) return;

  // A hard link shares its inode with every other name pointing at it, and `lstat` cannot tell
  // one from an ordinary file — being a regular file is exactly what a hard link is. `nlink`
  // separates them. Rewriting one would edit whatever else points there, possibly outside the
  // project, so this refuses rather than substituting.
  //
  // Scoped to the whole walk rather than to the guide: any template file the developer had
  // already hard-linked carries the same hazard, and a per-file skip list would only ever cover
  // the names someone thought of.
  const link = await fs.lstat(filePath).catch(() => null);
  if (link && link.nlink > 1) return;

  const content = await fs.readFile(filePath, "utf-8");
  const rendered = applyPlaceholders(content, placeholders);

  if (rendered !== content) {
    await fs.writeFile(filePath, rendered, "utf-8");
  }
}

/**
 * Substitute `{{placeholder}}` markers in a string.
 *
 * The single implementation of what rendering MEANS, so the recursive pass over a scaffolded
 * project and the merge into a developer's existing file cannot disagree about it.
 */
export function applyPlaceholders(
  content: string,
  placeholders: Record<string, string>
): string {
  let rendered = content;
  for (const [placeholder, value] of Object.entries(placeholders)) {
    rendered = rendered.replaceAll(placeholder, value);
  }
  return rendered;
}

/**
 * Replace placeholders in all files within a directory (recursive).
 */
export async function replacePlaceholders(
  dir: string,
  placeholders: Record<string, string>,
  /**
   * Names, relative to the walk's root, that are already rendered and must not be rewritten.
   *
   * A file merged into one the developer already had carries their prose as well as the
   * scaffold's, and this pass rewrites whole files — so running it over such a file would
   * substitute a `{{placeholder}}` occurring in THEIR text.
   */
  skip: ReadonlySet<string> = new Set(),
  root: string = dir
): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      await replacePlaceholders(fullPath, placeholders, skip, root);
    } else if (entry.isFile()) {
      if (skip.has(path.relative(root, fullPath))) continue;
      await replacePlaceholdersInFile(fullPath, placeholders);
    }
  }
}
