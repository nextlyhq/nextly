/**
 * `nextly ai status`: whether AI is configured on the site, each provider and
 * where its key comes from, each role's model, the budgets and this month's
 * spend, and the AI tasks the person may run. Text, or one `--json`
 * document under `ai.status`.
 *
 * It calls no AI provider and spends nothing: it reads core's AI status and,
 * for a person who may manage AI's settings, the AI package's settings
 * summary, both from the config and the site's own records. A key is never
 * shown, nor any part of one: only where it comes from.
 *
 * It ends 0 whenever it could read the state, AI not set up or turned off
 * included: the state is in what it says (`configured: false`), so a script
 * reads one answer, never an exit code that means "not set up". It ends 2
 * for a refusal to fix first (a database not on this machine, `--cwd`
 * naming another project, no person to act as), and 1 when it couldn't read
 * the state (no config, a database it couldn't reach).
 *
 * The site it reads is the one on this machine, as its local owner
 * (`nextly whoami`), or with `--site <name>` (or `NEXTLY_SITE`) a saved live
 * site, through its command door, as the person this machine is signed in
 * to it as: there it reads the AI package's settings summary
 * (`ai.settings`), which needs "Manage AI settings", and says where to see
 * the rest.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/ai-status
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type { Command } from "commander";

import type { Nextly } from "../../direct-api/nextly";
import type {
  AIModelRole,
  AISettingsSummary,
  AIStatus,
  AITaskStatus,
} from "../../domains/ai/ai-contract";
import {
  AI_MODEL_ROLES,
  AI_SETTINGS_OPERATIONS,
} from "../../domains/ai/ai-contract";
import { AI_SETTINGS_SUMMARY_SCHEMA } from "../../domains/ai/ai-settings-summary";
import { NextlyError } from "../../errors/nextly-error";
import { createContext, type CommandContext } from "../context";
import { databaseText } from "../database-target";
import type { SiteRunAnswer } from "../door-client/site-run";
import { runTargetOf } from "../door-client/target";
import { runDatabaseTarget } from "../environment";
import { CliError, printCliError } from "../errors";
import { aiSetupSiteHasNoAI } from "../errors/areas/ai";
import { connectionFailure } from "../errors/areas/database";
import { localOwnerExitStatus } from "../errors/areas/local-owner";
import {
  operationLiveDatabaseRefused,
  operationNeedsPerson,
  operationOutsideProject,
} from "../errors/areas/operations";
import { runGateAnswer, type GateAnswer } from "../local-owner/setup-only";
import { projectOutsideRun } from "../project-folder";
import { outputModeOf, type OutputMode } from "../render/output-mode";
import { runRendered, type RunOutcome } from "../render/run-rendered";
import { exitRun } from "../usage-data/exit";
import { createCliAdapter, openDryRunAdapter } from "../utils/adapter";
import { databaseEnvOrThrow } from "../utils/command-prerequisites";
import { loadConfig } from "../utils/config-loader";
import type { Logger } from "../utils/logger";

/** The command's words after `nextly`. */
const COMMAND = ["ai", "status"] as const;

/** The operation the command will be on the list, as its `--json` names it. */
const OPERATION = { id: "ai.status", version: 1 } as const;

/**
 * What `nextly ai status` reports: core's status for the person, and the
 * settings summary where they may see it. Never a key, nor any part of one.
 */
export interface AIStatusReport {
  /** This machine's site, or a saved live site. */
  readonly target: "local" | "site";
  /** The saved site's name, for a live site; null on this machine. */
  readonly site: string | null;
  /** Whether a package provides AI and AI is not turned off. */
  readonly configured: boolean;
  /** Why AI is not configured; null when it is. */
  readonly reason: AIStatus["reason"] | null;
  /** While AI is turned off: the plugins kept quiet for it. */
  readonly quietPlugins: readonly string[];
  /** Which of AI's three permissions the person holds; null where it wasn't read (a live site). */
  readonly permissions: AIStatus["permissions"] | null;
  /** Every AI task, and whether the person may run it; null where it wasn't read (a live site). */
  readonly tasks: readonly AITaskStatus[] | null;
  /** The AI settings in summary, where the person may see them. */
  readonly settings: AISettingsSummary | null;
  /**
   * Why the summary is left out, when it is: AI not configured, the person
   * lacks the permission it needs, or a package too old to give one.
   */
  readonly settingsLeftOut:
    | "not-configured"
    | "needs-permission"
    | "package-too-old"
    | null;
  /**
   * The permission the summary needs, where the person lacks it: as the
   * package that provides AI names it; null where it wasn't told.
   */
  readonly settingsPermission: string | null;
}

/** Core's status for a person, with the summary where they may see it, as a report. */
export function statusReport(status: AIStatus): AIStatusReport {
  const settingsLeftOut = !status.configured
    ? "not-configured"
    : !status.permissions.manage
      ? ("needs-permission" as const)
      : status.settings === undefined
        ? "package-too-old"
        : null;
  return {
    target: "local",
    site: null,
    configured: status.configured,
    reason: status.reason ?? null,
    quietPlugins: status.quietPlugins ?? [],
    permissions: status.permissions,
    tasks: status.tasks,
    settings: status.settings ?? null,
    settingsLeftOut,
    settingsPermission: status.settingsPermission ?? null,
  };
}

/** Millionths of a dollar as dollars with two decimals: an estimate. */
function dollars(micro: number): string {
  return `$${(micro / 1_000_000).toFixed(2)}`;
}

/** The longest text one line shows. */
const MAX_SHOWN = 300;

/**
 * Text as one printable line: names in a report come from the config, the
 * AI package or a live site, and a control character in one would act on
 * the operator's terminal.
 */
export function printable(text: string): string {
  const line = text.replace(/\p{Cc}/gu, " ");
  return line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN - 1)}…` : line;
}

/** Where a provider's key comes from, in words: never any part of the key. */
function keyWords(provider: AISettingsSummary["providers"][number]): string {
  const variable = provider.variable ?? "its variable";
  switch (provider.key) {
    case "environment":
      return `key from the environment (${variable})`;
    case "stored":
      return "key saved in the AI settings";
    case "stored-unreadable":
      return "saved key can't be opened (the site's secret changed): enter it again";
    case "none":
      return provider.variable === null
        ? "no key needed"
        : `no key: set ${variable}`;
  }
}

/** A role's line: its model and where it was set, or that none serves it. */
function roleLine(
  role: AIModelRole,
  model: AISettingsSummary["roles"][AIModelRole]
): string {
  const name = role.padEnd(10);
  if (model === null) return `  ${name} —  not mapped`;
  const fallback =
    model.fallback === null
      ? ""
      : `, falling back to ${model.fallback.provider} · ${model.fallback.model}`;
  return `  ${name} ${model.provider} · ${model.model}  (${model.setIn === "config" ? "set in config" : "AI settings"}${fallback})`;
}

/** A budget's line: its scope, its limit and this month's use. */
function budgetLine(budget: AISettingsSummary["budgets"][number]): string {
  const scope =
    budget.scope === "task" && budget.task !== null
      ? `${budget.task.owner}/${budget.task.name}`
      : budget.scope === "per-person"
        ? "each person"
        : "site";
  const used =
    budget.usedMicroUsd === null
      ? `${dollars(budget.limitMicroUsd)} a month each`
      : `${dollars(budget.usedMicroUsd)} of ${dollars(budget.limitMicroUsd)}`;
  return `  ${scope.padEnd(12)} ${used}`;
}

/** The settings summary's lines. */
function settingsLines(settings: AISettingsSummary): string[] {
  if (settings.providers.length === 0) {
    return [
      "AI: added, but not set up: nextly.config.ts names no provider. Run `nextly ai setup`.",
    ];
  }
  return [
    "Providers",
    ...settings.providers.map(
      provider =>
        `  ${provider.id.padEnd(10)} ${provider.kind === provider.id ? "" : `(${provider.kind}) `}${keyWords(provider)}`
    ),
    "Roles",
    ...AI_MODEL_ROLES.map(role => roleLine(role, settings.roles[role])),
    `Budgets (estimated, ${settings.month}, UTC)`,
    ...(settings.budgets.length === 0
      ? ["  none set"]
      : settings.budgets.map(budgetLine)),
    `Spend this month: ${dollars(settings.spentMicroUsd)} (estimated)`,
    `Saving keys here: ${settings.storedKeys ? "allowed" : "turned off in the config"}`,
  ];
}

/** The tasks' lines: each and whether the person may run it. */
function taskLines(tasks: readonly AITaskStatus[]): string[] {
  if (tasks.length === 0) return ["Tasks you may run: none registered"];
  return [
    "Tasks you may run",
    ...tasks.map(task => {
      const why = task.available
        ? "available"
        : task.reason === "missing-permission"
          ? `needs ${task.permission ?? "a permission"}`
          : task.reason === "no-model-for-role"
            ? "no model for its role"
            : "AI not configured";
      return `  ${`${task.owner}/${task.name}`.padEnd(36)} ${task.role.padEnd(9)} ${why}`;
    }),
  ];
}

/** The lines a person reads for a report, made from the report alone. */
function statusLines(report: AIStatusReport): string[] {
  const where = report.site === null ? "" : ` on ${report.site}`;
  if (!report.configured) return notConfiguredLines(report, where);
  return [
    `AI${where}: configured`,
    ...settingsPartLines(report),
    ...tasksPartLines(report),
  ].map(printable);
}

/** The status where AI isn't configured: turned off, with what it quiets, or not set up. */
function notConfiguredLines(report: AIStatusReport, where: string): string[] {
  if (report.reason !== "turned-off") {
    return [`AI${where}: not set up. Run \`nextly ai setup\`.`];
  }
  return [
    `AI${where}: turned off (NEXTLY_AI=off, or ai: "off" in the config).`,
    ...(report.quietPlugins.length === 0
      ? []
      : [`Kept quiet for it: ${report.quietPlugins.join(", ")}`]),
  ].map(printable);
}

/** The settings summary, or why it was left out: a permission not held, or a plugin too old. */
function settingsPartLines(report: AIStatusReport): string[] {
  if (report.settings !== null) return settingsLines(report.settings);
  if (report.settingsLeftOut === "needs-permission") {
    const permission =
      report.settingsPermission === null
        ? "the AI settings' permission"
        : `"${report.settingsPermission}"`;
    return [
      `Providers, keys, roles and budgets need ${permission}, which you don't hold.`,
    ];
  }
  if (report.settingsLeftOut === "package-too-old") {
    return [
      "This version of the AI plugin gives no settings summary: upgrade it and Nextly together.",
    ];
  }
  return [];
}

/** The AI tasks the person may run, or, on a live site, where to find them. */
function tasksPartLines(report: AIStatusReport): string[] {
  if (report.tasks !== null) return taskLines(report.tasks);
  if (report.site === null) return [];
  return [`The AI tasks you may run are in Settings › AI on ${report.site}.`];
}

/** The exit code a run that failed with `error` ends with: 2 for a refusal to fix first, else 1. */
export function aiRefusalExitStatus(error: unknown): 1 | 2 {
  if (
    error instanceof CliError &&
    (error.code === "OPERATION_LIVE_DATABASE_REFUSED" ||
      error.code === "OPERATION_OUTSIDE_PROJECT" ||
      error.code === "OPERATION_NEEDS_PERSON" ||
      error.code === "AI_SETUP_SITE_HAS_NO_AI" ||
      // A saved site's refusals before anything was sent or changed, as
      // every run on a site reads them (`siteRefusalExitCode`).
      SITE_REFUSALS.has(error.code))
  ) {
    return 2;
  }
  return localOwnerExitStatus(error);
}

/**
 * A saved site's refusals that end a run with 2, as `siteRefusalExitCode`
 * reads them; kept here as names, so this module loads none of the site
 * client until a run reaches a site.
 */
const SITE_REFUSALS: ReadonlySet<string> = new Set([
  "SITE_NOT_SAVED",
  "SITE_NOT_SIGNED_IN",
  "SITE_SIGN_IN_ELSEWHERE",
  "AI_ACCESS_OFF",
  "SITE_OPERATION_NOT_OFFERED",
  "PROTOCOL_VERSION_UNSUPPORTED",
  "AI_ACCESS_LEVEL_EXCEEDED",
  "AGENT_CHANGE_LIMIT_REACHED",
  "AGENT_CHANGES_NOT_COUNTED",
  "ACTING_PERSON_NOT_PERMITTED",
]);

/**
 * Refuses a run whose database is not on this machine, before anything is
 * read: on this machine the command acts as its local owner; a live site is
 * reached with `--site`, through its command door.
 */
function refuseLiveDatabase(command: readonly string[]): void {
  const database = runDatabaseTarget();
  if (
    database !== undefined &&
    database.kind !== "none" &&
    database.place === "live"
  ) {
    throw operationLiveDatabaseRefused(
      [...command],
      databaseText(database),
      false
    );
  }
}

/** What a run as this machine's local owner is handed, once the site has started. */
export interface LocalAISite {
  /** The Direct API, checked as the person. */
  readonly nextly: Nextly;
  readonly person: { readonly userId: string; readonly name: string };
  readonly adapter: DrizzleAdapter;
  readonly gate: GateAnswer;
  readonly loaded: Awaited<ReturnType<typeof loadConfig>>;
}

/**
 * The database a run opens: as a real run opens it for one that may write,
 * and read-only for one that changes nothing, so a SQLite file, its folder or
 * a PostgreSQL schema that isn't there is never made by a read. One that
 * isn't there ends the read as the run path ends it: it couldn't connect.
 */
async function openFor(
  database: ReturnType<typeof databaseEnvOrThrow>,
  mode: "full" | "plan-only"
): Promise<DrizzleAdapter> {
  const connection = {
    dialect: database.dialect,
    databaseUrl: database.databaseUrl,
  };
  if (mode === "full") {
    return (await createCliAdapter(connection)) as unknown as DrizzleAdapter;
  }
  const opened = await openDryRunAdapter(connection);
  if ("missing" in opened) {
    throw connectionFailure(database.dialect, opened.missing);
  }
  return opened as unknown as DrizzleAdapter;
}

/**
 * Starts the application from its configuration on this machine's database,
 * as the person the command line's gate settled, runs `work`, then stops it.
 * Refused, before anything is read, from another project's folder and for a
 * database not on this machine. `mode` is the start's: `plan-only` for a run
 * that changes nothing, which serves the schema as stored.
 */
export async function withLocalAISite<T>(
  context: CommandContext,
  command: readonly string[],
  mode: "full" | "plan-only",
  work: (site: LocalAISite) => Promise<T>
): Promise<T> {
  // From another project's folder, its configuration would work on this
  // folder's database: refused before anything is read.
  const outside = projectOutsideRun(context.options.cwd);
  if (outside !== undefined) {
    throw operationOutsideProject([...command], outside.project, outside.ranIn);
  }
  refuseLiveDatabase(command);
  const loaded = await loadConfig({
    missing: "refuse",
    configPath: context.options.config,
    cwd: context.options.cwd,
  });
  const database = databaseEnvOrThrow();
  const adapter = await openFor(database, mode);
  try {
    const gate = runGateAnswer();
    if (gate.kind !== "person") throw operationNeedsPerson([...command]);
    const person = { userId: gate.person.userId, name: gate.person.name };
    const [{ withBootedPlugins }, { getEventBus }, { LOCAL_SITE }] =
      await Promise.all([
        import("./plugin-hook-boot"),
        import("../../events/event-bus"),
        import("../../operations/run/local-site"),
      ]);
    const cause = Symbol(command.join(" "));
    const { value } = await withBootedPlugins(
      {
        appConfig: loaded.appConfig,
        pluginConsent: loaded.pluginConsent,
        adapter,
        logger: context.logger,
        projectRoot: loaded.projectRoot,
        mode,
        running: {
          name: `\`nextly ${command.join(" ")}\``,
          logContext: { command: command.join(" ") },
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
          return work({ nextly, person, adapter, gate, loaded });
        })
    );
    return value;
  } finally {
    await adapter.disconnect().catch(() => {});
  }
}

/**
 * Core's AI status for this machine's local owner, with the settings
 * summary where they may see it. Reads only: the site starts with the schema
 * as stored, and nothing is sent to a provider.
 */
async function statusOnThisMachine(
  context: CommandContext
): Promise<AIStatusReport> {
  return withLocalAISite(context, COMMAND, "plan-only", async site =>
    statusReport(
      await site.nextly.ai.status({
        user: { id: site.person.userId },
        settings: true,
      })
    )
  );
}

/** What a run of the status ends with: 0 with the report, or its error. */
async function statusOutcome(
  run: () => Promise<AIStatusReport>
): Promise<RunOutcome<AIStatusReport>> {
  try {
    return { exitCode: 0, result: await run() };
  } catch (error) {
    return {
      exitCode: aiRefusalExitStatus(error),
      result: null,
      errors: [error],
    };
  }
}

/**
 * Runs the status with `run` and lays it out in `mode`, answering the exit
 * code to end with.
 */
export function runAIStatusCommand(args: {
  mode: OutputMode;
  logger: Logger;
  run: () => Promise<AIStatusReport>;
}): Promise<number> {
  return runRendered<AIStatusReport>({
    operation: OPERATION,
    command: COMMAND,
    mode: args.mode,
    run: () => statusOutcome(args.run),
    renderText: outcome => {
      if (outcome.result !== null) {
        for (const line of statusLines(outcome.result)) args.logger.info(line);
        return;
      }
      for (const error of outcome.errors ?? [])
        printCliError(args.logger, error);
    },
  });
}

/** A saved live site, reached through its command door, as the AI commands run on it. */
export interface AILiveSite {
  /** The site's saved name and host, for what a person reads. */
  readonly name: string;
  readonly host: string;
  /** The target line: `● STAGING <host> · as <person>`. */
  readonly line: string;
  /** Whether the site's door offers the AI package's operation `id`. */
  offers(id: string): boolean;
  /** One of the AI package's settings operations, run on the site as the signed-in person. */
  run(
    operation: string,
    input: unknown,
    dryRun: boolean
  ): Promise<SiteRunAnswer>;
}

/**
 * The saved site `name`, reached through its command door with this
 * machine's sign-in to it, as `nextly <noun> <verb> --site` reaches one:
 * refused, before anything is sent, where it isn't saved, isn't signed in
 * to, or its AI access is Off.
 */
export async function reachAILiveSite(
  name: string,
  projectFolder: string
): Promise<AILiveSite> {
  const { reachSite, realSiteDoorDeps, runOnSite, liveLine } = await import(
    "../door-client/site-run"
  );
  const deps = realSiteDoorDeps(projectFolder);
  const site = await reachSite(name, deps);
  return {
    name: site.saved.name,
    host: new URL(site.saved.url).host,
    line: liveLine(site),
    offers: id => site.discovery.operations.some(offered => offered.id === id),
    run: (operation, input, dryRun) =>
      runOnSite(site, { operation, input, dryRun }, deps.fetch),
  };
}

/** The AI settings summary a live site answered, read as outside input. */
export function siteSummary(answer: SiteRunAnswer): AISettingsSummary {
  const parsed = AI_SETTINGS_SUMMARY_SCHEMA.safeParse(answer.result);
  if (!parsed.success) {
    throw NextlyError.externalService({
      publicMessage:
        "The site's AI settings answer couldn't be read. Upgrade Nextly and the site's AI plugin together.",
      logContext: {
        reason: "ai-site-summary-unreadable",
        paths: parsed.error.issues.map(issue => issue.path.join(".")),
      },
    });
  }
  return parsed.data;
}

/**
 * The status of the saved site `name`, read through its command door: its
 * AI settings summary, for a person who may manage them, or that they may
 * not. Core's own status, and the tasks a person may run, aren't offered
 * through the door; the site's AI settings show them.
 */
export async function statusOnSite(
  name: string,
  context: CommandContext,
  reach: typeof reachAILiveSite = reachAILiveSite
): Promise<AIStatusReport> {
  const site = await reach(name, context.cwd);
  const base = {
    target: "site" as const,
    site: site.host,
    quietPlugins: [],
    permissions: null,
    tasks: null,
  };
  if (!site.offers(AI_SETTINGS_OPERATIONS.show)) {
    // No AI package, or one from before its settings' operations: the door
    // can't tell them apart, and either way there is nothing to read.
    throw aiSetupSiteHasNoAI(site.host, COMMAND.join(" "));
  }
  try {
    const summary = siteSummary(
      await site.run(AI_SETTINGS_OPERATIONS.show, {}, false)
    );
    return {
      ...base,
      configured: true,
      reason: null,
      settings: summary,
      settingsLeftOut: null,
      settingsPermission: null,
    };
  } catch (error) {
    if (
      error instanceof CliError &&
      error.code === "ACTING_PERSON_NOT_PERMITTED"
    ) {
      return {
        ...base,
        configured: true,
        reason: null,
        settings: null,
        settingsLeftOut: "needs-permission",
        // The site named it in its refusal; it isn't read from there.
        settingsPermission: null,
      };
    }
    throw error;
  }
}

/** The action of `nextly ai status`, loaded when it runs. */
export async function aiStatusAction(
  options: { json?: boolean; site?: string },
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  const target = runTargetOf(cmd);
  const exitCode = await runAIStatusCommand({
    mode: outputModeOf(options, process.env),
    logger: context.logger,
    run: () =>
      target.kind === "site"
        ? statusOnSite(target.name, context)
        : statusOnThisMachine(context),
  });
  await exitRun(exitCode);
}
