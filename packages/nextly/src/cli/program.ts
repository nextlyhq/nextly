/**
 * Nextly CLI Program
 *
 * Main CLI program setup using Commander.js.
 * This file defines the program structure, global options,
 * and command registration.
 *
 * @module cli/program
 * @since 1.0.0
 */

import { EventEmitter } from "node:events";

import { Command, Option } from "commander";
import pc from "picocolors";

import {
  setCancelEndsRun,
  setNonInteractive,
} from "../domains/schema/migrate/can-prompt";
import { CORE_OPERATIONS } from "../operations/core";
import type { ContentView } from "../operations/core/content/views";
import { provideUpgradeCommandLine } from "../operations/core/upgrade";
import type { OperationDefinition } from "../operations/definition";
import { getCoreVersion } from "../plugins/core-version";

import { registerAddCommand } from "./commands/add.command";
import { registerAgentsSetupCommand } from "./commands/agents-setup.command";
import { registerAISetupCommand } from "./commands/ai-setup.command";
import { registerAIStatusCommand } from "./commands/ai-status.command";
import { registerAICommand } from "./commands/ai-test.command";
import { registerBuildCommand } from "./commands/build.command";
import { registerClearPlaintextPasswordsCommand } from "./commands/clear-plaintext-passwords.command";
import { registerCodemodsCommand } from "./commands/codemods.command";
import { registerCreateAdminCommand } from "./commands/create-admin.command";
// What: import the renamed one-shot sync command.
import { registerDbSyncCommand } from "./commands/db-sync.command";
import { registerEventsCommand } from "./commands/events.command";
import { registerGenerateManifestCommand } from "./commands/generate-manifest.command";
import { registerGenerateTypesCommand } from "./commands/generate-types.command";
import { registerGenerateWidgetCommand } from "./commands/generate-widget.command";
import { registerI18nConvertZonedDatesCommand } from "./commands/i18n-convert-zoned-dates.command";
import { registerI18nRestoreCommand } from "./commands/i18n-restore.command";
import { registerInitCommand } from "./commands/init.command";
import { registerLoginCommands } from "./commands/login.command";
import { registerMcpCommand } from "./commands/mcp.command";
import { createMediaCommand } from "./commands/media.command";
import { registerMigrateBaselineCommand } from "./commands/migrate-baseline.command";
import { registerMigrateCheckCommand } from "./commands/migrate-check.command";
import { registerMigrateCreateCommand } from "./commands/migrate-create.command";
import { registerMigrateDownCommand } from "./commands/migrate-down.command";
import { registerMigrateFieldGroupsCommand } from "./commands/migrate-field-groups.command";
import { registerMigrateFreshCommand } from "./commands/migrate-fresh.command";
import { registerMigrateResolveCommand } from "./commands/migrate-resolve.command";
// F11 PR 2 (Q4=A): migrate:reset deleted. SP-2 adds single-step rollback via
// migrate:down (runs the file's -- DOWN section); multi-step recovery still
// prefers a new corrective migration or migrate:fresh.
import { registerMigrateStatusCommand } from "./commands/migrate-status.command";
import { registerMigrateCommand } from "./commands/migrate.command";
import { createPermissionsCleanupCommand } from "./commands/permissions-cleanup.command";
import { registerPlanCommands } from "./commands/plan.command";
import { registerPluginsCommand } from "./commands/plugins.command";
import { registerPruneCommand } from "./commands/prune.command";
import { registerRepairColumnsCommand } from "./commands/repair-columns.command";
import { registerSetupTokenCommand } from "./commands/setup-token.command";
import { registerTrashCommand } from "./commands/trash.command";
import { loadUpgradeCommandLine } from "./commands/upgrade-command-line";
import { createUsersCommand } from "./commands/users-create.command";
import { registerWebhooksPruneCommand } from "./commands/webhooks-prune.command";
import { registerWhoamiCommand } from "./commands/whoami.command";
import { registerWorkflowStrandedCommands } from "./commands/workflow-stranded.command";
import { createContext, type CommandContext } from "./context";
import { CLI_MODES, setModeLineWriter } from "./environment";
import { addExitCodesHelp } from "./exit-codes";
import { declareFirstLine, ownLine } from "./first-line";
import { printFirstLine } from "./first-line-print";
import { beginLocalOwnerRun } from "./local-owner/setup-only";
import { enterSetUpProject } from "./project-entry";
import { addOperationCommands } from "./render/build";
import { outputModeOf } from "./render/output-mode";
import { agentDetectedIn, jsonHintFor, promptsOff } from "./render/terminal";
import { refuseHelpForUnknownCommands } from "./unknown-command-help";

export {
  createContext,
  type CommandContext,
  type GlobalOptions,
} from "./context";

// ============================================================================
// Version
// ============================================================================

/**
 * The running `nextly` version, as `--version` and telemetry report it.
 *
 * Asked of {@link getCoreVersion} rather than typed here. "Should match
 * package.json" was a comment with nothing enforcing it, and it did not: the
 * constant read `0.1.0` while the package shipped `0.0.2-alpha.65`, so
 * `nextly --version` answered confidently and wrongly, and telemetry attributed
 * every CLI event to a version that has never been published.
 *
 * `getCoreVersion` is the same question the plugin resolver asks to validate a
 * plugin's `nextly` range, and it already reads the build-time constant the
 * tsdown and vitest `define` blocks inject from `package.json`, with a runtime
 * read as a fallback.
 */
export const CLI_VERSION = getCoreVersion();

// ============================================================================
// Types
// ============================================================================

// ============================================================================
// Program Creation
// ============================================================================

/** What the entry point adds to the program it runs. */
export interface ProgramOptions {
  /**
   * Runs before any command's action, and only then: the entry point reads the
   * project's environment files here, so an answer-only invocation (`--help`,
   * `--version`, an unknown command) reads none.
   */
  beforeAction?: (program: Command) => void | Promise<void>;
  /**
   * The operations the program builds commands from: core's list unless given. Only a test
   * gives another, to run a listed operation end to end while core's list is empty.
   */
  operations?: readonly OperationDefinition[];
  /**
   * The commands of the project's own collections and Singles (`nextly posts list`), made from
   * its schema. Each runs the content operation it is a view of, from the same list; none without.
   */
  views?: readonly ContentView[];
  /**
   * Runs once a command's action is about to run, after its first line and
   * the run's defaults, with the program and that command: the entry point
   * opens the run's usage data here, so it is decided with the environment
   * files read and before the command's own work is loaded.
   */
  onAction?: (program: Command, actionCommand: Command) => Promise<void>;
}

/**
 * Create the main CLI program with all commands registered. Every command is
 * declared without loading its work, so building the program is cheap.
 *
 * @returns Configured Commander program
 */
export function createProgram(options: ProgramOptions = {}): Command {
  const program = new Command()
    .name("nextly")
    .description(
      "Nextly CLI - Manage collections, migrations, and generate types"
    )
    .version(CLI_VERSION, "-V, --version", "Show version number")
    .addOption(new Option("-c, --config <path>", "Path to nextly.config.ts"))
    .addOption(new Option("--verbose", "Enable verbose output").default(false))
    .addOption(new Option("-q, --quiet", "Show errors only").default(false))
    .addOption(
      new Option("--cwd <path>", "Working directory").default(process.cwd())
    )
    // Read before Commander runs, by the entry point's environment step; declared
    // here so every command accepts it and a value outside the three is refused.
    .addOption(
      new Option(
        "--mode <mode>",
        "Mode to run in, which picks the environment files (default: from NODE_ENV)"
      ).choices(CLI_MODES)
    )
    // Every prompt asks `canPrompt`, which this turns off: a command that
    // needs an answer then stops and names the flag that gives it.
    .addOption(
      new Option(
        "--non-interactive",
        "Never prompt; a command that needs an answer stops and names the flag"
      ).default(false)
    )
    .addOption(new Option("--no-color", "Disable colored output"))
    .configureHelp({
      sortSubcommands: true,
      sortOptions: true,
    })
    .showHelpAfterError("(use --help for available options)")
    .addHelpText(
      "after",
      `
${pc.bold("Examples:")}
  ${pc.gray("$")} next dev                      ${pc.gray("# Start the dev server (Nextly boots in-process)")}
  ${pc.gray("$")} nextly generate:types         ${pc.gray("# Generate TypeScript types")}
  ${pc.gray("$")} nextly generate:manifest --check ${pc.gray("# Fail if the committed block manifest is stale")}
  ${pc.gray("$")} nextly generate:widget open-orders ${pc.gray("# Scaffold a dashboard widget and its test")}
  ${pc.gray("$")} nextly migrate                ${pc.gray("# Run pending migrations")}
  ${pc.gray("$")} nextly migrate:status         ${pc.gray("# Show migration status")}

${pc.bold("Documentation:")}
  ${pc.cyan("https://nextlyhq.com/docs")}
`
    );

  // Register all commands
  registerVersionCommand(program);
  registerCommands(program);
  // Then a command for each operation on the list, run through the one run path as the person
  // the command line acts as. The runner loads only when a built command runs.
  const operations = options.operations ?? CORE_OPERATIONS;
  // `nextly upgrade` is handed its package work here, which a running site's build, reading core's
  // list too, must never reach.
  provideUpgradeCommandLine(loadUpgradeCommandLine);
  const views = options.views ?? [];
  addOperationCommands(program, [...operations, ...views], () =>
    import("../operations/run/cli").then(runner =>
      runner.operationCommandRunner(operations)
    )
  );
  // Then end the program's help and every command's with what its exit
  // status means: last, so the block follows any help text added before it.
  addExitCodesHelp(program);
  // `--help` after a name no command has is refused as unknown, not answered
  // with the parent's help: once every command is attached, so all are.
  refuseHelpForUnknownCommands(program);

  program.hook("preAction", async (thisCommand, actionCommand) => {
    // A command that works from the root of a set-up project enters it first, so the environment
    // files read next are the project's (`project-entry.ts`).
    await enterSetUpProject(thisCommand, actionCommand);
    // First, before anything a command loads: only an action reaches this
    // hook, so `--help`, `--version` and an unknown command never run it.
    await options.beforeAction?.(thisCommand);
    // A cancel at any prompt a command reaches ends the run with exit 130.
    setCancelEndsRun(true);
    // The line naming the database goes to stderr, so a command's `--json` output stays one
    // document, and `--quiet` keeps it to errors only.
    setModeLineWriter(
      thisCommand.opts<{ quiet?: boolean }>().quiet
        ? undefined
        : line => process.stderr.write(`${line}\n`)
    );
    // The command's first line, before any of its code is imported: loading it takes
    // seconds, and the run should say at once what it is doing.
    printFirstLine(actionCommand);
    await applyRunDefaults(thisCommand, actionCommand);
    // Which command runs, so that one needing a person meets the local owner rule at its first
    // connection to a database on this machine, and setup work never does.
    beginLocalOwnerRun(
      actionCommand,
      thisCommand.opts<{ verbose?: boolean; color?: boolean }>()
    );
    await options.onAction?.(thisCommand, actionCommand);
  });

  return program;
}

/**
 * The defaults a run's caller decides: no prompt for `--non-interactive` or for a detected coding
 * agent, which has no one at the keyboard even at a terminal; and for an agent running a command
 * that takes `--json` as text, one line on standard error saying so. Detection chooses only these
 * (`render/terminal.ts`): the output stays text until `--json` or `NEXTLY_OUTPUT=json` asks for
 * JSON, and nothing a run may do changes with it.
 */
async function applyRunDefaults(
  program: Command,
  actionCommand: Command
): Promise<void> {
  const globals = program.opts<{ nonInteractive?: boolean; quiet?: boolean }>();
  const agentDetected = await agentDetectedIn(process.env);
  setNonInteractive(
    promptsOff({
      nonInteractive: globals.nonInteractive === true,
      agentDetected,
    })
  );
  const hint = jsonHintFor({
    mode: outputModeOf(actionCommand.opts<{ json?: boolean }>(), process.env),
    conditions: { agentDetected },
    takesJson: actionCommand.options.some(option => option.long === "--json"),
  });
  if (hint !== undefined && globals.quiet !== true) {
    process.stderr.write(`${hint}\n`);
  }
}

// ============================================================================
// Command Registration
// ============================================================================

/**
 * Register all CLI commands
 *
 * @param program - Commander program instance
 */
function registerCommands(program: Command): void {
  // Development commands.
  // F1 PR 4: `nextly dev` removed entirely. The single supported dev
  // command is now `next dev` directly (the schema apply pipeline runs
  // in-process via the HMR listener shipped in F1 PR 2).
  registerDbSyncCommand(program);
  registerBuildCommand(program);
  registerInitCommand(program);
  registerAddCommand(program);

  // Type generation commands
  registerGenerateTypesCommand(program);
  registerGenerateWidgetCommand(program); // scaffold a dashboard widget and its test
  registerGenerateSchemaCommand(program);
  // The manifest is also written by generate:types; this stands alone so CI can
  // check it is current without paying for type and Zod generation.
  registerGenerateManifestCommand(program);

  // Migration commands. F11 was forward-only; SP-2 adds single-step rollback.
  registerMigrateCommand(program); // Imported from ./commands/migrate.js
  registerMigrateCreateCommand(program);
  registerMigrateCheckCommand(program); // F11 PR 4
  registerMigrateStatusCommand(program);
  registerMigrateBaselineCommand(program); // adopt an existing DB into the history
  registerMigrateFieldGroupsCommand(program); // rename field-group storage, previewing by default
  registerClearPlaintextPasswordsCommand(program, createContext); // clear passwords stored as given, previewing by default
  registerCreateAdminCommand(program, createContext); // create the first administrator from the CLI
  registerMigrateResolveCommand(program); // Plan C3 — recovery command
  registerPruneCommand(program); // P2b — drop orphaned plugin/code schema (D14)
  registerRepairColumnsCommand(program, createContext); // report columns whose type or nullability differs from their field
  registerWebhooksPruneCommand(program); // manual webhook-queue retention pass
  registerEventsCommand(program); // report and abandon plugins' durable event deliveries
  registerTrashCommand(program); // list, restore and empty deleted entries (experimental)
  // Tests the site's AI keys as the local owner (experimental).
  registerAICommand(program);
  registerAISetupCommand(program);
  registerAIStatusCommand(program);
  // Lists and moves documents in a workflow stage that no longer exists.
  registerWorkflowStrandedCommands(program);
  registerSetupTokenCommand(program, createContext); // replace or generate the production setup token
  registerMigrateFreshCommand(program);
  registerMigrateDownCommand(program); // SP-2 — rollback

  // i18n recovery — replay translations archived by a localization disable.
  registerI18nRestoreCommand(program);
  registerI18nConvertZonedDatesCommand(program);

  // Reports the code in a project that a change in Nextly affects, changing
  // no file (experimental).
  registerCodemodsCommand(program);

  // Permissions commands
  attachCommand(program, createPermissionsCleanupCommand());
  attachCommand(program, createMediaCommand());
  // `users create --role admin` and its alias `users create-admin`: the first
  // administrator from the terminal, as `users:create-admin` makes it (experimental).
  attachCommand(program, createUsersCommand(createContext));

  // `nextly plugins add`, `update`, `install` and `uninstall`; `list`, `info` and `search` are
  // built from the operation list under the same group.
  registerPluginsCommand(program);

  // Who the command line acts as on this project's database, and choosing them (experimental).
  registerWhoamiCommand(program);

  // Signing this command line in to a live site, and out (experimental).
  registerLoginCommands(program);

  // Several commands sent to a live site as one plan, approved once (experimental).
  registerPlanCommands(program);

  // The local MCP server a coding tool starts: loads `@nextlyhq/plugin-mcp`'s `./stdio` export
  // from the project (experimental).
  registerMcpCommand(program);

  // Sets up the coding tools in use: each one's MCP file and its permission rules (experimental).
  registerAgentsSetupCommand(program);
}

/**
 * `nextly version`: prints exactly what `nextly --version` prints, and as fast.
 *
 * The command has no action of its own. Commander runs the program's hooks
 * only for a command with an action, so this one runs none of them: not the
 * environment step, the first line or the usage data, none of which
 * `--version` runs either. Commander instead tells the program the command was
 * given, and the program answers by firing its own `--version` handler, so the
 * two cannot print different things.
 */
function registerVersionCommand(program: Command): void {
  const version = program
    .command("version")
    .description("Show version number")
    .option(
      "--json",
      "Print the version as the one JSON document every command prints"
    );
  program.on("command:version", () => {
    // Text or JSON by the rule every command follows (`--json`, or `NEXTLY_OUTPUT=json`).
    if (
      outputModeOf(version.opts<{ json?: boolean }>(), process.env) === "json"
    ) {
      void printVersionDocument();
      return;
    }
    // A Command is an EventEmitter, whose `emit` Commander's typings leave out.
    EventEmitter.prototype.emit.call(program, "option:version");
  });
}

/**
 * `nextly version --json`: the document every command's `--json` prints, its result the version
 * `--version` prints. Its writer loads only here, so the plain answer and every other command
 * load nothing more; like the plain answer it reads neither the configuration nor the
 * environment files. The process ends with exit 0 once the document is written.
 */
async function printVersionDocument(): Promise<void> {
  const { documentOf } = await import("./render/json-document");
  const document = documentOf({
    operation: { id: "version", version: 1 },
    command: ["version"],
    outcome: { exitCode: 0, result: { version: CLI_VERSION } },
  });
  process.stdout.write(`${JSON.stringify(document)}\n`);
}

/**
 * Adds `command`, built on its own, as `.command()` would have built it: with
 * the program's settings (the pointer to `--help` after an error, sorted help,
 * the suggestion, the output and exit handling). `addCommand` copies none of
 * them, so a command attached that way, and every subcommand under it, would
 * answer an error or `--help` differently from the rest.
 */
function attachCommand(program: Command, command: Command): void {
  program.addCommand(command);
  inheritSettings(command, program);
}

/** Gives `command` its parent's settings, then each subcommand its own parent's. */
function inheritSettings(command: Command, parent: Command): void {
  command.copyInheritedSettings(parent);
  for (const child of command.commands) inheritSettings(child, command);
}

// ============================================================================
// Context Helper
// ============================================================================

/**
 * Create a command context from global options
 *
 * @param options - Global options from Commander
 * @returns Command context
 */

// ============================================================================
// Placeholder Command Implementations
// ============================================================================
// These will be implemented in subsequent subtasks (5.2.1 - 5.2.10)

function notImplemented(commandName: string, context: CommandContext): void {
  context.logger.warn(`Command '${commandName}' is not yet implemented.`);
  context.logger.info("This command will be available in a future release.");
  process.exit(0);
}

// ============================================================================
// Development Commands
// ============================================================================

// registerDbSyncCommand is imported from ./commands/db-sync.js
// registerBuildCommand is imported from ./commands/build.js
// registerInitCommand is imported from ./commands/init.js

// ============================================================================
// Type Generation Commands
// ============================================================================

// registerGenerateTypesCommand is imported from ./commands/generate-types.js

function registerGenerateSchemaCommand(program: Command): void {
  declareFirstLine(
    program
      .command("generate:schema")
      .description("Generate Drizzle ORM schema files from collections")
      .option("-o, --output <path>", "Output directory path")
      .action((_cmdOptions: Record<string, unknown>, cmd: Command) => {
        const globalOpts = cmd.optsWithGlobals();
        const context = createContext(globalOpts);
        notImplemented("generate:schema", context);
      }),
    ownLine(/^⚠ Command 'generate:schema' is not yet implemented\./)
  );
}

// ============================================================================
// Migration Commands
// ============================================================================

// registerMigrateCommand is imported from ./commands/migrate.js
// registerMigrateCreateCommand is imported from ./commands/migrate-create.js
// registerMigrateStatusCommand is imported from ./commands/migrate-status.js
// registerMigrateFreshCommand is imported from ./commands/migrate-fresh.js
//
// F11 PR 2 (Q4=A): removed `migrate:down` (alias `migrate:rollback`) and
// `migrate:refresh` "not implemented" stubs. They previously printed a
// "not implemented" message; their existence implied a future rollback
// feature that the F11 spec explicitly rejects (§5 non-goals: "Forward-
// only in v1; corrective new migrations are the v1 rollback pattern").
// Operators with a typo / muscle memory now get the standard "unknown
// command" error from commander, which is the correct signal.
