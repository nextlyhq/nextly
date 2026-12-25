import path from "node:path";
import { inspect } from "node:util";

import { Command } from "commander";

import { resolveProjectArg, validateProjectName } from "./cli-args";
import { createNextly as runCreateNextly } from "./create-nextly";
import { connectionMismatch } from "./lib/choices";
import { scrubbed } from "./lib/connection-string";
import { packageVersion } from "./lib/package-version";
import { notYetCreated, planLines } from "./output/plan-text";
import {
  asksForJson,
  installerDocument,
  outputModeOf,
  problem,
  startRun,
  writeStdoutNow,
  type OutputMode,
  type RunOutput,
} from "./output/run";
import { ui } from "./output/ui";
import { withoutPageLabel } from "./page-labels";
import {
  AGENT_RULES,
  CODING_TOOLS,
  FEATURES,
  HOSTS,
  IMAGE_STORAGES,
  PLAN_DATABASES,
  PLAN_PACKAGE_MANAGERS,
  STARTS,
  formatPlanWarning,
  planWarnings,
  resolvePlan,
  type PlanAnswers,
  type PlanEnvironment,
  type SetupPlan,
} from "./plan";
import {
  FlagRefusal,
  RemovedChoice,
  answersFromFlags,
  combineAnswers,
  databaseTypeFor,
  planEnvironment,
  projectTypeFor,
  removedChoiceOf,
  type FlagAnswers,
  type FlagValues,
} from "./plan/from-flags";
import { PresetRefusal, readPreset } from "./plan/preset";
import type { PlanFindings } from "./plan/warnings";
import {
  DEFAULT_PROJECT_NAME,
  isExistingNextProject,
} from "./prompts/project-name";
import type { CreateNextlyOptions, DatabaseType } from "./types";
import { InstallStop, exitOnInterrupt, stopInstall } from "./usage-data/exit";
import {
  startInstall,
  type InstallUsage,
  type UsageDeps,
} from "./usage-data/run";

/** What the program runs against; tests replace the standard input. */
export interface ProgramDeps {
  createNextly?: (options: CreateNextlyOptions) => Promise<void>;
  /** Where `--database-url -` reads from, and whether a terminal is there. */
  stdin?: NodeJS.ReadableStream & { isTTY?: boolean };
  /** What the run's usage data is opened with; tests keep it on the machine. */
  usage?: UsageDeps;
}

interface CliOptions {
  yes?: boolean;
  json?: boolean;
  dryRun?: boolean;
  preset?: string;
  start?: string;
  host?: string;
  db?: string;
  features?: string;
  languages?: string;
  images?: string;
  agents?: string;
  agentRules?: string;
  packageManager?: string;
  joinWorkspace?: boolean;
  // Set only when --git or --no-git is typed, as both are defined.
  git?: boolean;
  template?: string;
  approach?: string;
  database?: string;
  databaseUrl?: string;
  branch?: string;
  localTemplate?: string;
  skipInstall?: boolean;
  useYalc?: boolean;
  // Commander sets it from --no-skills: true unless that is passed.
  skills?: boolean;
  // Commander sets it from --no-telemetry: false only when that is passed.
  telemetry?: boolean;
  // The page label a copied install command carries, as typed; read only
  // into install_started, through the fixed list.
  from?: string;
}

/**
 * The command as typed, every connection string in it masked and `--from`
 * left out: the page label is never shown, whatever was typed for it.
 */
function commandLine(args: readonly string[]): string {
  return scrubbed(
    ["create-nextly-app", ...withoutPageLabel(args)].join(" "),
    args
  );
}

/**
 * Stop with a one-line refusal, before anything is written: on standard
 * error, and in the JSON document under `code`. Exit 1 for a run that could
 * not be made as given; 2 for one refused until it asks for something else,
 * such as a removed choice. Thrown, so the run ends through its one exit.
 */
function refuse(
  output: RunOutput,
  code: string,
  message: string,
  args: readonly string[],
  exitCode: 1 | 2 = 1
): never {
  // A value echoed back may be a connection string given to the wrong flag.
  const text = scrubbed(message, args);
  output.stop(code, text);
  console.error(`Error: ${text}`);
  throw new InstallStop(exitCode);
}

/** Stops a run that asks for a removed choice, such as `-t blog`, with exit 2. */
function refuseRemovedChoice(
  output: RunOutput,
  options: CliOptions,
  args: readonly string[]
): void {
  const removed = removedChoiceOf(options);
  if (removed !== undefined) refuse(output, "removed-choice", removed, args, 2);
}

/** An error's message, or what was thrown when it is no `Error`. */
function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `error` as it may be rethrown. Node prints an uncaught error whole: its
 * message, its stack and its own properties, such as the `input` a URL error
 * keeps. One whose printed form holds a connection string is replaced by a
 * plain error whose message and stack are masked as every printed line is.
 */
function maskedError(
  error: unknown,
  args: readonly string[],
  known: readonly (string | undefined)[]
): unknown {
  const printed = inspect(error);
  if (scrubbed(printed, args, ...known) === printed) return error;
  const masked = new Error(scrubbed(errorText(error), args, ...known));
  const stack = error instanceof Error ? error.stack : undefined;
  if (stack !== undefined) masked.stack = scrubbed(stack, args, ...known);
  return masked;
}

/** A line said beside the run, never on the JSON document's stream. */
function say(line: string): void {
  process.stderr.write(`${line}\n`);
}

/**
 * The connection string from `--database-url`, read from standard input for
 * `-`, and checked against the database it is for.
 */
async function databaseUrlFrom(
  output: RunOutput,
  options: CliOptions,
  database: DatabaseType | undefined,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean },
  args: readonly string[]
): Promise<{ url: string | undefined; fromStdin: boolean }> {
  const fromStdin = options.databaseUrl === "-";
  let url: string | undefined;
  if (fromStdin) {
    if (stdin.isTTY) {
      refuse(
        output,
        "invalid-flag",
        "--database-url - reads the connection string from standard input, " +
          `which is a terminal here. Pipe it in: printf '%s' "$DATABASE_URL" | create-nextly-app ... --database-url -`,
        args
      );
    }
    url = await readAll(stdin);
    if (!url) {
      refuse(
        output,
        "invalid-flag",
        "--database-url - read nothing from standard input. Pipe the connection string in.",
        args
      );
    }
  } else if (options.databaseUrl !== undefined) {
    url = options.databaseUrl.trim();
    if (!url) {
      refuse(
        output,
        "invalid-flag",
        "--database-url was given an empty value.",
        args
      );
    }
  }
  const mismatch =
    url === undefined ? undefined : connectionMismatch(database, url);
  if (mismatch)
    refuse(output, "invalid-flag", mismatch, [...args, url as string]);
  return { url, fromStdin };
}

/** Everything on standard input, trimmed: where `--database-url -` reads. */
async function readAll(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf-8").trim();
}

/** The plan's flags as typed, for `answersFromFlags`. */
function flagValues(options: CliOptions, program: Command): FlagValues {
  return {
    start: options.start,
    host: options.host,
    db: options.db,
    features: options.features,
    languages: options.languages,
    images: options.images,
    agents: options.agents,
    agentRules: options.agentRules,
    packageManager: options.packageManager,
    git: options.git,
    template: options.template,
    database: options.database,
    // Only --no-skills is an answer; commander's default true is none.
    skills:
      program.getOptionValueSource("skills") === "cli"
        ? options.skills
        : undefined,
    approach: options.approach,
    branch: options.branch,
  };
}

/** Everything a run is checked and planned from, before it starts. */
interface PreparedRun {
  projectName: string | undefined;
  installInCwd: boolean;
  /** The answers given, by flags over a preset. */
  answers: PlanAnswers;
  env: PlanEnvironment;
  plan: SetupPlan;
  notices: string[];
  databaseUrl: string | undefined;
  databaseUrlFromStdin: boolean;
  interactive: boolean;
}

/**
 * The command line read into a plan: the folder, the flags (old spellings
 * included), the preset under them, and what this machine says. Refused
 * here, before anything is written, for anything that can't make one.
 */
async function prepare(
  output: RunOutput,
  directory: string | undefined,
  options: CliOptions,
  program: Command,
  stdin: NodeJS.ReadableStream & { isTTY?: boolean },
  args: readonly string[]
): Promise<PreparedRun> {
  const { projectName, installInCwd } = resolveProjectArg(directory);
  // Reject malformed positional arguments up-front so the user sees the
  // error before the interactive flow starts. The interactive prompt
  // applies the same validator, so the two entry points stay in sync.
  const nameError = projectName ? validateProjectName(projectName) : undefined;
  if (nameError) {
    refuse(
      output,
      "invalid-input",
      `Invalid project name '${projectName}'. ${nameError}.`,
      args
    );
  }

  const cwd = process.cwd();
  const { flagged, preset } = await readAnswers(
    output,
    options,
    program,
    cwd,
    args
  );

  const { answers, notices, env, plan } = await planFrom(
    cwd,
    installInCwd ? undefined : (projectName ?? DEFAULT_PROJECT_NAME),
    flagged.answers,
    preset
  );
  const given = await databaseUrlFrom(
    output,
    options,
    connectionDatabase(options, answers, plan, output.mode, stdin),
    stdin,
    args
  );
  return {
    projectName,
    installInCwd,
    answers,
    env,
    plan,
    notices: [...flagged.notices, ...notices],
    databaseUrl: given.url,
    databaseUrlFromStdin: given.fromStdin,
    // Standard input read for the URL is no terminal either, and --json
    // never asks: its caller reads a document, not a question.
    interactive:
      output.mode === "text" && Boolean(stdin.isTTY) && !given.fromStdin,
  };
}

/**
 * The run's answers and plan: the flags' over the preset's, on this
 * machine, for the project in `cwd`'s `projectName` folder (or `cwd` itself
 * when none is named).
 */
async function planFrom(
  cwd: string,
  projectName: string | undefined,
  flags: PlanAnswers,
  preset: PlanAnswers
): Promise<{
  answers: PlanAnswers;
  notices: string[];
  env: PlanEnvironment;
  plan: SetupPlan;
}> {
  // Nextly added to an existing Next.js app keeps the app's own front end:
  // it starts Blank, as such a run always has. A Plugin is always new.
  const startGiven = flags.start ?? preset.start;
  const existingApp =
    startGiven !== "plugin" && (await isExistingNextProject(cwd));
  const existingAppStart: PlanAnswers =
    existingApp && startGiven === undefined ? { start: "blank" } : {};
  const folder =
    existingApp || projectName === undefined
      ? cwd
      : path.join(cwd, projectName);
  const env = await planEnvironment(folder, { existingApp });
  const { answers, notices } = combineAnswers(
    { ...existingAppStart, ...preset },
    flags,
    env
  );
  return { answers, notices, env, plan: resolvePlan(answers, env) };
}

/**
 * The database a connection string is checked against: the one given, or,
 * for a run that takes the defaults (--yes, or a preset with nothing to ask
 * on), the server database the plan defaults to (PostgreSQL for Vercel). A
 * SQLite default takes no connection string, so a string there needs --db.
 */
function connectionDatabase(
  options: CliOptions,
  answers: PlanAnswers,
  plan: SetupPlan,
  mode: OutputMode,
  stdin: { isTTY?: boolean }
): DatabaseType | undefined {
  const asksNothing =
    mode === "json" || !stdin.isTTY || options.databaseUrl === "-";
  const takesDefaults =
    Boolean(options.yes) || (options.preset !== undefined && asksNothing);
  const database =
    answers.db ?? (takesDefaults && plan.db !== "sqlite" ? plan.db : undefined);
  return database && databaseTypeFor(database);
}

/** The flags' answers and the preset's, each refused if it can't be read. */
async function readAnswers(
  output: RunOutput,
  options: CliOptions,
  program: Command,
  cwd: string,
  args: readonly string[]
): Promise<{ flagged: FlagAnswers; preset: PlanAnswers }> {
  try {
    return {
      flagged: answersFromFlags(flagValues(options, program)),
      preset:
        options.preset === undefined
          ? {}
          : await readPreset(options.preset, { cwd }),
    };
  } catch (error) {
    if (error instanceof RemovedChoice) {
      refuse(output, "removed-choice", error.message, args, 2);
    }
    if (error instanceof FlagRefusal) {
      refuse(output, "invalid-flag", error.message, args);
    }
    if (error instanceof PresetRefusal) {
      refuse(output, "invalid-preset", error.message, args);
    }
    throw error;
  }
}

/** The plan's answers, every one filled: what a run that asks nothing uses. */
function filledAnswers(plan: SetupPlan): PlanAnswers {
  const { version: _version, ...answers } = plan;
  return answers;
}

/**
 * The options today's creation code takes for a prepared run. A run that
 * asks nothing (`--yes`, or no terminal) is handed every answer from the
 * plan, so it makes what the plan says; a run that asks is handed only the
 * answers given, and its questions ask the rest. A preset without a
 * terminal consents to the defaults for what it leaves out, so the run is
 * told those answers were given; the folder and the connection string are
 * still asked for by name.
 */
function creationOptions(
  run: PreparedRun,
  options: CliOptions
): Pick<
  CreateNextlyOptions,
  | "planAnswers"
  | "projectType"
  | "database"
  | "skills"
  | "features"
  | "languages"
> {
  const asksNothing = Boolean(options.yes) || !run.interactive;
  const source = asksNothing ? filledAnswers(run.plan) : run.answers;
  const presetTakesDefaults =
    options.preset !== undefined && !options.yes && !run.interactive;
  return {
    planAnswers: presetTakesDefaults ? source : run.answers,
    projectType:
      source.start === undefined ? undefined : projectTypeFor(source.start),
    database: source.db && databaseTypeFor(source.db),
    skills: source.agents === undefined ? undefined : source.agents.length > 0,
    // Added as the project is created; a guided run sets them from its plan.
    features: source.features,
    languages: source.languages,
  };
}

/** The flags and what each takes, for --help. */
const list = (values: readonly string[]) => values.join(", ");

/** The `create-nextly-app` command, ready to parse. */
export function buildProgram(deps: ProgramDeps = {}): Command {
  const createNextly = deps.createNextly ?? runCreateNextly;
  const stdin = deps.stdin ?? process.stdin;
  const program = new Command();

  program
    .name("create-nextly-app")
    .description(
      "Scaffold a new Nextly CMS project or add Nextly to an existing Next.js app"
    )
    .version(packageVersion())
    // A misspelt flag is refused, with the nearest one named. Commander
    // quotes the whole argument, so `--database-urll=postgresql://user:pw@…`
    // would print the password: every error it writes is scrubbed of URLs.
    // Under --json the refusal is the run's JSON document too.
    .showSuggestionAfterError(true)
    .configureOutput({
      outputError: (text, write) => {
        const args = rawArgs(program);
        const clean = scrubbed(text, args);
        write(clean);
        if (!asksForJson(args, process.env)) return;
        const document = installerDocument({
          command: commandLine(args),
          version: packageVersion(),
          exitCode: 1,
          result: undefined,
          errors: [
            problem("invalid-flag", clean.replace(/^error: /, "").trim()),
          ],
          warnings: [],
        });
        writeStdoutNow(`${JSON.stringify(document, null, 2)}\n`);
      },
    })
    // No default value here on purpose: when the user omits the argument we
    // want `directory` to arrive as `undefined` so the interactive prompt
    // can ask for a folder name. The earlier default of "." caused no-arg
    // invocations to be silently treated as "install in cwd" and then abort
    // when the cwd was non-empty.
    .argument(
      "[directory]",
      "Project name or '.' to install in the current directory (omit to be prompted)"
    )
    .option(
      "-y, --yes",
      "Take the default for every answer not given: a Website project on SQLite"
    )
    .option("--start <start>", `How the project starts (${list(STARTS)})`)
    .option("--host <host>", `Where the site will run (${list(HOSTS)})`)
    .option("--db <db>", `Database (${list(PLAN_DATABASES)})`)
    .option(
      "--database-url <url>",
      "Connection string for PostgreSQL or MySQL, written only to the ignored .env. " +
        "Pass - to read it from standard input; use that for a URL with a password, " +
        "since shell history and the process list keep the command line"
    )
    .option(
      "--features <list>",
      `Features to add, comma-separated (${list(FEATURES)}), or none`
    )
    .option(
      "--languages <list>",
      "Language codes, comma-separated, such as fr,pt-BR; English is always first"
    )
    .option(
      "--images <storage>",
      `Where uploaded images are kept (${list(IMAGE_STORAGES)})`
    )
    .option(
      "--agents <list>",
      `Coding tools to set up, comma-separated (${list(CODING_TOOLS)}), or none`
    )
    .option(
      "--agent-rules <answer>",
      `Whether the coding tools get their permission rules (${list(AGENT_RULES)})`
    )
    .option(
      "--package-manager <pm>",
      `Package manager to install and run the project with (${list(PLAN_PACKAGE_MANAGERS)})`
    )
    .option(
      "--join-workspace",
      "Inside a workspace, add the new project to its list and install from its root, without asking"
    )
    .option(
      "--git",
      "Make a git repository with a first commit (the default outside one)"
    )
    .option("--no-git", "Do not make a git repository or a first commit")
    .option(
      "--preset <name|file>",
      "Start from a saved preset, or a preset file such as ./team.json; any other flag wins"
    )
    .option(
      "--json",
      "Write one JSON document to standard output, everything else to standard error; asks nothing"
    )
    .option(
      "--dry-run",
      "Check everything, the database connection included, and show the plan; write, install and send nothing"
    )
    // @experimental: the flag, and the "off" it saves on this machine.
    .option(
      "--no-telemetry",
      "Send no anonymous usage data, and save that answer on this machine"
    )
    // @experimental: set by the copy buttons on nextlyhq.com. Only a label
    // on the fixed list is kept, anything else is "other", and it goes
    // nowhere but install_started: never printed, written or saved.
    .option(
      "--from <label>",
      "The nextlyhq.com page this command was copied from; sent only with anonymous usage data"
    )
    .option(
      "-t, --template <template>",
      "Old name for --start (blank, plugin); the blog template was removed"
    )
    .option(
      "-a, --approach <approach>",
      "Retired: changes nothing (the schema approach question was retired)"
    )
    .option("-d, --database <db>", "Old name for --db")
    .option(
      "-b, --branch <branch>",
      "Retired: changes nothing (no start is downloaded any more)"
    )
    .option(
      "--local-template <path>",
      "Path to local templates directory (development only)"
    )
    .option(
      "--skip-install",
      "Skip dependency installation (for local testing)"
    )
    .option("--no-skills", "Old name for --agents none")
    .option(
      "--use-yalc",
      "Use yalc for local package installation (development only)"
    )
    .addHelpText(
      "after",
      `
Examples:
  $ npx create-nextly-app@alpha             (asks for everything)
  $ npx create-nextly-app@alpha my-site -y
  $ npx create-nextly-app@alpha my-site --start blank --db postgres
  $ npx create-nextly-app@alpha my-site --host vercel --features page-builder,seo
  $ npx create-nextly-app@alpha my-site --preset ./team.json
  $ npx create-nextly-app@alpha my-site -y --dry-run --json
  $ npx create-nextly-app@alpha .           (install in the current directory)

Without a terminal (CI, an agent), pass every answer, a preset, or --yes for
the defaults. --json writes one JSON document and never asks.
A connection string with a password, kept out of the command line:
  $ printf '%s' "$DATABASE_URL" | npx create-nextly-app@alpha my-site \\
      --db postgres --database-url - --package-manager pnpm --yes

Exit codes: 0 made (or a dry run found nothing wrong) · 1 could not run
· 2 refused, such as the removed blog template
`
    )
    .action(async (directory: string | undefined, options: CliOptions) => {
      const args = rawArgs(program);
      const output = startRun({
        mode: outputModeOf(options, process.env),
        command: commandLine(args),
        version: packageVersion(),
      });
      let databaseUrl: string | undefined;
      // The run's usage data, opened once the flags are read and checked.
      let usage: InstallUsage | undefined;
      let stopListening = () => {};
      try {
        // First: before usage data starts, the folder is read or anything is
        // asked, so a removed choice writes and sends nothing.
        refuseRemovedChoice(output, options, args);

        const run = await prepare(
          output,
          directory,
          options,
          program,
          stdin,
          args
        );
        databaseUrl = run.databaseUrl;
        for (const notice of run.notices) {
          say(scrubbed(`Note: ${notice}`, args, databaseUrl));
        }

        // A dry run sends nothing, so usage data is not started for it. A
        // refusal above sends nothing either: nothing was said about usage
        // data yet. From here, the line about it comes first, then the
        // events; whatever ends the run sends its closing event.
        if (!options.dryRun) {
          usage = openUsage(options, run, stdin, deps.usage);
          if (usage.state.on) stopListening = exitOnInterrupt();
        }

        let plan = run.plan;
        let finished = false;
        await createNextly({
          cwd: process.cwd(),
          defaults: options.yes,
          ...creationOptions(run, options),
          databaseUrl,
          databaseUrlInArguments:
            databaseUrl !== undefined && !run.databaseUrlFromStdin,
          commandArguments: args,
          packageManager: run.answers.packageManager,
          joinWorkspace: options.joinWorkspace,
          // The answer given, if any: left out, a new project outside a
          // repository gets one, and a run where git is missing says so.
          git: run.answers.git,
          localTemplatePath: options.localTemplate,
          skipInstall: options.skipInstall,
          useYalc: options.useYalc,
          projectNameFromArg: run.projectName,
          installInCwd: run.installInCwd,
          interactive: run.interactive,
          dryRun: options.dryRun,
          // The questions' answers complete the plan; its warnings, and what
          // this release won't make of it, are said before anything is made.
          onAnswered: (asked, findings, folder) => {
            // A new project's manager as the folder chosen gives it, which
            // a directory-conflict answer can change from what was read.
            const env =
              folder.packageManager === undefined
                ? run.env
                : { ...run.env, detectedPackageManager: folder.packageManager };
            plan = resolvePlan({ ...run.answers, ...asked }, env);
            // Every section is answered once the questions are: those not
            // sent as they were answered are sent now.
            usage?.sections(plan);
            usage?.reach("review");
            sayWarnings(output, plan, {
              findings,
              given: run.answers,
              dryRun: Boolean(options.dryRun),
            });
          },
          onFinished: ({ path: projectPath, next }) => {
            finished = true;
            output.succeed({
              path: projectPath,
              plan,
              recreate: null,
              created: null,
              next,
              // A dry run sends nothing.
              usageData: usage?.field ?? "off",
            });
          },
        });

        if (usage) closeUsage(usage, finished, plan);

        if (options.dryRun && finished && output.mode === "text") {
          ui.note(planLines(plan).join("\n"), "Plan");
          ui.outro(
            "Nothing was written, installed or sent: this was a dry run. Run the same command without --dry-run to create it."
          );
        }
      } catch (error) {
        // A stop already said and recorded: the run ends through its exit.
        if (error instanceof InstallStop) {
          stopListening();
          await stopInstall(error.exitCode, error.failure);
        }
        usage?.failed({ error_code: "unknown" });
        // An error nothing above caught still never prints the connection
        // string (a driver's message can quote it): the one given here, or
        // the DATABASE_URL a run given none takes. Nor a connection string
        // given to another flag, which a runtime error can echo back.
        const known = [databaseUrl, process.env.DATABASE_URL?.trim()];
        const message = scrubbed(errorText(error), args, ...known);
        output.stop("failed", message);
        output.finish(1);
        if (databaseUrl === undefined) throw maskedError(error, args, known);
        // Not an exit: the usage data below still waits to be sent.
        console.error(`Error: ${message}`);
        process.exitCode = 1;
      } finally {
        stopListening();
        output.finish(Number(process.exitCode ?? 0));
        output.end();
        // The closing event, waited for at most 2 seconds; never an error.
        await usage?.end();
      }
    });

  return program;
}

/**
 * Opens a real run's usage data once its flags are read and checked: the
 * line about it first, then `install_started`. `--yes` answers every section
 * now; the others are sent as they are answered, or once the run has checked
 * it has every answer.
 */
function openUsage(
  options: CliOptions,
  run: PreparedRun,
  stdin: { isTTY?: boolean },
  deps: UsageDeps | undefined
): InstallUsage {
  const usage = startInstall(
    {
      version: packageVersion(),
      noTelemetry: options.telemetry === false,
      terminal: Boolean(stdin.isTTY),
      asks: run.interactive,
      from: options.from,
    },
    deps
  );
  if (options.yes) usage.sections(run.plan);
  return usage;
}

/**
 * The closing event of a run that returned: made, or, returned without
 * finishing, cancelled at a question.
 */
function closeUsage(
  usage: InstallUsage,
  finished: boolean,
  plan: SetupPlan
): void {
  if (finished) usage.completed(plan);
  else usage.failed({ error_code: "cancelled" });
}

/**
 * The plan's warnings, and what this release won't make of it on a real
 * run, said before anything is made and kept for the JSON document.
 */
function sayWarnings(
  output: RunOutput,
  plan: SetupPlan,
  run: { findings: PlanFindings; given: PlanAnswers; dryRun: boolean }
): void {
  for (const warning of planWarnings(plan, run.findings)) {
    output.warn(problem(warning.code, warning.message));
    // The connection test said what it found in the database when it found
    // it; the rest are said here.
    if (warning.code === "database-has-tables") continue;
    say(formatPlanWarning(warning, { terminal: textOnTerminal(output.mode) }));
  }
  for (const gap of run.dryRun ? [] : notYetCreated(plan, run.given)) {
    output.warn(gap);
    say(`Note: ${gap.message}`);
  }
}

/** Whether a line said on standard error lands on a terminal as text. */
function textOnTerminal(mode: OutputMode): boolean {
  return mode === "text" && Boolean(process.stderr.isTTY);
}

/**
 * The arguments being parsed. Commander keeps them as `rawArgs` from the
 * start of a parse, before any error is written, but leaves it out of its
 * types.
 */
function rawArgs(program: Command): readonly string[] {
  return (program as unknown as { rawArgs?: string[] }).rawArgs ?? [];
}
