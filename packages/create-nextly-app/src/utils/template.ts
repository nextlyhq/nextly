// The parts of copying a template live in `./template/`, one module per
// area; this file keeps the copy itself and re-exports what it always
// exported, so every import of it keeps working.

import path from "path";
import { fileURLToPath } from "url";

import fs from "fs-extra";

import { buildNextConfigTemplate } from "../generators/next-config";
import { recordLaunchingPackageManager } from "../installers/package-manager-field";
import { nextlySource, type NextlySource } from "../lib/nextly-release";
import { packageVersion } from "../lib/package-version";
import { getAvailableTemplateNames } from "../lib/templates";
import type { Host } from "../plan/values";
import type {
  DatabaseConfig,
  PackageManager,
  ProjectApproach,
  ProjectType,
} from "../types";

import {
  generatePackageJson,
  generatePluginPackageJson,
} from "./template/package-json";
import {
  buildPlaceholderMap,
  replacePlaceholders,
} from "./template/placeholders";
import { restoreShippedNames } from "./template/shipped-names";
import { resolvePluginNextlyRange } from "./template/versions";
import {
  writeProjectReadme,
  writePnpmWorkspaceFile,
  writeScaffoldNpmrc,
  ignoreSqliteDatabase,
} from "./template/workspace-files";

export {
  collectFontDependencies,
  projectHasSearchIndexScript,
  projectUsesFormBuilder,
  FORM_BUILDER_PACKAGES,
} from "./template/project-features";

export { configuredPlugins, pluginInstallSteps } from "./template/plugin-lists";

export {
  hostingDependencies,
  CONFIG_TOOLING_DEV_DEPENDENCIES,
} from "./template/versions";

export { generatePackageJson } from "./template/package-json";

export {
  NATIVE_BUILD_DEPENDENCIES,
  NEXTLY_NATIVE_BUILD_DEPENDENCIES,
  generatePnpmWorkspaceYaml,
  generateNpmrc,
} from "./template/workspace-files";

/**
 * Files to skip during template copy.
 */
const SKIP_FILES = new Set([".DS_Store", "Thumbs.db", ".gitkeep"]);

// ============================================================
// Template Path Resolution
// ============================================================

/**
 * Resolve the path to the templates directory.
 *
 * Resolution order:
 * 1. Explicit localTemplatePath (--local-template flag, for development)
 * 2. Bundled templates in the package
 *
 * Every template a run can start from is bundled; nothing is downloaded.
 *
 * @param localTemplatePath - Optional explicit path (from --local-template flag)
 */
export function resolveTemplatePath(localTemplatePath?: string): string {
  // If a local template path is explicitly provided (for development), use it
  if (localTemplatePath) {
    if (fs.existsSync(localTemplatePath)) {
      return localTemplatePath;
    }
    throw new Error(
      `Local templates directory not found at ${localTemplatePath}. Check the --local-template path.`
    );
  }

  const __dirname = path.dirname(fileURLToPath(import.meta.url));

  // From dist/ -> ../templates/ (bundled fallback in published package)
  const fromDist = path.resolve(__dirname, "../templates");
  if (fs.existsSync(fromDist)) {
    return fromDist;
  }

  // From src/utils/ -> ../../templates/ (development without build)
  const fromSrc = path.resolve(__dirname, "../../templates");
  if (fs.existsSync(fromSrc)) {
    return fromSrc;
  }

  throw new Error(
    "Could not find templates directory. Use --local-template to specify the templates path, or ensure templates are bundled."
  );
}

// ============================================================
// Copy Template (Main Orchestrator)
// ============================================================

export interface CopyTemplateOptions {
  projectName: string;
  projectType: ProjectType;
  targetDir: string;
  database: DatabaseConfig;
  useYalc?: boolean;
  /** Schema approach for content templates (code-first, visual) */
  approach?: ProjectApproach;
  /** Explicit paths to base and template directories (from --local-template) */
  templateSource?: { basePath: string; templatePath: string };
  /**
   * The package manager the project will be installed with, which decides
   * whether a `.npmrc` is written — see {@link generateNpmrc}.
   *
   * REQUIRED, and deliberately so. As an optional field defaulting to npm, the
   * CLI's one line wiring the detected manager through could be deleted and
   * every scaffold would silently lose its `.npmrc` — a default is a decision
   * made for a caller that never stated one, and here the wrong decision is
   * indistinguishable from the right one until a user runs `pnpm add`. Required
   * makes that deletion a compile error instead of something a test has to
   * notice.
   */
  packageManager: PackageManager;
  /**
   * The person named `packageManager` with `--package-manager`, so the
   * project's `packageManager` field is pinned to that manager's own version
   * rather than to the launcher's.
   */
  packageManagerSelected?: boolean;
  /**
   * Suppress the internal "directory already exists" guard. Set by the
   * installer when it has already negotiated a directory conflict with
   * the user (cwd install, or the "remove"/"ignore" choices from the
   * directory-conflict prompt).
   */
  allowExistingTarget?: boolean;
  /**
   * Where the project's Nextly packages come from. Left out, it is the
   * default path's: this CLI's own release, or yalc with `useYalc`.
   */
  nextlySource?: NextlySource;
  /**
   * Where the site will run, from `--host` or the guided questions; it decides
   * the hosting packages the project's package.json declares. Left out, none.
   */
  host?: Host;
}

/**
 * Copy templates to the target directory, handle approach-specific config,
 * seed files, and placeholder replacement.
 *
 * Steps:
 * 1. Copy base template -> targetDir
 * 2. Copy template src/ (frontend pages, components) -> targetDir
 * 3. Copy approach-specific config as nextly.config.ts
 * 4. Copy seed files if demo data selected
 * 5. Remove base page.tsx if template has (frontend) route group
 * 6. Generate package.json
 * 7. Replace placeholders in all text files
 */
export async function copyTemplate(
  options: CopyTemplateOptions
): Promise<void> {
  const {
    projectName,
    projectType,
    targetDir,
    database,
    useYalc = false,
    approach,
    templateSource,
    packageManager,
    packageManagerSelected = false,
    allowExistingTarget = false,
  } = options;
  const source =
    options.nextlySource ??
    nextlySource({ cliVersion: packageVersion(), useYalc });

  // Guard against silently overwriting an existing subdirectory. Skip
  // when targeting cwd (the installer handles emptiness checks there)
  // or when the installer explicitly opted in via allowExistingTarget
  // (after a user-confirmed remove/ignore choice).
  if (
    !allowExistingTarget &&
    targetDir !== process.cwd() &&
    (await fs.pathExists(targetDir))
  ) {
    throw new Error(
      `Directory "${path.basename(targetDir)}" already exists. Please choose a different name.`
    );
  }

  // Resolve template paths - either from explicit source or local resolution
  let baseDir: string;
  let typeDir: string;

  if (templateSource) {
    // Paths provided by download or --local-template resolution
    baseDir = templateSource.basePath;
    typeDir = templateSource.templatePath;
  } else {
    // Fall back to bundled templates (for blank template or development)
    const templatesRoot = resolveTemplatePath();
    baseDir = path.join(templatesRoot, "base");
    typeDir = path.join(templatesRoot, projectType);
  }

  // Plugins are a self-contained library scaffold (src/ + embedded dev/), not an
  // app — no base app, no next.config/.env generation, no frontend page. Copy
  // the plugin tree as-is, generate its package.json, fill placeholders, done.
  if (projectType === "plugin") {
    await copyPluginTemplate({
      projectName,
      typeDir,
      targetDir,
      packageManager,
      source,
    });
    // As for an app below: before the first install.
    await recordLaunchingPackageManager(targetDir, packageManager, {
      selected: packageManagerSelected,
    });
    return;
  }

  // Verify template directories exist
  if (!(await fs.pathExists(baseDir))) {
    throw new Error(
      `Base template not found at ${baseDir}. The package may be corrupted or the download failed.`
    );
  }

  if (!(await fs.pathExists(typeDir))) {
    throw new Error(
      // From the registry, so the list cannot fall behind the templates
      // that exist.
      `Template "${projectType}" not found at ${typeDir}. Available templates: ${getAvailableTemplateNames().join(", ")}.`
    );
  }

  // An example env file already in the target (scaffolding over a folder that
  // has files) is the env generator's to merge, never the copy's to replace.
  const targetExample = path.join(targetDir, ".env.example");
  // lstat, not pathExists: pathExists follows a link, and calls a dangling
  // one absent, which the copy would then replace. Only "absent" is absent:
  // a file that could not be looked at may well be there, so any other
  // failure stops the copy rather than let it replace the file.
  const keepTargetExample = await fs.lstat(targetExample).then(
    () => true,
    (error: unknown) => {
      if ((error as { code?: string }).code === "ENOENT") return false;
      throw error;
    }
  );
  await fs.copy(baseDir, targetDir, {
    filter: _src => {
      const basename = path.basename(_src);
      if (keepTargetExample && _src === path.join(baseDir, ".env.example")) {
        return false;
      }
      // The base template's README is for the template's maintainers; the
      // project gets its own below, and a README the folder had stays.
      if (_src === path.join(baseDir, "README.md")) return false;
      return !SKIP_FILES.has(basename);
    },
  });
  await writeProjectReadme(targetDir, {
    projectName,
    packageManager,
    database,
  });

  const templateSrcDir = path.join(typeDir, "src");
  if (await fs.pathExists(templateSrcDir)) {
    await fs.copy(templateSrcDir, path.join(targetDir, "src"), {
      overwrite: true,
      filter: _src => {
        const basename = path.basename(_src);
        return !SKIP_FILES.has(basename);
      },
    });
  }

  // Also copy template's nextly.config.ts if it exists at root (for blank template)
  const templateRootConfig = path.join(typeDir, "nextly.config.ts");
  if (await fs.pathExists(templateRootConfig)) {
    await fs.copy(
      templateRootConfig,
      path.join(targetDir, "nextly.config.ts"),
      { overwrite: true }
    );
  }

  const configsDir = path.join(typeDir, "configs");
  if (approach && (await fs.pathExists(configsDir))) {
    // Map approach name to config filename
    const configFileName =
      approach === "code-first"
        ? "codefirst.config.ts"
        : `${approach}.config.ts`;
    const configSrc = path.join(configsDir, configFileName);

    if (await fs.pathExists(configSrc)) {
      await fs.copy(configSrc, path.join(targetDir, "nextly.config.ts"), {
        overwrite: true,
      });
    }

    // The approach configs import from "./shared" (see templates/blog/
    // configs/codefirst.config.ts). Copy shared.ts alongside the chosen
    // config so the import resolves at runtime. visual.config.ts has no
    // fields of its own but still harmless to copy.
    const sharedSrc = path.join(configsDir, "shared.ts");
    if (await fs.pathExists(sharedSrc)) {
      await fs.copy(sharedSrc, path.join(targetDir, "shared.ts"), {
        overwrite: true,
      });
    }
  }

  // (Demo seed: src/endpoints/seed/ ships with the template tree and is
  // already copied above. The user triggers seeding from the admin
  // dashboard's SeedDemoContentCard after running /admin/setup — the
  // CLI no longer asks about it.)

  // The template's hand-written SQL describes the tables a visual project
  // registers its schema from, in the folder its visual config reads. A
  // code-first project's schema is its config: its first migration is written
  // from that config once it is installed (`installers/initial-migration.ts`),
  // so it receives none of this SQL.
  const templateMigrationsDir = path.join(typeDir, "migrations");
  if (
    approach !== "code-first" &&
    (await fs.pathExists(templateMigrationsDir))
  ) {
    await fs.copy(templateMigrationsDir, path.join(targetDir, "migrations"), {
      overwrite: false,
    });
  }

  // The build steps a template brings with it — the blog's Pagefind index builder is the only
  // one today. Without this the template's own `package.json` scripts name a file the project
  // never receives, which is how the search index came to be silently absent from every blog
  // scaffold: the build invoked it behind a `test -f` guard that swallowed the miss.
  const templateScriptsDir = path.join(typeDir, "scripts");
  if (await fs.pathExists(templateScriptsDir)) {
    await fs.copy(templateScriptsDir, path.join(targetDir, "scripts"), {
      overwrite: false,
      filter: src => !SKIP_FILES.has(path.basename(src)),
    });
  }

  const frontendPagePath = path.join(
    targetDir,
    "src",
    "app",
    "(frontend)",
    "page.tsx"
  );
  const basePagePath = path.join(targetDir, "src", "app", "page.tsx");
  if (
    (await fs.pathExists(frontendPagePath)) &&
    (await fs.pathExists(basePagePath))
  ) {
    await fs.remove(basePagePath);
  }

  // Step 6: Generate package.json
  // The dirs copied above, so the fonts installed are the fonts this scaffold
  // actually received rather than whatever a separately-resolved tree holds.
  const packageJsonContent = await generatePackageJson(
    projectName,
    database,
    source,
    projectType,
    [baseDir, typeDir],
    targetDir,
    // The hosting packages, read by the same rule as the existing-app install.
    options.host
  );
  await fs.writeFile(
    path.join(targetDir, "package.json"),
    packageJsonContent,
    "utf-8"
  );
  // Before the first install, which runs once the files are in place: the
  // pnpm or Yarn version that launched the scaffold, so Corepack installs
  // with it rather than its own default.
  await recordLaunchingPackageManager(targetDir, packageManager, {
    selected: packageManagerSelected,
  });

  // Step 6b: Write pnpm-workspace.yaml carrying the native-dependency build
  // allowlist. pnpm 10+ blocks dependency build scripts by default and pnpm 11
  // ignores the package.json `pnpm` field, so this file is what lets
  // better-sqlite3/sharp/esbuild compile. Written whatever manager installs
  // the project, so a later switch to pnpm still builds them; never inside
  // another workspace.
  const wroteWorkspaceFile = await writePnpmWorkspaceFile(
    targetDir,
    packageManager
  );

  // Step 6c: Give the project the real names for the files the template ships renamed — the
  // ignore file npm strips out of the tarball, and the agent guide kept inert in the source.
  // The placeholder map is built here rather than at step 9 because a merge into a file the
  // developer already had must render the incoming text itself; step 9 then skips what it
  // merged, so their prose is never rewritten.
  const placeholders = buildPlaceholderMap({ database, projectName });
  if (approach) {
    placeholders["{{approach}}"] = approach;
  }
  const alreadyRendered = await restoreShippedNames(
    targetDir,
    placeholders,
    packageManager
  );
  // The person's own example file is theirs: a token in their text stays.
  if (keepTargetExample) alreadyRendered.add(".env.example");

  // Step 6d: Undo the side effect of the workspace file above for the pnpm versions that
  // read it as a workspace declaration. Only for pnpm, because npm warns about the setting
  // on every command — see generateNpmrc — and only when that file was written.
  if (wroteWorkspaceFile) await writeScaffoldNpmrc(targetDir, packageManager);

  // Step 7: Create SQLite data directory if needed
  // SQLite stores its database file at ./data/nextly.db and the parent
  // directory must exist before the adapter can create the file.
  if (database.type === "sqlite") {
    await fs.ensureDir(path.join(targetDir, "data"));
    await ignoreSqliteDatabase(targetDir);
  }

  // Step 8: Write a database-specific next.config.ts so the scaffold only
  // externalizes the selected adapter and its driver.
  await fs.writeFile(
    path.join(targetDir, "next.config.ts"),
    buildNextConfigTemplate(database),
    "utf-8"
  );

  // Step 9: Replace placeholders in all text files, except the ones step 6c already rendered
  // while merging them into content the developer wrote.
  await replacePlaceholders(targetDir, placeholders, alreadyRendered);
}

/**
 * Copy the plugin template (D44/D45): the whole tree (src/ + embedded dev/ +
 * tsconfig/tsdown/vitest/eslint), a generated plugin package.json, the dev/
 * playground's .env, then fill `{{pluginName}}` / `{{nextlyRange}}`. No app
 * base, next.config, or root .env.
 */
async function copyPluginTemplate(opts: {
  projectName: string;
  typeDir: string;
  targetDir: string;
  packageManager: PackageManager;
  source: NextlySource;
}): Promise<void> {
  const { projectName, typeDir, targetDir, packageManager, source } = opts;

  if (!(await fs.pathExists(typeDir))) {
    throw new Error(
      `Plugin template not found at ${typeDir}. The package may be corrupted or the download failed.`
    );
  }

  // Copy the whole template tree, minus skip-files.
  await fs.copy(typeDir, targetDir, {
    overwrite: true,
    filter: src => !SKIP_FILES.has(path.basename(src)),
  });

  const packageJsonContent = await generatePluginPackageJson(
    projectName,
    source
  );
  await fs.writeFile(
    path.join(targetDir, "package.json"),
    packageJsonContent,
    "utf-8"
  );

  // Give the dev/ playground its env, so the first `pnpm dev` boots on SQLite.
  // Without dev/.env there is no DB_DIALECT, the playground falls back to
  // PostgreSQL and stops at start-up asking for DATABASE_URL. `overwrite:
  // false` keeps a dev/.env the developer already has in the target.
  const devEnvExample = path.join(targetDir, "dev", ".env.example");
  if (await fs.pathExists(devEnvExample)) {
    await fs.copy(devEnvExample, path.join(targetDir, "dev", ".env"), {
      overwrite: false,
    });
  }

  // Write pnpm-workspace.yaml carrying the native-dependency build allowlist.
  // pnpm 11 ignores the package.json `pnpm` field, and the embedded dev/
  // playground uses better-sqlite3 (native build) — so this file is what lets
  // `pnpm install` build it instead of aborting with ERR_PNPM_IGNORED_BUILDS.
  // Whatever manager installs it, outside another workspace, as for an app.
  const wroteWorkspaceFile = await writePnpmWorkspaceFile(
    targetDir,
    packageManager
  );

  // The plugin scaffold is a git repository too, and npm strips its ignore file the same way. It
  // carries its own agent guide — a publishable library rather than an app, so the base guide
  // would describe the wrong project — and that guide is restored by the same table.
  const nextlyRange = await resolvePluginNextlyRange(source);
  const placeholders = buildPlaceholderMap({
    pluginName: projectName,
    nextlyRange,
  });
  const alreadyRendered = await restoreShippedNames(
    targetDir,
    placeholders,
    packageManager
  );

  // It installs like any other project too, so it meets the same workspace-root refusal the
  // pnpm workspace file provokes on pnpm 9 — through the same writer as the app path, and
  // only when that file was written.
  if (wroteWorkspaceFile) await writeScaffoldNpmrc(targetDir, packageManager);

  // Fill plugin placeholders across the copied tree (src/ + dev/), leaving alone whatever was
  // rendered while merging into a file the developer already had.
  await replacePlaceholders(targetDir, placeholders, alreadyRendered);
}
