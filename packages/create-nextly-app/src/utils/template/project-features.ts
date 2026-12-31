/**
 * What a scaffolded project's own files show it uses: the form builder,
 * a search index script, and the font packages its source imports.
 */

import path from "path";

import fs from "fs-extra";

import type { ProjectType } from "../../types";

/**
 * Templates whose `nextly.config.ts` registers `formBuilderPlugin`. The
 * plugin (and its admin imports) only ship with these scaffolds — every
 * other template gets a leaner package.json and an admin page without the
 * plugin imports so dev never fails with "Cannot find package
 * '@nextlyhq/plugin-form-builder'".
 */
const PROJECT_TYPES_WITH_FORM_BUILDER: ReadonlySet<ProjectType> = new Set([
  "blog",
]);

/**
 * The version range every font package is scaffolded at.
 *
 * One range because they are released together, and a project mixing lines would ship two copies
 * of the same face.
 *
 * Safe to state here rather than carry per-template because the layouts import the package ROOT
 * (`@fontsource-variable/inter`) rather than a file inside it. There is no asset path that a
 * different release line could rename out from under the import, so a skew cannot produce a
 * missing-file build failure.
 *
 * What it would NOT cover, stated so the limit is visible rather than discovered: a template
 * importing a SUBPATH such as `.../wght.css`, or one needing a different MAJOR. No template does
 * either, so the range stays a constant until one does — at which point it belongs with the
 * template rather than here.
 */
export const FONT_PACKAGE_RANGE = "^5.3.0";

/** Matches a font package specifier wherever a template imports one. */
const FONT_PACKAGE_PATTERN = /@fontsource(?:-variable)?\/[a-z0-9-]+/g;

/**
 * The font packages a scaffold of `projectType` actually needs.
 *
 * READ from the template sources rather than listed here. A hand-kept list is a
 * second answer to a question the templates already answer, and the two only
 * agree until someone changes a face: a template importing a package the
 * scaffold never installs fails at `next build` with a module it cannot
 * resolve, and one installing a package nothing imports ships dead bytes.
 *
 * The type's own directory is read as well as `base`'s, because a template that
 * overrides `layout.tsx` chooses its own faces — reading only `base` would
 * install Geist for a scaffold that renders in Inter.
 *
 * The caller passes the directories it is about to COPY, rather than this
 * resolving its own. A downloaded or `--local-template` source is a different
 * tree from the published one, and reading the wrong tree would install the
 * fonts of templates the project never receives.
 */
export async function collectFontDependencies(
  templateDirs: readonly string[]
): Promise<string[]> {
  const effective = await effectiveTemplateFiles(templateDirs);

  const found = new Set<string>();
  for (const file of effective.values()) {
    const contents = await fs.readFile(file, "utf8");
    for (const match of contents.matchAll(FONT_PACKAGE_PATTERN)) {
      found.add(match[0]);
    }
  }

  return [...found].sort();
}

/**
 * The files a scaffold of these template directories actually RECEIVES, keyed by their path
 * inside the project.
 *
 * Merged by relative path with the later directory winning, because that is what the copy does: a
 * template overriding `src/app/layout.tsx` REPLACES base's rather than adding to it. Taking the
 * union instead would describe a project nobody receives — a blank scaffold declaring the faces of
 * a layout that was overwritten.
 *
 * Shared rather than recomputed per question. Every property derived from "what does this scaffold
 * contain" has to agree about which files those are, and two walks written months apart would not.
 */
async function effectiveTemplateFiles(
  templateDirs: readonly string[]
): Promise<Map<string, string>> {
  const effective = new Map<string, string>();
  for (const root of templateDirs) {
    if (!root || !(await fs.pathExists(root))) continue;
    for (const file of await walkSourceFiles(root)) {
      effective.set(path.relative(root, file), file);
    }
  }
  return effective;
}

/** Where a template puts the Pagefind index builder, if it ships one. */
const SEARCH_INDEX_SCRIPT = path.join("scripts", "build-search-index.mjs");

/**
 * Whether the scaffolded PROJECT has the Pagefind index builder.
 *
 * Read from the finished project directory rather than from the templates it was assembled out
 * of, and the distinction is the whole point. A template can ship a file that the copy never
 * carries across — which is exactly what happened to the blog's `scripts/` — and a decision taken
 * from the source tree then writes a build step naming a file the project does not have.
 *
 * Asking the target makes the two impossible to disagree: whatever answers here is what `node`
 * will resolve at build time, because it is the same directory.
 *
 * Must therefore be called AFTER every copy, which is where `generatePackageJson` already sits.
 */
export async function projectHasSearchIndexScript(
  targetDir: string
): Promise<boolean> {
  return fs.pathExists(path.join(targetDir, SEARCH_INDEX_SCRIPT));
}

/**
 * Every file under `root` that could carry an import specifier.
 *
 * Async, and through the same `fs-extra` surface the rest of this module uses,
 * so a caller that substitutes the filesystem substitutes this too.
 */
async function walkSourceFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".next") continue;
      out.push(...(await walkSourceFiles(full)));
    } else if (/\.(?:tsx?|jsx?|mjs|cjs|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

export function projectUsesFormBuilder(projectType: ProjectType): boolean {
  return PROJECT_TYPES_WITH_FORM_BUILDER.has(projectType);
}

/**
 * What a scaffold with the form builder installs for it: the plugin, and its
 * peer `@nextlyhq/plugin-sdk`. npm, pnpm and Bun add a missing peer on their
 * own; Yarn does not, and under Plug'n'Play the plugin then cannot load the
 * SDK, so the app's config fails to load. Both install paths read this list.
 */
export const FORM_BUILDER_PACKAGES = [
  "@nextlyhq/plugin-form-builder",
  "@nextlyhq/plugin-sdk",
] as const;
