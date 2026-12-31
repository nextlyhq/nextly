// The helpers a run of createNextly calls live in `./create-nextly/`, one
// module per area; this file keeps the run itself.

import path from "path";

import { installErrorCode } from "@nextlyhq/telemetry";
import fs from "fs-extra";

import { connectedLine, testConnection } from "./connection-test";
import { connectInteractively } from "./connection-test/prompt";
import {
  settleWorkspace,
  workspaceManagerRefusal,
} from "./create-nextly/join-workspace";
import { withPlanAnswers, cwdProjectName } from "./create-nextly/run-options";
import {
  refuseMixedManagers,
  stopAtConfig,
  stepFailedMessage,
} from "./create-nextly/stops";
import {
  type BundledSkill,
  bundledSkillsVersion,
  projectNextlyVersion,
  readBundledSkills,
  skillsVersionMismatch,
  skillHomesFor,
  writeAgentSkills,
} from "./generators/agent-skills";
import { generateEnv } from "./generators/env";
import { generateIntoExistingApp } from "./generators/existing-app";
import type { GeneratedFiles } from "./generators/generated-files";
import {
  type MediaRouteTemplates,
  readMediaRouteTemplates,
} from "./generators/media-routes";
import { reportGeneratedFiles } from "./generators/report";
import { configuredTypesFile } from "./generators/types";
import {
  installDependencies,
  installFromWorkspaceRoot,
  nextlyPackagesToInstall,
} from "./installers/dependencies";
import {
  addFeatures,
  FEATURE_PLUGINS,
  FeatureAddError,
  featureCommand,
  languagesLine,
  pluginFeatures,
} from "./installers/features";
import {
  firstCommitCommands,
  makeFirstCommit,
} from "./installers/first-commit";
import {
  FirstFilesError,
  firstFilesCommands,
  generatedTypesAreEmpty,
  writeExistingAppTypes,
  writeFirstFiles,
} from "./installers/first-files";
import { recordLaunchingPackageManager } from "./installers/package-manager-field";
import { nextlyCommand } from "./installers/project-cli";
import { DATABASES, connectionMismatch } from "./lib/choices";
import { holdsCredentials, scrubbed } from "./lib/connection-string";
// The Next.js / React check an existing app passes before anything is written.
import {
  frameworkVersionMessage,
  frameworkVersionProblems,
} from "./lib/framework-versions";
import { missingAnswers, missingAnswersMessage } from "./lib/missing-answers";
import {
  nextlySource,
  nextlyVersionConflictMessage,
  nextlyVersionConflicts,
} from "./lib/nextly-release";
import { packageVersion } from "./lib/package-version";
import { MIGRATIONS_DIR } from "./lib/project-paths";
import { localTemplateSource } from "./lib/templates";
// The prompt layer and colours, shaped for a screen that is not a terminal
// and for --json, where standard output holds only the JSON document.
import { pc, ui as p } from "./output/ui";
import { CODING_TOOLS, type PlanAnswers } from "./plan";
import {
  BLOG_REMOVED_MESSAGE,
  REMOVED_BLOG_TEMPLATE,
  answersOfOptions,
  databaseTypeFor,
  insideGitRepository,
  planDatabaseOf,
  planEnvironment,
  projectTypeFor,
} from "./plan/from-flags";
import {
  type PlanFindings,
  existingTablesWarning,
  formatPlanWarning,
} from "./plan/warnings";
import { DATABASE_CONFIGS, DATABASE_LABELS } from "./prompts/database";
import { runGuidedSetup } from "./prompts/guided";
import { guidedTerminal } from "./prompts/guided-terminal";
import {
  DEFAULT_PROJECT_NAME,
  isExistingNextProject,
  promptDirectoryConflict,
  promptForProjectName,
} from "./prompts/project-name";
import { getTemplatePromptOptions } from "./prompts/template";
import type {
  CreateNextlyOptions,
  DatabaseConfig,
  DatabaseType,
  EnvGenerationResult,
  PackageManager,
  StartTemplate,
} from "./types";
import { stopInstall } from "./usage-data/exit";
import { guidedUsage } from "./usage-data/guided";
import { activeInstall, usageDoneLine } from "./usage-data/run";
import {
  detectAppPackageManager,
  detectPluginPackage,
  detectProject,
  newProjectPackageManager,
  workspaceManager,
} from "./utils/detect";
import { emptyDirectory, isDirectoryNotEmpty } from "./utils/fs";
import { binaryRunner, scriptRunner } from "./utils/package-manager-commands";
import { pluginNodeRefusal } from "./utils/plugin-node";
import { copyTemplate, resolveTemplatePath } from "./utils/template";
import { findEnclosingWorkspace } from "./utils/workspace";

/**
 * Main entry point for scaffolding Nextly in a Next.js project.
 *
 * Two flows:
 * 1. Empty directory -> scaffold Next.js + install Nextly
 * 2. Existing Next.js project -> install Nextly into it
 *
 * Interactive prompt order:
 * 1. Project name (or detect existing project)
 * 2. Template selection (blank, plugin)
 * 3. Database selection (sqlite, postgresql, mysql)
 * 4. Database connection string (only for postgresql/mysql)
 */
export async function createNextly(
  options: CreateNextlyOptions = {}
): Promise<void> {
  // The Blog template was removed. A call naming it (from JavaScript, or
  // built against an older release's types) is refused before anything is
  // read, asked or written, as the command line refuses `-t blog`.
  if ((options.projectType as string | undefined) === REMOVED_BLOG_TEMPLATE) {
    p.cancel(BLOG_REMOVED_MESSAGE, "removed-choice");
    return stopInstall(2, { step: "project", error_code: "unknown" });
  }
  const { defaults = false, skipInstall = false, useYalc = false } = options;
  // Masked in every message: an error can echo back any of them.
  const commandArguments = options.commandArguments ?? process.argv.slice(2);
  // Where the project's Nextly packages come from, decided once: this CLI's
  // own release unless a source was asked for (see NextlySource). `branch`
  // is no source any more: no template is downloaded, so it changes nothing.
  const source = nextlySource({
    cliVersion: packageVersion(),
    useYalc,
    localTemplatePath: options.localTemplatePath,
  });
  // installInCwd may flip to true at the interactive prompt when the user
  // answers with "." or "./", so it has to be mutable.
  let installInCwd = options.installInCwd ?? false;
  let { cwd = process.cwd() } = options;
  // Set when a new project lands inside a workspace and does not join it. Its
  // own install is then skipped: it would run without the workspace's
  // settings (its allowed native builds among them), and the steps to join
  // and install from the root are printed instead.
  let standsApart = false;
  // Set when a new project joined the workspace it sits inside: the root it
  // installs from (see settleWorkspace).
  let workspaceRoot: string | undefined;

  let isFreshProject = false;
  let projectName: string | undefined;

  // --- Header ---
  // Names the product the way the README and npm describe it, so the first
  // line a new user sees matches what they searched for and read.
  p.intro(pc.bold(pc.cyan("Nextly")) + pc.dim(" - Open-source Next.js CMS"));

  // --- Step 1: Detect or prompt for project name ---

  // The plugin template creates a standalone package and never installs into an
  // app. Run from inside a Next.js app, which is a natural place to start a
  // plugin for it, it still takes the fresh-scaffold path: installing into the
  // app would add app dependencies and config and never copy the plugin.
  options = withPlanAnswers(options);
  const existingProject =
    options.projectType !== "plugin" && (await isExistingNextProject(cwd));
  // A new project on a terminal is set up by the guided questions and their
  // review. A run that asks nothing (--yes, no terminal), an existing app,
  // and a direct call that doesn't say a terminal is there keep the
  // questions below.
  const guided = options.interactive === true && !defaults && !existingProject;

  // --- PostgreSQL or MySQL with no string given reads DATABASE_URL ---
  //
  // As the app will once it runs. Here for a run that asks no questions, so
  // it does not count the string as missing; a run that asks the connection
  // question falls back to it only when the answer is empty. A DATABASE_URL
  // for another database (a SQLite file, say) is left alone rather than
  // refused: it was set for something else, not given to this run.
  const environmentUrl = process.env.DATABASE_URL?.trim();
  /** DATABASE_URL when it is a string for `database`; undefined otherwise. */
  const environmentUrlFor = (database: DatabaseType) =>
    environmentUrl && !connectionMismatch(database, environmentUrl)
      ? environmentUrl
      : undefined;
  if (
    options.databaseUrl === undefined &&
    environmentUrl &&
    (options.interactive === false || defaults) &&
    options.projectType !== "plugin" &&
    (options.database === "postgresql" || options.database === "mysql")
  ) {
    if (connectionMismatch(options.database, environmentUrl)) {
      p.log.warn(
        `DATABASE_URL is not a ${options.database === "postgresql" ? "PostgreSQL" : "MySQL"} connection string, so it was not used.`
      );
    } else {
      options = { ...options, databaseUrl: environmentUrl };
    }
  }

  // --- The connection string agrees with the database ---
  //
  // Here, not only in the command line, so a direct call cannot write a URL
  // beside another database's dialect and adapter. A Plugin's playground
  // runs on SQLite and writes no string: one given is set aside below, with
  // a notice, so there is no database to check it against.
  if (options.databaseUrl !== undefined && options.projectType !== "plugin") {
    const mismatch = connectionMismatch(options.database, options.databaseUrl);
    if (mismatch) {
      p.cancel(mismatch);
      return stopInstall(1, { step: "review", error_code: "unknown" });
    }
  }

  // --- Without a terminal, every answer comes from a flag ---
  //
  // Checked before any prompt, install or write, so a run in CI that lacks
  // an answer stops with nothing written and names every flag it needs at
  // once, rather than failing at the first prompt.
  if (options.interactive === false) {
    const folderName = installInCwd
      ? undefined
      : (options.projectNameFromArg ??
        (defaults ? DEFAULT_PROJECT_NAME : undefined));
    const target = installInCwd
      ? cwd
      : folderName
        ? path.join(cwd, folderName)
        : undefined;
    const missing = missingAnswers({
      defaults,
      existingProject,
      folderGiven: installInCwd || options.projectNameFromArg !== undefined,
      targetNotEmpty:
        !existingProject &&
        target !== undefined &&
        (await isDirectoryNotEmpty(target)),
      targetLabel: installInCwd ? "the current folder" : `"${folderName}"`,
      answers: options.planAnswers ?? answersOfOptions(options),
      databaseUrl: options.databaseUrl,
    });
    if (missing.length > 0) {
      p.cancel(missingAnswersMessage(missing), "missing-answers");
      // Its own code, so this refusal to guess is counted apart from the
      // installs that failed.
      return stopInstall(1, { step: "review", error_code: "answers_missing" });
    }
  }

  if (existingProject) {
    p.log.success(`${pc.green("Next.js")} project detected`);

    // An app on a Next.js, React or React DOM outside the supported ranges
    // would install Nextly and then fail at build or at run time. It is
    // refused here, the first thing the existing-app path does after reading
    // package.json and before any prompt, install or write, so the app is
    // left exactly as it was and the person answers nothing first.
    const frameworkProblems = await frameworkVersionProblems(cwd);
    if (frameworkProblems.length > 0) {
      p.cancel(
        frameworkVersionMessage(
          frameworkProblems,
          await detectAppPackageManager(cwd)
        )
      );
      return stopInstall(1, { step: "review", error_code: "unknown" });
    }

    if (!defaults) {
      const shouldInstall = await p.confirm({
        message: "Install Nextly in this project?",
        initialValue: true,
      });

      if (p.isCancel(shouldInstall) || !shouldInstall) {
        p.cancel("Cancelled. No changes were made.");
        return;
      }
    }
  } else if (installInCwd) {
    // "." was passed but it's not a Next.js project - scaffold in cwd
    projectName = cwdProjectName(cwd);
    isFreshProject = true;
  } else {
    // Interactive or defaults: get project name
    if (options.projectNameFromArg) {
      projectName = options.projectNameFromArg;
    } else if (guided) {
      // The guided setup's first question asks it.
      projectName = undefined;
    } else if (!defaults) {
      // Single source of truth for the project-name prompt. The helper
      // funnels the user's answer through the same resolver as the
      // positional CLI argument so "." / "./" / "./foo" / "foo/" behave
      // identically on the command line and at the prompt.
      const result = await promptForProjectName();
      if (result.kind === "cancelled") {
        p.cancel("Cancelled.");
        return;
      }
      if (result.value.installInCwd) {
        installInCwd = true;
        projectName = cwdProjectName(cwd);
      } else {
        projectName = result.value.projectName ?? DEFAULT_PROJECT_NAME;
      }
    } else {
      projectName = DEFAULT_PROJECT_NAME;
    }

    isFreshProject = true;
  }

  // --- One package manager per project ---
  //
  // Now that the folder is known, before anything is written: a project, or
  // the workspace a new one joins, already set up for one manager keeps it.
  if (options.packageManager) {
    const appDir =
      existingProject || installInCwd
        ? cwd
        : projectName
          ? path.join(cwd, projectName)
          : undefined;
    if (appDir) {
      await refuseMixedManagers(appDir, options.packageManager);
    }
  }

  // --- Step 1b: Directory-conflict recovery ---
  //
  // Resolve any "directory already has files" conflict NOW, before the user
  // wastes time answering template / database prompts. The
  // original bug (silent fall-through to a cwd install that aborted after
  // five answered prompts) is the reason this check exists; running it
  // late would partially re-create that bad UX.
  //
  // `allowExistingTarget` is captured here and reused by the scaffold step
  // below. It's only meaningful when `isFreshProject` is true; for the
  // "install into existing Next project" path, the user has already
  // consented to using their current directory.
  let allowExistingTarget = false;
  // Asked now, done later: the directory is emptied only after every check
  // that can still refuse the scaffold, so a refusal leaves it as it was.
  let clearTargetDir: string | undefined;
  // The guided setup asks this itself, through its own prompts.
  if (isFreshProject && projectName && !guided) {
    const conflictTargetDir = installInCwd ? cwd : path.join(cwd, projectName);
    if (await isDirectoryNotEmpty(conflictTargetDir)) {
      const targetLabel = installInCwd
        ? "the current directory"
        : `"${projectName}"`;
      const choice = await promptDirectoryConflict(targetLabel);
      if (choice === "cancel") {
        p.cancel("Cancelled. No changes were made.");
        return;
      }
      // Both "remove" and "ignore" tell copyTemplate the conflict has
      // already been negotiated with the user. emptyDirectory only
      // empties the directory (it preserves `.git`), so the dir still
      // exists afterwards — copyTemplate's "directory already exists"
      // guard would still trip on the subdirectory path unless we
      // flip the flag here.
      allowExistingTarget = true;
      if (choice === "remove") {
        clearTargetDir = conflictTargetDir;
      }
      // "ignore" falls through — overlay the template on top of
      // existing files (fs.copy overwrites by default).
    }
  }

  // The setup plan's answers the questions give, for the plan the run
  // reports; none for a run that asks nothing.
  const asked: PlanAnswers = {};
  // What the guided setup's connection test found, when it ran one.
  const guidedFindings: PlanFindings = {};
  let testedByGuide = false;

  // --- The guided questions and their review ---
  //
  // Every answer is asked, or shown on the review, before anything is
  // written; the answers then take today's creation path below, as the
  // flags do.
  if (guided) {
    const guidedResult = await runGuidedSetup({
      cwd,
      // Its folder question is asked by the guided setup, with its keys.
      ...(isFreshProject && projectName
        ? { named: { projectName, installInCwd } }
        : {}),
      // An explicit package manager is an answer too, as the install uses it.
      given: {
        ...(options.planAnswers ?? answersOfOptions(options)),
        ...(options.packageManager === undefined
          ? {}
          : { packageManager: options.packageManager }),
      },
      ...(options.databaseUrl !== undefined
        ? { connectionString: options.databaseUrl }
        : {}),
      databaseUrl: environmentUrl || undefined,
      currentFolderName: cwdProjectName(cwd),
      environmentFor: async (dir, emptied) => {
        const env = await planEnvironment(dir);
        return emptied
          ? {
              ...env,
              detectedPackageManager: await newProjectPackageManager(dir, {
                emptied,
              }),
            }
          : env;
      },
      isNotEmpty: isDirectoryNotEmpty,
      connect: (dialect, url, io) => connectInteractively(dialect, url, { io }),
      // A dry run changes nothing, so it never offers to create a database.
      dryRun: Boolean(options.dryRun),
      usage: guidedUsage(Boolean(options.dryRun)),
      terminal: guidedTerminal(),
    });
    if (guidedResult.status === "cancelled") {
      // A preset saved on the review is a change the person asked for.
      p.cancel(
        guidedResult.savedPreset === undefined
          ? "Cancelled. No changes were made."
          : `Cancelled. Nothing was created; the preset "${guidedResult.savedPreset}" stays saved.`
      );
      return;
    }
    const { folder, answers, plan } = guidedResult;
    projectName = folder.projectName;
    installInCwd = folder.installInCwd;
    allowExistingTarget = folder.allowExistingTarget;
    clearTargetDir = folder.clearTargetDir;
    Object.assign(asked, answers);
    Object.assign(guidedFindings, guidedResult.findings);
    testedByGuide = guidedResult.connectionString !== undefined;
    options = {
      ...options,
      projectType: projectTypeFor(plan.start),
      database: databaseTypeFor(plan.db),
      // The server string the questions tested, or a SQLite file given by
      // flag, kept while the database is still SQLite.
      databaseUrl:
        guidedResult.connectionString ??
        (plan.db === "sqlite" &&
        options.databaseUrl !== undefined &&
        connectionMismatch("sqlite", options.databaseUrl) === undefined
          ? options.databaseUrl
          : undefined),
      skills: plan.agents.length > 0,
      agents: plan.agents,
      // A plugin is asked nothing about hosting; its plan has no host.
      host: plan.start === "plugin" ? undefined : plan.host,
      packageManager:
        guidedResult.chosen.packageManager ?? options.packageManager,
      git: plan.git,
      // What the creation step adds, and what it tells the person to add.
      features: plan.start === "plugin" ? [] : plan.features,
      languages: plan.start === "plugin" ? [] : plan.languages,
    };
    // A package manager chosen on the review is held to the folder's own.
    if (options.packageManager) {
      // A folder whose files are to be removed holds no manager to them.
      await refuseMixedManagers(
        installInCwd ? cwd : path.join(cwd, projectName),
        options.packageManager,
        { emptied: clearTargetDir !== undefined }
      );
    }
  }

  // --- Step 2: Template selection ---

  let projectType: StartTemplate;

  if (options.projectType) {
    // Honour an explicit --template flag regardless of project kind.
    projectType = options.projectType;
  } else if (defaults || existingProject) {
    // Existing Next.js projects always get the blank template by default:
    // the app keeps its own front end.
    projectType = "blank";
  } else {
    const template = await p.select({
      message: "Pick a starting template:",
      options: getTemplatePromptOptions(),
    });

    if (p.isCancel(template)) {
      p.cancel("Cancelled.");
      return;
    }

    // Every option is a start the installer carries, so the answer is
    // what is made.
    projectType = template;
    asked.start = projectType;
  }

  // A plugin's Node floor is its build tools' and the Nextly packages' it
  // installs, so a Node below it is refused here, before anything is
  // written, rather than scaffolded into a project whose first build fails.
  if (projectType === "plugin") {
    const refusal = pluginNodeRefusal(process.versions.node);
    if (refusal) {
      p.cancel(refusal);
      return stopInstall(1, { step: "review", error_code: "unknown" });
    }
  }

  // --- Step 4 (removed): demo-content prompt ---
  // SeedDemoContentCard prompts the user instead. The --demo-data
  // CLI flag still parses (for backwards compatibility) but is now
  // a no-op.

  // --- Step 5: Database selection ---

  let databaseType: DatabaseType;

  if (projectType === "plugin") {
    // The plugin playground always runs on SQLite (dev/.env.example), so an
    // answer here would be collected and then ignored.
    if (options.database && options.database !== "sqlite") {
      p.log.warn(
        `The plugin playground runs on SQLite; --database ${options.database} does not apply.`
      );
    }
    databaseType = "sqlite";
  } else if (options.database) {
    databaseType = options.database;
  } else if (defaults) {
    databaseType = "sqlite";
  } else {
    const db = await p.select({
      message: "Which database will you use?",
      options: DATABASES.map(value => ({
        value,
        label: DATABASE_LABELS[value].label,
        hint: DATABASE_LABELS[value].hint,
      })),
    });

    if (p.isCancel(db)) {
      p.cancel("Cancelled.");
      return;
    }

    databaseType = db;
    asked.db = planDatabaseOf(db);
  }

  const database: DatabaseConfig = {
    type: databaseType,
    ...DATABASE_CONFIGS[databaseType],
  };

  // --- Step 6: Database connection string (only for PostgreSQL/MySQL) ---

  let databaseUrl: string;
  // Whether the person gave the string (a flag, DATABASE_URL or an answer),
  // rather than the run falling back to the example one.
  let urlGiven = false;

  if (projectType === "plugin" && options.databaseUrl) {
    p.log.warn(
      "The plugin playground runs on SQLite; --database-url does not apply."
    );
  }

  if (options.databaseUrl && projectType !== "plugin") {
    // Given with --database-url (from the arguments or standard input).
    databaseUrl = options.databaseUrl;
    urlGiven = true;
  } else if (databaseType === "sqlite") {
    // SQLite: auto-fill, no prompt needed
    databaseUrl = "file:./data/nextly.db";
  } else if (defaults) {
    // Defaults mode for PG/MySQL: DATABASE_URL, else a placeholder the
    // person sets in .env.
    const fromEnvironment = environmentUrlFor(databaseType);
    databaseUrl = fromEnvironment || database.connectionUrl;
    urlGiven = fromEnvironment !== undefined;
  } else {
    const placeholders: Record<string, string> = {
      postgresql: "postgresql://user:password@localhost:5432/nextly",
      mysql: "mysql://user:password@localhost:3306/nextly",
    };

    const dbLabel = databaseType === "postgresql" ? "PostgreSQL" : "MySQL";

    // Masked: the URL carries a password, and a visible answer stays in the
    // terminal's scrollback and in any recorded session.
    const url = await p.password({
      message: `Paste your ${dbLabel} connection string (hidden; leave empty to set it in .env later, e.g. ${placeholders[databaseType]}):`,
      mask: "*",
    });

    if (p.isCancel(url)) {
      p.cancel("Cancelled.");
      return;
    }

    // The answer, else DATABASE_URL, else a placeholder.
    const given = url?.trim() || environmentUrlFor(databaseType);
    databaseUrl = given || database.connectionUrl;
    urlGiven = Boolean(given);
  }

  // --- The connection is tested before anything is written ---

  // What the test finds in the database, for the plan's warnings.
  const findings: PlanFindings = { ...guidedFindings };
  //
  // For a run that asked no connection question: without a terminal, or
  // with --yes; and for every dry run, which reports the connection as
  // checked. A placeholder, used when no string was given at all, is not
  // tested: the person is told to set DATABASE_URL in .env instead.
  if (
    projectType !== "plugin" &&
    databaseType !== "sqlite" &&
    urlGiven &&
    !testedByGuide &&
    (options.interactive === false || defaults || options.dryRun)
  ) {
    const tested = await testConnection(databaseType, databaseUrl);
    if (!tested.ok) {
      // Masked as every other message about the string is, should a part of
      // it read as the host or the database's name.
      p.cancel(
        scrubbed(
          tested.cause === "database-missing" && tested.database
            ? `${tested.message} Create it, then run again.`
            : tested.message,
          commandArguments,
          databaseUrl
        )
      );
      return stopInstall(1, {
        step: "set_up_database",
        error_code: "db_connection_failed",
      });
    }
    p.log.success(
      scrubbed(connectedLine(tested), commandArguments, databaseUrl)
    );
    // The server's own words: through the same masking as every line here.
    if (tested.variantWarning) {
      p.log.warn(
        scrubbed(tested.variantWarning, commandArguments, databaseUrl)
      );
    }
    if (tested.existingTables) {
      findings.existingTables = tested.existingTables;
      p.log.warn(
        formatPlanWarning(existingTablesWarning(tested.existingTables), {
          terminal: Boolean(process.stdout.isTTY),
        })
      );
    }
  }

  // --- Step 7: Skills for coding agents ---
  //
  // Asked for an app, new or existing; a plugin is a library and the skills
  // are about building an app. Read now, before anything is installed or
  // written, so a broken bundle stops the run while the project is untouched.

  let agentSkills: BundledSkill[] = [];
  // The release the bundled skills were checked against, from their own
  // frontmatter; which projects get them is decided by it.
  let agentSkillsVersion = "";
  if (projectType !== "plugin" && options.skills !== false) {
    let addSkills = true;
    // Asked only when no flag or preset answered it.
    if (!defaults && options.skills === undefined) {
      const answer = await p.confirm({
        message:
          "Add Nextly skills for coding agents (Claude Code, Codex, Grok Build)?",
        initialValue: true,
      });
      if (p.isCancel(answer)) {
        p.cancel("Cancelled.");
        return;
      }
      addSkills = answer;
      // The skills serve each of the three coding tools.
      asked.agents = answer ? CODING_TOOLS : [];
    }
    if (addSkills) {
      try {
        agentSkills = await readBundledSkills();
        agentSkillsVersion = bundledSkillsVersion(agentSkills);
      } catch (error) {
        p.cancel(
          scrubbed((error as Error).message, commandArguments, databaseUrl)
        );
        return stopInstall(1, { step: "review", error_code: "unknown" });
      }
    }
  }

  // --- Every answer is in and checked; nothing is written yet ---

  // A new project's package manager, as the scaffold below reads it from the
  // folder chosen, once its conflict is answered: emptied, it keeps no
  // lockfile, so the launcher decides.
  const newProjectDir =
    isFreshProject && projectName
      ? installInCwd
        ? cwd
        : path.join(cwd, projectName)
      : undefined;
  // A workspace the project lands inside decides its manager, whichever
  // command started this one; a different one named on the command line is
  // refused here, before the plan is reported, a dry run ends or anything is
  // written. A failure to look only loses the workspace, never the scaffold.
  const enclosing =
    newProjectDir === undefined
      ? undefined
      : await findEnclosingWorkspace(
          newProjectDir,
          options.packageManager
        ).catch(() => undefined);
  const refusal = workspaceManagerRefusal(
    enclosing,
    enclosing
      ? await workspaceManager(enclosing).catch(() => undefined)
      : undefined,
    options.packageManager
  );
  if (refusal) {
    p.cancel(refusal, "refused");
    return stopInstall(2, { step: "review", error_code: "unknown" });
  }
  options.onAnswered?.(asked, findings, {
    packageManager:
      newProjectDir === undefined
        ? undefined
        : await newProjectPackageManager(newProjectDir, {
            emptied: clearTargetDir !== undefined,
          }),
  });
  /** A dry run's end: where the project would be, and how to make it. */
  const finishDryRun = () =>
    options.onFinished?.({
      path:
        isFreshProject && projectName && !installInCwd
          ? path.join(cwd, projectName)
          : cwd,
      next: ["Run the same command without --dry-run to create it."],
    });
  // A new project stops here. An existing app goes on through the checks
  // below that read it and refuse before writing (its router, its Nextly
  // version, the files the install would write from) and stops after them.
  if (options.dryRun && isFreshProject) {
    finishDryRun();
    return;
  }

  // --- Scaffold project from template ---

  // A new project's package manager, settled here before any file is written
  // and kept by detection below: the scaffold writes pnpm-workspace.yaml for
  // its build allowlist whatever manager installs it, so reading the files
  // back would answer differently.
  let scaffoldPackageManager: PackageManager | undefined;

  if (isFreshProject && projectName) {
    const targetDir = installInCwd ? cwd : path.join(cwd, projectName);

    const s = p.spinner();
    activeInstall()?.reach("create_files");

    try {
      s.start("Scaffolding project...");
      // Every template comes with the installer: the bundled copy, which
      // matches the packages this release installs, or the folder
      // --local-template names (development). Nothing is downloaded, so a
      // scaffold needs the network only for the package install. Read and
      // checked here, before the folder is emptied below.
      const templateSource = await localTemplateSource(
        projectType,
        options.localTemplatePath
      );

      // The answer to the directory conflict, carried out now that nothing
      // left can refuse the scaffold: the connection test, the skills question
      // and the template have all answered, so a refusal or a cancel before
      // here leaves the folder as it was. Before the package manager is read
      // from the folder, which then holds nothing of what was there.
      if (clearTargetDir) await emptyDirectory(clearTargetDir);

      // Decides whether the scaffold gets a `.npmrc`. Resolved from the user
      // agent of the command that invoked this CLI, which is the package
      // manager that will run the install a moment later; the target has no
      // lockfile yet, so nothing else could answer.
      scaffoldPackageManager =
        options.packageManager ??
        (await newProjectPackageManager(targetDir, { emptied: false }));

      await copyTemplate({
        projectName,
        projectType,
        targetDir,
        database,
        useYalc,
        templateSource,
        packageManager: scaffoldPackageManager,
        packageManagerSelected: options.packageManager !== undefined,
        // Suppress copyTemplate's "directory already exists" guard when the
        // installer has already negotiated the conflict with the user
        // (either by emptying the dir or accepting an overlay). Without
        // this, the "ignore" path would still throw on the subdirectory
        // case where the target was non-empty.
        allowExistingTarget,
        nextlySource: source,
        // Decides the hosting packages the new project's package.json declares.
        host: options.host,
      });

      if (!installInCwd) cwd = targetDir;

      s.stop("Project scaffolded");

      // A project inside a workspace got no workspace file of its own (see
      // copyTemplate). It joins that one's list if the person says so, and
      // installs from its root; otherwise it stands apart, with the steps to
      // join printed.
      if (enclosing) {
        const outcome = await settleWorkspace({
          targetDir,
          workspace: enclosing,
          manager: scaffoldPackageManager,
          join: options.joinWorkspace === true,
          canAsk: options.interactive !== false && !defaults,
        });
        if (outcome === "cancelled") {
          p.cancel("Cancelled.");
          return;
        }
        if (outcome.joined) workspaceRoot = outcome.root;
        else standsApart = true;
      }
    } catch (error) {
      s.stop("Scaffolding failed");
      // Roll back only when this CLI run created the target subdirectory
      // from scratch (`allowExistingTarget === false`). Skip rollback when:
      //   - installInCwd: the user owns their cwd; never delete it.
      //   - allowExistingTarget: the target pre-existed (user picked
      //     "remove" or "ignore"). In the "remove" case `.git` was
      //     preserved by emptyDirectory(); rolling back here would
      //     `fs.remove(targetDir)` and destroy it. In the "ignore" case a
      //     partial scaffold on top of user files is still better than
      //     losing the user's files.
      if (!installInCwd && !allowExistingTarget) {
        if (await fs.pathExists(targetDir)) {
          await fs.remove(targetDir);
        }
      }
      p.cancel(
        scrubbed((error as Error).message, commandArguments, databaseUrl)
      );
      // No message leaves the machine: the error's fixed code only.
      return stopInstall(1, {
        step: "create_files",
        error_code: installErrorCode(error, "other"),
      });
    }
  }

  // --- Detect project ---

  let projectInfo;
  {
    const s = p.spinner();
    s.start("Detecting project...");
    try {
      if (projectType === "plugin") {
        // A plugin keeps its library in src/ and its Next.js app in dev/, a
        // layout the app detector rejects ("App Router not detected").
        projectInfo = await detectPluginPackage(cwd, scaffoldPackageManager);
        s.stop("Detected plugin package");
      } else {
        projectInfo = await detectProject(
          cwd,
          scaffoldPackageManager ?? options.packageManager
        );
        s.stop(`Detected Next.js ${projectInfo.nextVersion || "unknown"}`);
      }
    } catch (error) {
      s.stop("Detection failed");
      p.cancel(
        scrubbed((error as Error).message, commandArguments, databaseUrl)
      );
      return stopInstall(1, {
        step: "create_files",
        error_code: installErrorCode(error, "config"),
      });
    }
  }

  // --- An existing app's Nextly version ---

  // Before anything is written or installed: an app that already has a Nextly
  // package at another version would end with a mixed set, which the
  // lockstep does not allow, and changing a version it chose is not this
  // CLI's to do. So it stops with the app exactly as it was.
  if (!isFreshProject && source.kind === "release") {
    const conflicts = await nextlyVersionConflicts(
      cwd,
      source.cliVersion,
      nextlyPackagesToInstall(database)
    );
    if (conflicts.length > 0) {
      p.cancel(
        nextlyVersionConflictMessage(
          conflicts,
          source.cliVersion,
          projectInfo.packageManager
        )
      );
      return stopInstall(1, { step: "review", error_code: "unknown" });
    }
  }

  // --- Read what the existing-app path writes ---

  // Every template the existing-app path writes from is read now, before the
  // install and before any file: a missing or incomplete --local-template
  // otherwise stopped the run part-way, with the config already written, so
  // a retry failed on it.
  let mediaRouteTemplates: MediaRouteTemplates | undefined;
  if (!isFreshProject) {
    try {
      mediaRouteTemplates = await readMediaRouteTemplates(
        resolveTemplatePath(options.localTemplatePath)
      );
    } catch (error) {
      return stopAtConfig(error, databaseUrl, commandArguments);
    }
  }

  // An existing app's dry run, every read-only check passed.
  if (options.dryRun) {
    finishDryRun();
    return;
  }

  // --- Install dependencies ---

  if (skipInstall || standsApart) {
    p.log.warn(
      skipInstall
        ? "Skipping dependency installation (--skip-install)"
        : "Skipping dependency installation: install from the workspace root, as above."
    );
    // The person installs by hand next, so the version that launched this
    // is recorded for that install, as the installer records it otherwise.
    if (!isFreshProject) {
      const recorded = await recordLaunchingPackageManager(
        cwd,
        projectInfo.packageManager,
        { selected: options.packageManager !== undefined }
      );
      if (recorded) {
        p.log.info(
          `Set packageManager to ${recorded} in package.json, the version that ran this, so Corepack installs with it.`
        );
      }
    }
  } else {
    const s = p.spinner();
    s.start("Installing dependencies...");
    activeInstall()?.reach("install_dependencies");
    try {
      // A project that joined its workspace installs from the root, with the
      // native builds approved there.
      const settingsChanged = workspaceRoot
        ? await installFromWorkspaceRoot(
            cwd,
            workspaceRoot,
            projectInfo.packageManager,
            source,
            projectType
          )
        : await installDependencies(
            cwd,
            projectInfo,
            database,
            source,
            isFreshProject,
            projectType,
            options.packageManager !== undefined,
            // An existing app gets the hosting packages added here.
            options.host
          );
      s.stop("Dependencies installed");
      // What the install changed in the project's own settings files, said
      // after the spinner so each line stays on screen.
      for (const note of settingsChanged) p.log.info(note);
    } catch (error) {
      s.stop("Failed to install dependencies");
      p.cancel(
        scrubbed((error as Error).message, commandArguments, databaseUrl)
      );
      return stopInstall(1, {
        step: "install_dependencies",
        error_code: installErrorCode(error, "install"),
      });
    }
  }

  // --- Generate configuration files ---

  let envResult: EnvGenerationResult | undefined;

  {
    const s = p.spinner();
    s.start("Setting up environment...");
    activeInstall()?.reach("create_files");
    // What the existing-app steps did, for the one report printed below.
    const reported: GeneratedFiles[] = [];
    // Said once the spinner stops, after what was written and left alone.
    const warnings: string[] = [];
    try {
      if (!isFreshProject) {
        // Existing project: Nextly's files, each written only where nothing
        // is, and the Next config extended.
        if (mediaRouteTemplates === undefined) {
          throw new Error("The route templates were not read before writing.");
        }
        reported.push(
          ...(await generateIntoExistingApp(
            cwd,
            projectType,
            projectInfo,
            database,
            mediaRouteTemplates
          ))
        );
      }

      // App flows generate a root .env. A plugin is a library — its env lives
      // in the embedded dev/ playground (dev/.env.example), so skip it here.
      // A URL the person typed goes to .env only; .env.example keeps the
      // database's generic example, since a project commits that file and a
      // typed URL carries its password.
      if (projectType !== "plugin") {
        const envDatabase = databaseUrl
          ? { ...database, connectionUrl: databaseUrl }
          : database;
        // With this install's usage-data lines, which stay out of git, and
        // where the site runs, which decides the example file's site role.
        envResult = await generateEnv(
          cwd,
          envDatabase,
          activeInstall()?.envLines(),
          options.host
        );
      }
      if (agentSkills.length > 0) {
        // Written only into a project on the release the skills were checked
        // against; after the install, so the release read is the one
        // installed.
        const mismatch = skillsVersionMismatch(
          await projectNextlyVersion(cwd),
          agentSkillsVersion
        );
        if (mismatch === null) {
          reported.push(
            // The update command names this CLI's release, whose tag publishes
            // this bundle; the release the skills were checked against may
            // be an older one whose tag carries no user skills.
            await writeAgentSkills(
              cwd,
              agentSkills,
              packageVersion(),
              skillHomesFor(options.agents)
            )
          );
        } else {
          warnings.push(mismatch);
        }
      }
      s.stop("Environment configured");
      // One report for every step, the env files and the skills included,
      // after the spinner stops so its lines are not drawn over. Paths, keys
      // and packages only: nothing in it ever carries an env value.
      reportGeneratedFiles(
        envResult ? [...reported, envResult.files] : reported,
        [...(envResult?.warnings ?? []), ...warnings].map(warning =>
          scrubbed(warning, commandArguments, databaseUrl)
        )
      );
    } catch (error) {
      s.stop("Failed to generate configuration");
      return stopAtConfig(error, databaseUrl, commandArguments);
    }
  }

  // --- What follows the install: the features, the types, the first commit ---
  //
  // A new app's types and first migration are written by its own CLI after
  // the features are added, since their plugins bring types and tables of
  // their own, and the first commit is made after both, so it holds a
  // project ready to deploy. A plugin's playground is not deployed, so a
  // plugin gets only the commit. A repository is made only together with its
  // first commit, for a new project outside one, unless --no-git said no.
  const writesFirstFiles = isFreshProject && projectType !== "plugin";
  // Never inside a workspace: a repository of the project's own would hide the
  // workspace from every later lookup in it, which stops at a `.git`.
  const makesRepository =
    isFreshProject &&
    options.git !== false &&
    enclosing === undefined &&
    !insideGitRepository(cwd);
  // Nothing was installed here to run the project's CLI with.
  const installed = !skipInstall && !standsApart;
  /** The commands for the steps after the features, in order. */
  const stepsAfterFeatures = (): string[] => [
    ...(writesFirstFiles ? firstFilesCommands(projectInfo.packageManager) : []),
    ...(makesRepository ? firstCommitCommands() : []),
  ];

  // --- Add the features ---

  // Each ticked feature is added by the project's own `nextly plugins add`, so
  // a project made with one matches a project that adds it later. That command
  // applies the plugin's tables to the database the env files name, so it runs
  // only where that database is known to work: SQLite, or a server address the
  // person gave. Otherwise, and when nothing was installed, the commands are
  // named in the next steps instead, never dropped.
  const features =
    projectType === "plugin" ? [] : pluginFeatures(options.features);
  const featuresLeft: string[] = [];
  let plugAndPlay = false;
  if (features.length > 0) {
    const databaseKnown =
      databaseType === "sqlite" ||
      (databaseUrl !== undefined && databaseUrl !== database.connectionUrl);
    // Yarn's Plug'n'Play installs leave no node_modules folder, and
    // `nextly plugins add` finds an installed plugin there.
    plugAndPlay =
      projectInfo.packageManager === "yarn" &&
      (await fs.pathExists(path.join(cwd, ".pnp.cjs")));
    if (skipInstall || standsApart || !databaseKnown || plugAndPlay) {
      featuresLeft.push(
        ...features.map(feature =>
          featureCommand(feature, projectInfo.packageManager)
        )
      );
    } else {
      const s = p.spinner();
      s.start(`Adding ${FEATURE_PLUGINS[features[0]].label}...`);
      try {
        await addFeatures(
          cwd,
          features,
          projectInfo.packageManager,
          ({ feature, label }) => {
            s.stop(`Added ${label}`);
            const next = features[features.indexOf(feature) + 1];
            if (next) s.start(`Adding ${FEATURE_PLUGINS[next].label}...`);
          },
          { newProject: isFreshProject }
        );
      } catch (error) {
        if (!(error instanceof FeatureAddError)) throw error;
        s.stop(`Failed to add ${FEATURE_PLUGINS[error.feature].label}`);
        // The folder is kept: everything before this step is in it, and the
        // commands finish it once the cause is fixed, this feature first.
        const after = features
          .slice(features.indexOf(error.feature) + 1)
          .map(feature => featureCommand(feature, projectInfo.packageManager));
        p.cancel(
          scrubbed(
            stepFailedMessage(error.message, cwd, [
              error.command,
              ...after,
              ...stepsAfterFeatures(),
            ]),
            commandArguments,
            databaseUrl
          )
        );
        return stopInstall(1, {
          step: "install_dependencies",
          error_code: "install_failed",
        });
      }
    }
  }

  // --- The types and the first migration ---

  if (writesFirstFiles && installed) {
    const s = p.spinner();
    s.start("Writing the types and the first migration...");
    activeInstall()?.reach("finish");
    try {
      await writeFirstFiles(cwd, projectInfo.packageManager);
      s.stop("Wrote the types and the first migration");
    } catch (error) {
      if (!(error instanceof FirstFilesError)) throw error;
      s.stop(`${error.doing} failed`);
      // The folder is kept, with no repository: a first commit is made only
      // of a project that has both.
      p.cancel(
        scrubbed(
          stepFailedMessage(error.message, cwd, [
            ...error.commands,
            ...(makesRepository ? firstCommitCommands() : []),
          ]),
          commandArguments,
          databaseUrl
        )
      );
      return stopInstall(1, {
        step: "finish",
        error_code: "config_generation_failed",
      });
    }
  }

  // --- An existing app's types ---
  //
  // Generated by the app's own CLI now that its packages and config are in,
  // in place of the placeholder, as a new project's are above. A file there
  // that is the person's own is kept, and they are told. A failed generation
  // stops the run as a new project's does (keeping every other change, with
  // the command to run again), since a caller with no terminal would
  // otherwise read success and build an app with no types.
  let typesGenerated = writesFirstFiles && installed;
  if (!isFreshProject && projectType !== "plugin" && installed) {
    const typesFile = await configuredTypesFile(cwd);
    const s = p.spinner();
    s.start("Generating the types...");
    activeInstall()?.reach("finish");
    try {
      const outcome = await writeExistingAppTypes(
        cwd,
        projectInfo.packageManager,
        typesFile
      );
      if (outcome.written) {
        s.stop(`Generated the types in ${outcome.file}`);
        typesGenerated = true;
      } else {
        s.stop("The types were not generated");
        p.log.warn(outcome.why);
      }
    } catch (error) {
      if (!(error instanceof FirstFilesError)) throw error;
      s.stop(`${error.doing} failed`);
      p.cancel(
        scrubbed(
          stepFailedMessage(error.message, cwd, error.commands),
          commandArguments,
          databaseUrl
        )
      );
      return stopInstall(1, {
        step: "finish",
        error_code: "config_generation_failed",
      });
    }
  }

  // --- The first commit ---

  if (makesRepository && installed) {
    const s = p.spinner();
    s.start("Making the first commit...");
    const commit = await makeFirstCommit(cwd);
    if (commit.made) {
      s.stop("Made a git repository with a first commit");
    } else {
      // Not a failure of the run: the project builds and deploys without one.
      s.stop("No git repository was made");
      p.log.warn(
        scrubbed(
          [
            `No git repository was made: ${commit.why}. The project is ready without one. To make it, run in ${cwd}:`,
            ...firstCommitCommands().map(command => `  ${command}`),
          ].join("\n"),
          commandArguments,
          databaseUrl
        )
      );
    }
  }

  // --- Success output ---

  const pm = projectInfo.packageManager;
  // Through the shared renderer, so the next-steps screen and the agent guide written into the
  // project cannot disagree about how this manager spells "run a script".
  const devCommand = `${scriptRunner(pm)} dev`;

  // Build next steps content
  const lines: string[] = [];

  if (isFreshProject && projectName && !installInCwd) {
    lines.push(`  ${pc.bold("cd")} ${projectName}`);
  }
  // Nothing was installed, so every step that needs the packages is named,
  // in the order it runs: the install, each feature, the types and the first
  // migration, then the first commit.
  if (isFreshProject && !installed) {
    lines.push(
      skipInstall
        ? "  Install the dependencies, then finish the project, in order:"
        : "  Install from the workspace root, as above, then finish the project here, in order:"
    );
    const finish = [
      ...(skipInstall ? [`${pm} install`] : []),
      ...featuresLeft,
      ...stepsAfterFeatures(),
    ];
    for (const command of finish) lines.push(`  ${pc.bold(command)}`);
    lines.push("");
  }
  if (projectType === "plugin") {
    // Plugin scaffold: a publishable library with an embedded /dev playground.
    // No app DB / /admin/setup / storage notes — those don't apply.
    lines.push(`  ${pc.bold(devCommand)}`);
    lines.push(
      `  ${pc.dim("→ runs the embedded /dev playground (SQLite, hot-reload)")}`
    );
    lines.push("");
    lines.push(
      `  Open ${pc.cyan("http://localhost:3000/admin")} — signed in as the dev user, your plugin registered.`
    );
    lines.push(
      `  Edit your plugin in ${pc.dim("src/")}; the ${pc.dim("dev/")} app is never published.`
    );
    lines.push("");
    lines.push(
      `  ${pc.bold(`${pm} test`)} runs the in-memory integration harness.`
    );
    lines.push(
      `  ${pc.bold(`${pm} run build`)}, then ${pc.bold("npm publish")} to ship.`
    );
    lines.push("");
    lines.push(
      `  Use it in an app: add ${pc.dim("myPlugin()")} to ${pc.dim("plugins")} in nextly.config.ts.`
    );
  } else {
    lines.push(`  ${pc.bold(devCommand)}`);
    lines.push("");

    // Database-specific note
    if (databaseType === "sqlite") {
      lines.push(
        `  Your database (SQLite) is stored at ${pc.dim("./data/nextly.db")}`
      );
    } else {
      lines.push(
        `  Make sure your ${DATABASE_LABELS[databaseType].label} server is running before starting.`
      );
      if (databaseUrl === database.connectionUrl) {
        // --yes, or an empty answer at the prompt: .env holds the example URL.
        lines.push(
          `  Set ${pc.bold("DATABASE_URL")} in ${pc.dim(".env")} to your ${DATABASE_LABELS[databaseType].label} connection string first.`
        );
      }
    }
    lines.push(
      `  ${pc.bold(devCommand)} will create system tables on first run.`
    );

    lines.push(
      `  Visit ${pc.cyan("http://localhost:3000/admin/setup")} to create your admin account.`
    );
    lines.push("");

    // Types generated from a schema with nothing in it yet hold only
    // Nextly's own: said here, with how they fill in, so a near-empty file
    // reads as expected rather than as a failed step.
    const typesFile = typesGenerated
      ? await configuredTypesFile(cwd)
      : undefined;
    if (
      typesFile !== undefined &&
      (await generatedTypesAreEmpty(cwd, typesFile))
    ) {
      lines.push(
        "  Your generated types are minimal for now: the schema has no collections or Singles yet."
      );
      lines.push(
        `  Add some, in the Schema Builder or in code, then run ${pc.bold(nextlyCommand(pm, ["generate:types"]).shown)} to give them their types.`
      );
      lines.push("");
    }

    // The features chosen but not added above, with the command for each. A
    // new project that installed nothing has them in its list above.
    if (featuresLeft.length > 0 && (installed || !isFreshProject)) {
      lines.push(
        !installed
          ? "  Add the features you chose once the dependencies are installed:"
          : plugAndPlay
            ? `  Add the features you chose once Yarn installs into node_modules (${pc.bold("nodeLinker: node-modules")} in .yarnrc.yml, then ${pc.bold("yarn install")}); nextly plugins add can't read Plug'n'Play installs yet:`
            : `  Add the features you chose once ${pc.bold("DATABASE_URL")} is set:`
      );
      for (const command of featuresLeft) lines.push(`  ${pc.bold(command)}`);
      lines.push("");
    }
    const languages = languagesLine(options.languages);
    if (languages) {
      lines.push(`  ${languages}`);
      lines.push("");
    }

    // The loop from a change in the schema to the deploy that applies it.
    lines.push(
      `  While you develop, ${pc.bold(devCommand)} applies schema changes to your database at once; ${pc.bold(`${binaryRunner(pm)} nextly migrate:check`)} lists the changes not yet in a migration.`
    );
    lines.push(
      `  Before you deploy, capture them with ${pc.bold(`${binaryRunner(pm)} nextly migrate:create <name>`)}, and commit the ${pc.dim(MIGRATIONS_DIR)} folder with your config.`
    );
    // A new project's build script runs the migrations; an existing app keeps
    // its own build script, which this run does not change.
    lines.push(
      isFreshProject
        ? `  To deploy, ${pc.bold(`${scriptRunner(pm)} build`)} runs nextly migrate against the production database first, then next build.`
        : `  To deploy, run ${pc.bold(`${binaryRunner(pm)} nextly migrate`)} against the production database before next build, in your build script or deploy step.`
    );
    lines.push("");

    // Storage note
    lines.push(
      `  Storage: Using local disk ${pc.dim("(./.nextly/uploads)")} by default.`
    );
    lines.push("  See docs to configure S3, Vercel Blob, or other providers.");
  }

  // Once the project exists, its own command turns usage data off.
  const usageLine = usageDoneLine();
  if (usageLine) {
    lines.push("");
    lines.push(`  ${pc.dim(usageLine)}`);
  }

  p.note(lines.join("\n"), "Next steps");
  options.onFinished?.({
    path: cwd,
    next: lines.map(line => line.trim()).filter(line => line.length > 0),
  });

  // A password given in the arguments is already in shell history and was
  // visible in the process list; the scaffold cannot undo that, but it can
  // say how to keep it out next time.
  if (
    options.databaseUrlInArguments &&
    options.databaseUrl &&
    holdsCredentials(options.databaseUrl)
  ) {
    p.log.warn(
      "The database credentials went through the command line, where shell history and the process list keep them. " +
        "Next time, pass the URL on standard input: printf '%s' \"$DATABASE_URL\" | create-nextly-app ... --database-url -"
    );
  }

  p.outro(`Docs: ${pc.cyan("https://nextlyhq.com/docs")}`);
}
