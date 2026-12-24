import type { GeneratedFiles } from "./generators/generated-files";
import type { PackageManager, PlanAnswers } from "./plan";
import type { CodingTool, Feature, Host } from "./plan/values";
import type { PlanFindings } from "./plan/warnings";

/**
 * A template the scaffold copies, by its folder under `templates/`.
 * "plugin" scaffolds a publishable Nextly plugin package + embedded /dev
 * playground. "blog" names the removed Blog template's folder, which the copy
 * functions still read while the folder stays in the repository; no run can
 * choose it (see {@link StartTemplate}).
 */
export type ProjectType = "blank" | "blog" | "plugin";

/** The templates a run can start from: each one the installer carries. */
export type StartTemplate = Exclude<ProjectType, "blog">;

/**
 * Schema approach selection for content templates.
 * - code-first: Full schema definitions in nextly.config.ts (like Payload CMS)
 * - visual: Empty config, schemas created via Admin Panel UI (like Strapi/WordPress)
 * - both: Core schemas in code, additional schemas creatable via Admin Panel
 */
export type ProjectApproach = "code-first" | "visual";

/** A template the installer offers, as its registry lists it. */
export interface TemplateManifest {
  name: StartTemplate;
  label: string;
  description: string;
  hint: string;
  collections: string[];
  singles: string[];
  hasFrontendPages: boolean;
  recommendedDatabase: string;
  release: string;
}

/**
 * Supported database types
 */
export type DatabaseType = "postgresql" | "mysql" | "sqlite";

/**
 * Supported package managers: the setup plan's list.
 */
export type { PackageManager };

/**
 * Database configuration for scaffolding
 */
export interface DatabaseConfig {
  type: DatabaseType;
  adapter: string;
  /** Database driver peer dependency (e.g., pg, better-sqlite3, mysql2) */
  databaseDriver: string;
  connectionUrl: string;
  envExample: string;
}

/**
 * Detected project information
 */
export interface ProjectInfo {
  isNextJs: boolean;
  isAppRouter: boolean;
  hasTypescript: boolean;
  packageManager: PackageManager;
  nextVersion: string | null;
  srcDir: boolean;
  appDir: string;
}

/**
 * Options for createNextly function
 */
export interface CreateNextlyOptions {
  /** Working directory (defaults to process.cwd()) */
  cwd?: string;
  /** Skip interactive prompts and use defaults */
  defaults?: boolean;
  /**
   * Pre-selected template. The Blog template was removed: a call naming it
   * is refused, with nothing written.
   */
  projectType?: StartTemplate;
  /** Pre-selected database type */
  database?: DatabaseType;
  /**
   * Where the site will run (`--host`). It adds the packages that host needs
   * to a new project's package.json and to an existing app's install; left
   * out, the host is not known and nothing is added.
   */
  host?: Host;
  /** Skip dependency installation (useful for local testing before packages are published) */
  skipInstall?: boolean;
  /** Use yalc for local package installation (for testing before npm publish) */
  useYalc?: boolean;
  /**
   * Project name derived from the CLI's positional `[directory]` argument.
   * Must be a bare directory name (no slashes). Callers pass the basename
   * of the user-provided argument.
   */
  projectNameFromArg?: string;
  /**
   * When true, the CLI was invoked with "." meaning "install in current directory".
   * Different from projectNameFromArg which creates a subdirectory.
   */
  installInCwd?: boolean;
  /**
   * @deprecated Changes nothing: the schema approach question was retired,
   * since code and the Schema Builder mix freely.
   */
  approach?: ProjectApproach;
  /** Path to a local templates directory, read instead of the bundled one (development) */
  localTemplatePath?: string;
  /**
   * @deprecated Changes nothing: no template is downloaded any more; every
   * one comes with the installer.
   */
  branch?: string;
  /**
   * Whether to add the Nextly skills for coding agents to the project.
   * True adds them and false skips them, without asking; left out, the
   * developer is asked, and defaults mode adds them.
   */
  skills?: boolean;
  /**
   * The coding tools the skills are for, which decide the folders they are
   * written to (`skillHomesFor`): `.claude/skills/`, `.agents/skills/` or
   * both. Left out, both.
   */
  agents?: readonly CodingTool[];
  /**
   * The features ticked at install. Each that is a plugin is added by the new
   * project's own `nextly plugins add` once it is installed.
   */
  features?: readonly Feature[];
  /** The site's languages, the main one first, as the plan holds them. */
  languages?: readonly string[];
  /**
   * The database's connection string, from `--database-url`. A secret: it is
   * written only to the ignored `.env` and printed nowhere.
   */
  databaseUrl?: string;
  /**
   * The connection string came in the process arguments, where shell history
   * and process lists keep it, rather than from standard input.
   */
  databaseUrlInArguments?: boolean;
  /**
   * The command's own arguments. Every message masks any of them that may be
   * a connection string, whichever flag it was given to, since an error can
   * echo an argument back. Defaults to the process's arguments.
   */
  commandArguments?: readonly string[];
  /** `--package-manager`: installs with it and pins its own version. */
  packageManager?: PackageManager;
  /**
   * `--join-workspace`: a new project inside a workspace joins its list
   * without being asked, with or without a terminal. Left out, the person is
   * asked where someone can be, and the project stands apart where no one can.
   */
  joinWorkspace?: boolean;
  /** false for `--no-git`; acted on where the scaffold makes a repository. */
  git?: boolean;
  /**
   * Whether a prompt can be shown. False (no terminal) makes a run that is
   * missing an answer stop before writing anything, naming the flags to
   * pass. Left out, prompts are allowed, as for a direct call.
   */
  interactive?: boolean;
  /**
   * The setup plan's answers this run was given, by flags or a preset; the
   * questions ask the rest, and without a terminal the missing ones are
   * named. Each fills `projectType`, `database` or `skills` where that is
   * left out; left out, they are read from those options.
   *
   * @experimental
   */
  planAnswers?: PlanAnswers;
  /**
   * Stop once every answer is in and checked, the connection test among the
   * checks, before anything is written or installed.
   *
   * @experimental
   */
  dryRun?: boolean;
  /**
   * Called once every answer is in and checked, before anything is written,
   * with the answers the questions gave (none for a run that asked none),
   * what the connection test found in the database, and the package manager
   * a new project installs with, read from the folder chosen once its
   * conflict is answered.
   *
   * @experimental
   */
  onAnswered?: (
    asked: PlanAnswers,
    findings: PlanFindings,
    folder: { packageManager?: PackageManager }
  ) => void;
  /**
   * Called when the project is made, or a dry run has checked everything:
   * the project's folder, and the next steps one line each.
   *
   * @experimental
   */
  onFinished?: (finished: { path: string; next: string[] }) => void;
}

/**
 * Result of environment file generation: what was written, extended or left
 * alone, and what the person should change in a value that was already there.
 * Neither ever holds an env value.
 */
export interface EnvGenerationResult {
  files: GeneratedFiles;
  warnings: string[];
}
