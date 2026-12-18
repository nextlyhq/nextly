/**
 * `nextly ai test`: tests the site's AI keys, each configured provider's key
 * and each role's model, and says in plain words what passed and what to do
 * about what failed.
 *
 * It runs only against a database on this machine, as the person the
 * command line acts as there (the local owner, `nextly whoami`): one that is
 * not on this machine is refused before anything is read, exit 2. It starts
 * the application from its `nextly.config.ts`, in this process, and asks
 * core's `nextly.ai.test()` as that person, so it is held to exactly the
 * check the AI settings' Test my key is: "Manage AI settings". A person
 * without it is refused, naming it, with nothing sent (exit 2).
 *
 * Ends 0 when no check failed (a check not tested fails nothing), 2 when any
 * failed or the run was refused, and 1 when it couldn't run: no config, AI
 * not set up or turned off, an AI package too old to test keys. `--json`
 * writes the same report as one document in the command line's envelope,
 * under the operation ID it will keep on the operation list, `ai.test`.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/ai-test
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import type {
  AIKeyTestCheck,
  AIKeyTestReport,
} from "../../domains/ai/ai-contract";
import type { AIKeyTestArgs } from "../../domains/ai/ai-key-test";
import type { AICallerArgs } from "../../direct-api/namespaces/ai";
import { NextlyError } from "../../errors/nextly-error";
import { createContext, type CommandContext } from "../context";
import { databaseText } from "../database-target";
import { runDatabaseTarget } from "../environment";
import { CliError, printCliError } from "../errors";
import {
  actingPersonNotPermitted,
  localOwnerExitStatus,
} from "../errors/areas/local-owner";
import {
  operationLiveDatabaseRefused,
  operationNeedsPerson,
  operationOutsideProject,
} from "../errors/areas/operations";
import { runGateAnswer } from "../local-owner/setup-only";
import { projectOutsideRun } from "../project-folder";
import { outputModeOf, type OutputMode } from "../render/output-mode";
import { runRendered, type RunOutcome } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { createCliAdapter } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import type { Logger } from "../utils/logger";

/** The command's words after `nextly`. */
const COMMAND = ["ai", "test"] as const;

/** The operation the command will be on the list, as its `--json` names it. */
const OPERATION = { id: "ai.test", version: 1 } as const;

/** Who the command acts as: the person the gate settled. */
export interface AITestPerson {
  readonly userId: string;
  readonly name: string;
}

/** Core's key test, as the Direct API takes it. */
export type AIKeyTestCall = (
  args: AICallerArgs & AIKeyTestArgs
) => Promise<AIKeyTestReport>;

/**
 * The key test as `person`, through `test` (core's `nextly.ai.test`). Core
 * refuses a person who may not manage AI's settings before anything is
 * sent; that refusal is the command line's own, naming the permission
 * (exit 2).
 */
export async function testAsPerson(
  person: AITestPerson,
  test: AIKeyTestCall
): Promise<AIKeyTestReport> {
  try {
    return await test({ user: { id: person.userId }, startedBy: "cli" });
  } catch (error) {
    if (
      NextlyError.is(error) &&
      error.code === "FORBIDDEN" &&
      error.logContext?.["reason"] === "ai-key-test-forbidden"
    ) {
      const permission = (
        error.publicData as { permission?: unknown } | undefined
      )?.permission;
      throw actingPersonNotPermitted(person.name, COMMAND.join(" "), [
        typeof permission === "string" ? permission : "manage-ai-settings",
      ]);
    }
    throw error;
  }
}

/** Whether any check of `report` failed. */
function anyFailed(report: AIKeyTestReport): boolean {
  return report.checks.some(check => check.result === "failed");
}

/** The exit code a run that failed with `error` ends with: 2 for a refusal to fix first, else 1. */
function exitStatusOf(error: unknown): 1 | 2 {
  if (
    error instanceof CliError &&
    (error.code === "OPERATION_LIVE_DATABASE_REFUSED" ||
      error.code === "OPERATION_OUTSIDE_PROJECT" ||
      error.code === "OPERATION_NEEDS_PERSON")
  ) {
    return 2;
  }
  return localOwnerExitStatus(error);
}

/**
 * What a run of the test ends with: 0 with the report when no check failed,
 * 2 with the report when any did, and the run's own error otherwise, ended
 * 2 for a refusal and 1 for a run that couldn't run.
 */
export async function aiTestOutcome(
  run: () => Promise<AIKeyTestReport>
): Promise<RunOutcome<AIKeyTestReport>> {
  try {
    const report = await run();
    return { exitCode: anyFailed(report) ? 2 : 0, result: report };
  } catch (error) {
    return { exitCode: exitStatusOf(error), result: null, errors: [error] };
  }
}

/** The longest text one line shows. */
const MAX_SHOWN = 400;

/**
 * Text as one printable line: what a report says comes from the AI package,
 * and a control character in it would act on the operator's terminal.
 */
function printable(text: string): string {
  const line = Array.from(text, char => {
    const code = char.codePointAt(0) ?? 0;
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f) ? " " : char;
  }).join("");
  return line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN - 1)}…` : line;
}

/** What a check's line names: the provider, or the role with its model. */
function subjectOf(check: AIKeyTestCheck): string {
  if (check.kind === "provider") return `${check.provider} key`;
  const role = check.fallback ? `${check.role} (fallback)` : `${check.role}`;
  return `${role} · ${check.provider} · ${check.model ?? ""}`;
}

/** The time a check took and what it cost, where it has them. */
function measuresOf(check: AIKeyTestCheck): string {
  const parts = [
    ...(check.ms === null ? [] : [`${check.ms} ms`]),
    ...(check.costMicroUsd === null
      ? []
      : [`$${(check.costMicroUsd / 1_000_000).toFixed(6)}`]),
  ];
  return parts.length === 0 ? "" : ` (${parts.join(", ")})`;
}

/** One line a person reads, at the logger's level that marks it. */
export interface ReportLine {
  readonly level: "success" | "error" | "warn";
  readonly text: string;
}

/** The lines a person reads for a report, made from the report alone. */
export function reportLines(report: AIKeyTestReport): ReportLine[] {
  const lines = report.checks.flatMap((check): ReportLine[] => {
    const head = printable(
      `${subjectOf(check)}${measuresOf(check)}: ${check.message}`
    );
    if (check.result === "passed") return [{ level: "success", text: head }];
    if (check.result === "not-tested") return [{ level: "warn", text: head }];
    const failed: ReportLine = { level: "error", text: head };
    if (check.code === null) return [failed];
    const docs = check.docs === null ? "" : ` · ${check.docs}`;
    return [
      failed,
      { level: "error", text: printable(`  ${check.code}${docs}`) },
    ];
  });
  const failures = report.checks.filter(check => check.result === "failed");
  return [
    ...lines,
    failures.length === 0
      ? { level: "success", text: "Every check passed." }
      : {
          level: "error",
          text: `${failures.length} of ${report.checks.length} checks failed.`,
        },
  ];
}

/** Writes `outcome` as text: the report's lines, or the error in the CLI's shape. */
function renderText(
  logger: Logger,
  outcome: RunOutcome<AIKeyTestReport>
): void {
  if (outcome.result !== null) {
    for (const line of reportLines(outcome.result))
      logger[line.level](line.text);
    return;
  }
  for (const error of outcome.errors ?? []) printCliError(logger, error);
}

/**
 * Runs the command's test with `run` and lays it out in `mode`, answering
 * the exit code to end with.
 */
export function runAITestCommand(args: {
  mode: OutputMode;
  logger: Logger;
  run: () => Promise<AIKeyTestReport>;
}): Promise<number> {
  return runRendered<AIKeyTestReport>({
    operation: OPERATION,
    command: COMMAND,
    mode: args.mode,
    run: () => aiTestOutcome(args.run),
    renderText: outcome => renderText(args.logger, outcome),
  });
}

/**
 * Refuses a run whose database is not on this machine, before anything is
 * read, as the run path refuses it: on this machine the command acts as its
 * local owner; a live site's keys are tested in its own AI settings.
 */
function refuseLiveDatabase(): void {
  const database = runDatabaseTarget();
  if (
    database !== undefined &&
    database.kind !== "none" &&
    database.place === "live"
  ) {
    throw operationLiveDatabaseRefused(
      [...COMMAND],
      databaseText(database),
      false
    );
  }
}

/**
 * Starts the application from its configuration on the connection where the
 * command line's gate settled who the run acts as, tests the keys as that
 * person, then stops it.
 */
async function testOnThisMachine(
  context: CommandContext
): Promise<AIKeyTestReport> {
  // From another project's folder, its configuration would work on this
  // folder's database: refused before anything is read.
  const outside = projectOutsideRun(context.options.cwd);
  if (outside !== undefined) {
    throw operationOutsideProject([...COMMAND], outside.project, outside.ranIn);
  }
  refuseLiveDatabase();
  const loaded = await loadConfig({
    missing: "refuse",
    configPath: context.options.config,
    cwd: context.options.cwd,
  });
  const database = databaseEnvOrThrow();
  const adapter = (await createCliAdapter({
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  })) as unknown as DrizzleAdapter;
  try {
    const gate = runGateAnswer();
    if (gate.kind !== "person") throw operationNeedsPerson([...COMMAND]);
    const person = { userId: gate.person.userId, name: gate.person.name };
    const [{ withBootedPlugins }, { getEventBus }, { LOCAL_SITE }] =
      await Promise.all([
        import("./plugin-hook-boot"),
        import("../../events/event-bus"),
        import("../../operations/run/local-site"),
      ]);
    const cause = Symbol(COMMAND.join(" "));
    // Started as the app wrote its config, with migrations off: a key test
    // changes no schema.
    const { value } = await withBootedPlugins(
      {
        appConfig: loaded.appConfig,
        pluginConsent: loaded.pluginConsent,
        adapter,
        logger: context.logger,
        projectRoot: loaded.projectRoot,
        mode: "full",
        running: {
          name: "`nextly ai test`",
          logContext: { command: COMMAND.join(" ") },
        },
      },
      cause,
      () =>
        getEventBus().runCaused(cause, () => {
          // The run path's own handle for a person: checked, never trusted.
          const { nextly } = LOCAL_SITE.forAccess({
            kind: "person",
            person: { id: person.userId, name: person.name },
          });
          return testAsPerson(person, args => nextly.ai.test(args));
        })
    );
    return value;
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}

/** The action of `nextly ai test`, loaded when it runs. */
export async function aiTestAction(
  options: { json?: boolean },
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  const exitCode = await runAITestCommand({
    mode: outputModeOf(options, process.env),
    logger: context.logger,
    run: () => testOnThisMachine(context),
  });
  await exitRun(exitCode);
}
