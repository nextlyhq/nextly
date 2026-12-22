/**
 * `nextly ai setup`: adds AI to the project on this machine in one command.
 *
 * In order, each step skipped where it is already done, so running it again
 * asks only what is still open and changes nothing that is set:
 *
 * 1. An AI plugin, where no installed package's manifest says it provides
 *    AI: `nextly plugins add ai`'s own plan is shown (the catalogue's AI
 *    plugin), and once approved (`--yes`) the add applies it, putting every
 *    file back if any step fails. Setup writes no second installer: it runs
 *    the add in a process of its own, then runs the rest of setup in
 *    another, which loads the plugin the add installed, and never adds
 *    again from there.
 * 2. The provider's key: from the environment where its variable is set;
 *    otherwise from standard input (`--key-stdin`) or a hidden prompt, and
 *    written as one line into the project's local environment file, the one
 *    Next.js reads for local secrets (`.env.local` where there is one, else
 *    `.env`). An empty `NAME=` line, as `nextly plugins add` writes it, is
 *    filled in place; a line holding another value is never overwritten;
 *    every other line is left as it is. A file git tracks or doesn't ignore,
 *    or a link out of the project, is refused. A key is never a command-line
 *    argument (`--key` and `--api-key` are refused without echoing them),
 *    and no mode ever prints one, nor any part of one.
 * 3. A model for each role, from the AI package's dated proposals for the
 *    provider (`--role <role>=<model>`, or `--yes` to take the proposals). A
 *    role the config sets, or one already saved, is left as it is.
 * 4. A monthly site budget, offered and never set by default (`--budget`,
 *    `--no-budget`).
 * 5. Test my key, as `nextly ai test` runs it (`--no-test` skips it).
 *
 * The roles and the budget are written through the AI package's settings
 * operations, on this machine's door, as the local owner, so each is
 * checked and recorded in the Activity log as every other change is.
 *
 * With no terminal, `--non-interactive`, `--json` or a coding agent it asks
 * nothing: each answer needs its flag, and one missing stops before
 * anything is changed, naming it. `--dry-run` reads, plans, and says what it
 * would do: it writes no file, installs nothing, saves no setting and runs
 * no test (a test spends money).
 *
 * Ends 0 when done (or there was nothing to do), 2 when Test my key found a
 * failure or the run was refused until something named is fixed, 1 when it
 * couldn't run, 130 when interrupted.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/ai-setup
 */
import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

import type { Command } from "commander";

import {
  AI_LOCK_OFF,
  AI_LOCK_VARIABLE,
  AI_CAPABILITY,
  AI_KEY_INPUT_VARIABLE,
  AI_SETTINGS_OPERATIONS,
  type AIKeyTestReport,
  type AISaveKeyInput,
  type AISetBudgetsInput,
  type AISetRoleInput,
  type AISettingsSummary,
  type AIStatus,
} from "../../domains/ai/ai-contract";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationRunOutcome } from "../../operations/run/request";
import { createContext, type CommandContext } from "../context";
import type { SiteRunAnswer } from "../door-client/site-run";
import { runTargetOf } from "../door-client/target";
import { environmentFilesRead, environmentMode } from "../environment";
import { CliError, printCliError } from "../errors";
import {
  aiSetupAnswerNeeded,
  aiSetupKeyAsArgument,
  aiSetupKeyShape,
  aiSetupPluginNotFound,
  aiSetupSiteHasNoAI,
  aiSetupTurnedOff,
} from "../errors/areas/ai";
import { actingPersonNotPermitted } from "../errors/areas/local-owner";
import { CLI_ERROR_CODES, type CliErrorCode } from "../errors/registry";
import { outputModeOf, type OutputMode } from "../render/output-mode";
import { runRendered, type RunOutcome } from "../render/run-rendered";
import { agentIn } from "../render/terminal";
import { exitRun } from "../usage-data/exit";
import type { Logger } from "../utils/logger";

import {
  budgetFromFlag,
  configuredProvider,
  kindToName,
  rolesFromFlags,
  settleBudget,
  settleRoles,
  type AISetupOptions,
  type SetupAsker,
  type SetupRole,
} from "./ai-setup-answers";
import {
  gitKeepsIn,
  localEnvFile,
  writeKeyLine,
  type GitKeeps,
} from "./ai-setup-env-file";
import {
  aiRefusalExitStatus,
  printable,
  reachAILiveSite,
  siteSummary,
  withLocalAISite,
  type AILiveSite,
} from "./ai-status";
import { testAsPerson } from "./ai-test";

export {
  type AISetupOptions,
  type SetupAsker,
  type SetupRole,
} from "./ai-setup-answers";

/** The command's words after `nextly`. */
const COMMAND = ["ai", "setup"] as const;

/** The operation the command will be on the list, as its `--json` names it. */
const OPERATION = { id: "ai.setup", version: 1 } as const;

/**
 * What `nextly plugins add` is given to add AI: the capability's own name,
 * which Nextly's plugin catalogue holds as the short name of the plugin that
 * provides it. Core names no AI package of its own.
 */
const AI_PLUGIN_TO_ADD = AI_CAPABILITY;

/**
 * Set for the run of setup that goes on in a process of its own once the
 * add applied: that run never adds again, so setup can't start copies of
 * itself without end.
 */
const AFTER_ADD_VARIABLE = "NEXTLY_AI_SETUP_AFTER_ADD";

/**
 * What the run after an add is given beside this process's environment:
 * the mark that it never adds again, and no saved site. This run works on
 * this machine's project, so the continuation does too: a `NEXTLY_SITE`
 * the project's env file set (which names no site, as the docs say) would
 * otherwise reach it as if the shell had set it, and send it to a live site.
 */
export function afterAddEnvironment(): Readonly<Record<string, string>> {
  return { [AFTER_ADD_VARIABLE]: "1", NEXTLY_SITE: "" };
}

/** The AI plugin, in what a person reads, where the add's plan names no package. */
const THE_AI_PLUGIN = "the AI plugin";

/**
 * What a key may be, as an environment file holds it safely on one line:
 * the characters every provider's keys use, nothing an env file would read
 * as a quote, a comment, a variable or a second line.
 */
const KEY_SHAPE = /^[A-Za-z0-9._~+/=:-]{8,1000}$/;

/**
 * What `nextly ai setup` reports, text or `--json`. Never a key, its
 * length, or any part of it.
 */
export interface AISetupReport {
  /** This machine's project, or a saved live site. */
  readonly target: "local" | "site";
  /** The live site's host; absent on this machine. */
  readonly site?: string;
  readonly dryRun: boolean;
  /** Whether the AI package was added by this run, and the add's plan where it was planned. */
  readonly package: {
    readonly added: boolean;
    readonly plan: unknown;
  };
  readonly provider: { readonly id: string; readonly kind: string } | null;
  readonly key: {
    /** The variable the provider's key is read from; null for a kind that needs none. */
    readonly variable: string | null;
    readonly source:
      | "environment"
      | "env-file"
      | "stored"
      | "none"
      | "not-needed";
    /** The env file written, where one was. */
    readonly file: string | null;
    /** What became of the env file, on this machine; `saved` in a live site's AI settings. */
    readonly change: "added" | "filled" | "unchanged" | "saved" | null;
  };
  readonly roles: readonly SetupRole[];
  readonly budget: {
    /** Setup always offers one; none is set by default. */
    readonly offered: true;
    readonly siteUsd: string | null;
    readonly change: "set" | "pending" | "kept" | "none";
  };
  /** Test my key's report; null where it didn't run. */
  readonly test: AIKeyTestReport | null;
  /**
   * The lines to add to `nextly.config.ts` by hand before setup can go on,
   * where the AI package was added without a provider (one that takes no
   * provider as its install option); null otherwise.
   */
  readonly addToConfig: readonly string[] | null;
  readonly nextSteps: readonly string[];
}

/** One run of the add's own command, as its `--json` document came back. */
export interface AddRun {
  readonly exitCode: number;
  readonly result: unknown;
  readonly problem:
    | {
        code: string;
        message: string;
        cause: string | null;
        next: string | null;
      }
    | undefined;
}

/** The site on this machine, started, as setup reaches it. */
export interface SetupSite {
  /** Core's AI status for the person, with the settings summary where they may see it. */
  status(): Promise<AIStatus>;
  /** One of the AI package's settings operations, through this machine's door. */
  run(
    operation: string,
    input: unknown,
    dryRun: boolean
  ): Promise<OperationRunOutcome>;
  /** Test my key, as the person. */
  test(): Promise<AIKeyTestReport>;
  /** The person, by name, for a refusal. */
  readonly person: string;
}

/** Everything setup reaches outside itself, replaceable in a test. */
export interface SetupDeps {
  readonly asker: SetupAsker;
  /** This process's environment, the project's env files read. */
  readonly env: Record<string, string | undefined>;
  /** The whole of standard input. */
  readStdin(): string;
  /** The project's folder. */
  readonly root: string;
  /**
   * Whether an installed dependency of the project declares, in its plugin
   * manifest, that it provides AI: read from the packages alone, with no
   * site started, so a project with no database yet still gets as far as
   * adding the plugin.
   */
  aiPluginInstalled(): Promise<boolean>;
  /**
   * The add's plan for the AI plugin, changing nothing: with `provider` as
   * its install option where one is given, else with no option at all.
   */
  planAdd(provider: string | undefined): Promise<AddRun>;
  /** The add applied, with `provider` as its install option where given. */
  applyAdd(provider: string | undefined): Promise<AddRun>;
  /**
   * The rest of setup, in a process of its own once the add installed the
   * package, with the run's own flags: its report, or its exit code where it
   * wrote to the terminal itself.
   */
  continueAfterAdd(
    provider: string | undefined,
    key: string | undefined
  ): Promise<{
    exitCode: number;
    report: AISetupReport | null;
    problem: AddRun["problem"];
  }>;
  /** The site on this machine, started as the local owner, for `work`. */
  onSite<T>(dryRun: boolean, work: (site: SetupSite) => Promise<T>): Promise<T>;
  /** Whether git tracks `file` (relative to the root), or doesn't ignore it; null with no git repository. */
  gitKeeps: GitKeeps;
  /**
   * The env files the run's environment loader read, relative to the root,
   * highest precedence first: a file above the local one that assigns the
   * key's variable is the one written.
   */
  envFiles(): readonly string[];
  /** The mode the run's environment loader read for (`.env.local` isn't read in test mode). */
  envMode(): string | undefined;
}

/** The add's problem as this command's own error, its code kept where it is one of the CLI's. */
function addProblem(problem: AddRun["problem"], exitCode: number): CliError {
  // What the add said, or, where it said nothing, its exit code.
  const said = problem ?? {
    code: "",
    message: `\`nextly plugins add ${AI_PLUGIN_TO_ADD}\` ended with ${exitCode} and said nothing.`,
    cause: null,
    next: null,
  };
  return new CliError(addProblemCode(said.code), {
    what: printable(said.message),
    why: printable(said.cause ?? "Every file it changed was put back."),
    next: printable(
      said.next ??
        `Run \`nextly plugins add ${AI_PLUGIN_TO_ADD}\` yourself to see why, then \`nextly ai setup\` again.`
    ),
  });
}

/** The add's code where it is one of the CLI's, else the add's own failure. */
function addProblemCode(named: string): CliErrorCode {
  return Object.hasOwn(CLI_ERROR_CODES, named)
    ? (named as CliErrorCode)
    : "PLUGIN_ADD_FAILED";
}

/** The package the add's plan names, or "the AI plugin" where it can't be read. */
async function plannedPackage(plan: unknown): Promise<string> {
  const { PLUGIN_ADD_PLAN_SCHEMA } = await import("./plugins-add/plan");
  const parsed = PLUGIN_ADD_PLAN_SCHEMA.safeParse(plan);
  return parsed.success ? parsed.data.plugin.package : THE_AI_PLUGIN;
}

/** Whether the add's plan found the plugin in the config already. */
function alreadyAdded(plan: unknown): boolean {
  const found =
    typeof plan === "object" && plan !== null
      ? (plan as { alreadyAdded?: unknown }).alreadyAdded
      : undefined;
  return found !== undefined && found !== null;
}

/** The plan's lines a person reads, from the add's own plan text where its shape is known. */
async function planLines(plan: unknown): Promise<string[]> {
  const { PLUGIN_ADD_PLAN_SCHEMA, pluginAddPlanText } = await import(
    "./plugins-add/plan"
  );
  const parsed = PLUGIN_ADD_PLAN_SCHEMA.safeParse(plan);
  return parsed.success ? pluginAddPlanText(parsed.data) : [];
}

// ─── The run ────────────────────────────────────────────────────────────────

/** The key for `provider`: from the environment, kept as saved, from stdin or the hidden prompt, or none. */
async function settleKey(
  provider: AISettingsSummary["providers"][number],
  options: AISetupOptions,
  deps: SetupDeps
): Promise<SettledKey> {
  const variable = provider.variable;
  const already = keyInPlace(provider, deps);
  if (already !== undefined || variable === null) {
    return kept(
      already ?? { variable, source: "not-needed", file: null, change: null }
    );
  }
  if (options.dryRun === true) {
    return kept({
      variable,
      source: "none",
      file: localEnvFile(deps.root),
      change: null,
    });
  }
  const key = await keyGiven(provider, variable, options, deps);
  if (key === undefined || key === "") {
    return kept({ variable, source: "none", file: null, change: null });
  }
  if (!KEY_SHAPE.test(key)) throw aiSetupKeyShape(variable);
  // Written only once every other answer is settled, so a run refused for
  // one writes nothing.
  return {
    key: { variable, source: "env-file", file: null, change: null },
    write: () => {
      const written = writeKeyLine(
        deps.root,
        variable,
        key,
        file => deps.gitKeeps(file),
        undefined,
        deps.envFiles(),
        deps.envMode()
      );
      // This process's environment too, so the site started here, and Test
      // my key, read the key just written, as the next start reads the file.
      deps.env[variable] = key;
      return Promise.resolve({
        variable,
        source: "env-file" as const,
        file: written.file,
        change: written.change,
      });
    },
  };
}

/**
 * The key where it is already in place on this machine, said to the person: in the environment
 * (the provider's own variable set, or the plugin reading it there), or saved in the AI settings;
 * undefined where none is, or the kind needs none.
 */
function keyInPlace(
  provider: AISettingsSummary["providers"][number],
  deps: SetupDeps
): AISetupReport["key"] | undefined {
  const variable = provider.variable;
  if (variable === null) return undefined;
  const fromEnv = deps.env[variable];
  if (provider.key === "environment" || (fromEnv ?? "") !== "") {
    deps.asker.say(`Using ${variable} from the environment.`);
    return { variable, source: "environment", file: null, change: null };
  }
  if (provider.key === "stored") {
    deps.asker.say(`A key for ${provider.id} is saved in the AI settings.`);
    return { variable, source: "stored", file: null, change: null };
  }
  return undefined;
}

/** The key given on this machine: standard input with `--key-stdin`, else the hidden prompt. */
async function keyGiven(
  provider: AISettingsSummary["providers"][number],
  variable: string,
  options: AISetupOptions,
  deps: SetupDeps
): Promise<string | undefined> {
  if (options.keyStdin === true) {
    return deps.readStdin().replace(/\r?\n$/, "");
  }
  if (!deps.asker.canAsk) return undefined;
  return (
    await deps.asker.secret(
      `Paste your ${provider.kind} key for ${variable} (hidden; Enter to skip)`
    )
  ).trim();
}

/**
 * A key as setup settled it: what the report says of it, and, for a key
 * still to be written or sent, the step that does it, run only once every
 * other answer is settled.
 */
interface SettledKey {
  readonly key: AISetupReport["key"];
  readonly write?: () => Promise<AISetupReport["key"]>;
}

/** A key with nothing to write. */
function kept(key: AISetupReport["key"]): SettledKey {
  return { key };
}

/** One settings change setup makes: the AI plugin's operation, and its input. */
interface SettingsChange {
  readonly operation: string;
  readonly input: AISetRoleInput | AISetBudgetsInput;
}

/** The settings changes the settled answers make: each role set, then the budget. */
function settingsChanges(
  roles: readonly SetupRole[],
  provider: string,
  budget: { siteUsd: string | null; change: "set" | "kept" | "none" }
): SettingsChange[] {
  const changes: SettingsChange[] = roles.flatMap(role =>
    role.change === "set" && role.model !== null
      ? [
          {
            operation: AI_SETTINGS_OPERATIONS.setRole,
            input: { role: role.role, provider, model: role.model },
          },
        ]
      : []
  );
  if (budget.change === "set" && budget.siteUsd !== null) {
    changes.push({
      operation: AI_SETTINGS_OPERATIONS.setBudgets,
      input: { siteUsd: budget.siteUsd },
    });
  }
  return changes;
}

/** A settings operation's outcome, or its error where it didn't run or plan. */
function settled(outcome: OperationRunOutcome): void {
  if (outcome.status === "done" || outcome.status === "planned") return;
  // The run path's own refusal, its error kept as it named it.
  if (outcome.error instanceof Error) throw outcome.error;
  throw NextlyError.internal({
    logContext: { reason: "ai-setup-settings-run", status: outcome.status },
  });
}

/** The second half of setup, on the site with the AI package. */
async function setUpOnSite(
  options: AISetupOptions,
  deps: SetupDeps
): Promise<AISetupReport | "no-ai-plugin"> {
  const dryRun = options.dryRun === true;
  // Every check and answer first, on a start that changes nothing (the
  // schema as stored, no sync, no follow-ups): a refused or unauthorized
  // run leaves the project as it was.
  const checked = await deps.onSite(true, async site => {
    const status = await site.status();
    if (!status.configured) {
      if (status.reason === "turned-off") throw aiSetupTurnedOff();
      // No plugin provides AI, as the capability registry says: it is added.
      return "no-ai-plugin" as const;
    }
    if (!status.permissions.manage) {
      throw actingPersonNotPermitted(site.person, COMMAND.join(" "), [
        status.settingsPermission ?? "the AI settings' permission",
      ]);
    }
    if (status.settings === undefined) {
      throw aiSetupSiteHasNoAI("This site", COMMAND.join(" "));
    }
    const settings = status.settings;
    const provider = await configuredProvider(settings, options, deps.asker);
    if (provider === undefined) {
      return providerToName(settings, options, deps.asker, dryRun);
    }
    const settledKey = await settleKey(provider, options, deps);
    const roles = await settleRoles(settings, provider, options, deps.asker);
    const budget = await settleBudget(settings, options, deps.asker);
    const changes = settingsChanges(roles, provider.id, budget);
    // Each change planned first, through the AI plugin's own operation,
    // which checks it as the real run will (a budget past its range, a
    // model its role can't use): a refusal stops here, with nothing written.
    for (const change of changes) {
      settled(await site.run(change.operation, change.input, true));
    }
    return { provider, settledKey, roles, budget, changes };
  });
  if (checked === "no-ai-plugin" || "target" in checked) return checked;
  const { provider, settledKey, roles, budget, changes } = checked;
  // Every answer settled and every change planned: only now is anything
  // written.
  const key = (await settledKey.write?.()) ?? settledKey.key;
  const runTest = !dryRun && options.test !== false && key.source !== "none";
  // The writes, and Test my key, on a full start: only after every check.
  const test =
    dryRun || (changes.length === 0 && !runTest)
      ? null
      : await deps.onSite(false, async site => {
          for (const change of changes) {
            settled(await site.run(change.operation, change.input, false));
          }
          return runTest ? site.test() : null;
        });
  const nextSteps = [
    ...(key.source === "none" && key.variable !== null
      ? [
          dryRun
            ? `The key for ${key.variable} would be read from the environment, standard input (--key-stdin) or a hidden prompt, and written to ${key.file ?? ".env"}.`
            : `Set ${key.variable} in ${localEnvFile(deps.root)} or your environment, then run \`nextly ai test\`.`,
        ]
      : []),
    ...(key.variable !== null
      ? [
          `For a deploy, set ${key.variable} in your host's environment settings, never in a committed file.`,
        ]
      : []),
    ...(!runTest && !dryRun && key.source !== "none"
      ? ["Run `nextly ai test` to test the key and each role's model."]
      : []),
    "Check AI anytime with `nextly ai status`.",
  ];
  return {
    target: "local",
    dryRun,
    package: { added: false, plan: null },
    provider: { id: provider.id, kind: provider.kind },
    key,
    roles,
    budget: { offered: true, ...budget },
    test,
    addToConfig: null,
    nextSteps,
  };
}

/**
 * Where the config names no provider yet (the AI plugin added without one):
 * the kind to name, from the flag or asked, and the lines that name it, in
 * the plugin's own words, to add by hand. Setup writes no config, so it
 * stops here with 2: the lines are what to fix.
 */
async function providerToName(
  settings: AISettingsSummary,
  options: AISetupOptions,
  asker: SetupAsker,
  dryRun: boolean
): Promise<AISetupReport> {
  const kind = await kindToName(settings, options, asker);
  return {
    target: "local",
    dryRun,
    package: { added: false, plan: null },
    provider: { id: kind.kind, kind: kind.kind },
    key: { variable: null, source: "none", file: null, change: null },
    roles: [],
    budget: { offered: true, siteUsd: null, change: "none" },
    test: null,
    addToConfig: [...kind.configLines],
    nextSteps: [
      `Name the provider in nextly.config.ts: add the lines below, the entry in place of ai() in defineConfig's plugins list (${kind.kind}).`,
      kind.keyOnly
        ? "Then run `nextly ai setup` again for the key, the models and a budget."
        : "Fill in its address or account, then run `nextly ai setup` again for the key, the models and a budget.",
    ],
  };
}

/**
 * The first half, where the project has no AI package: the provider, the
 * add's plan shown, then, once approved, the add applied in a process of its
 * own and the rest of setup in another. A dry run shows the plan and stops.
 */
async function addThenSetUp(
  options: AISetupOptions,
  deps: SetupDeps
): Promise<RunOutcome<AISetupReport>> {
  refuseMissingAddAnswers(options, deps.asker);
  // The provider, where one is given, as the plugin's install option.
  const asked = options.provider?.trim() || undefined;
  const { option, plan } = await planTheAdd(deps, asked);
  const pkg = await plannedPackage(plan);
  // Already in the config, the add would change nothing and the run after it
  // would find what this one found: stopped here, plainly.
  if (alreadyAdded(plan)) throw aiSetupPluginNotFound(pkg);
  for (const line of await planLines(plan)) deps.asker.say(line);
  if (options.dryRun === true) {
    return { exitCode: 0, result: addPlannedReport(pkg, plan, asked, options) };
  }
  const apply =
    options.yes === true ||
    (await deps.asker.confirm(`Add ${pkg} as planned?`));
  if (!apply) {
    deps.asker.say("Nothing was changed.");
    return { exitCode: 0, result: addDeclinedReport(pkg, plan) };
  }
  // Read now, before the add's process starts, which shares no input.
  const key =
    options.keyStdin === true
      ? deps.readStdin().replace(/\r?\n$/, "")
      : undefined;
  await applyTheAdd(deps, option);
  deps.asker.say(`${pkg} is added.`);
  // The rest in a process of its own, which loads the plugin just added: it
  // names the provider in the config's words where the config names none.
  return afterTheAdd(await deps.continueAfterAdd(asked, key), plan);
}

/**
 * Every answer the add and the rest need, before anything is changed, where nothing can be
 * asked: the plan's yes (`--yes`, which also takes the proposed models), and the provider, which
 * the run after the add can't ask for either. A dry run needs neither.
 */
function refuseMissingAddAnswers(
  options: AISetupOptions,
  asker: SetupAsker
): void {
  if (asker.canAsk || options.dryRun === true) return;
  if (options.yes !== true) {
    throw aiSetupAnswerNeeded(
      `whether to add ${THE_AI_PLUGIN} as its plan says`,
      "--yes to apply the plan (see it first with --dry-run)"
    );
  }
  if ((options.provider?.trim() ?? "") === "") {
    throw aiSetupAnswerNeeded(
      "which AI provider to use",
      "--provider <kind> (such as openai)"
    );
  }
}

/**
 * The add's plan, with the provider as the plugin's install option where one is given; a plugin
 * that takes no such option refuses it, and is planned without it, the provider then named in the
 * config by hand. Answers the option the plan took, and the plan; a failed plan is refused.
 */
async function planTheAdd(
  deps: SetupDeps,
  asked: string | undefined
): Promise<{ option: string | undefined; plan: unknown }> {
  let option = asked;
  let planned = await deps.planAdd(option);
  if (option !== undefined && refusedTheOption(planned)) {
    option = undefined;
    planned = await deps.planAdd(undefined);
  }
  if (planned.exitCode !== 0 || planned.result === undefined) {
    throw addProblem(planned.problem, planned.exitCode);
  }
  return { option, plan: planned.result };
}

/**
 * The add applied with the option its plan took; refused at the apply, which put every file
 * back, it is applied without it. A failed add is refused.
 */
async function applyTheAdd(
  deps: SetupDeps,
  option: string | undefined
): Promise<void> {
  let applied = await deps.applyAdd(option);
  if (option !== undefined && refusedTheOption(applied)) {
    applied = await deps.applyAdd(undefined);
  }
  if (applied.exitCode !== 0)
    throw addProblem(applied.problem, applied.exitCode);
}

/** A report that sets up nothing past the add: its plan, and what comes next. */
function addOnlyReport(
  plan: unknown,
  over: Pick<AISetupReport, "dryRun" | "provider" | "budget" | "nextSteps">
): AISetupReport {
  // In the report's own field order, as every other report has it.
  return {
    target: "local",
    dryRun: over.dryRun,
    package: { added: false, plan },
    provider: over.provider,
    key: { variable: null, source: "none", file: null, change: null },
    roles: [],
    budget: over.budget,
    test: null,
    addToConfig: null,
    nextSteps: over.nextSteps,
  };
}

/** A dry run's report where the plugin is still to be added: the add's plan, and what follows. */
function addPlannedReport(
  pkg: string,
  plan: unknown,
  asked: string | undefined,
  options: AISetupOptions
): AISetupReport {
  return addOnlyReport(plan, {
    dryRun: true,
    provider: asked === undefined ? null : { id: asked, kind: asked },
    budget: {
      offered: true,
      siteUsd: budgetFromFlag(options.budget) ?? null,
      change: "none",
    },
    nextSteps: [
      `Once ${pkg} is added, setup names the provider (or gives the config lines to add where the plugin takes no provider option), reads its key, proposes a model for each role and offers a monthly site budget.`,
    ],
  });
}

/** The report where the person declined the add: nothing changed. */
function addDeclinedReport(pkg: string, plan: unknown): AISetupReport {
  return addOnlyReport(plan, {
    dryRun: false,
    provider: null,
    budget: { offered: true, siteUsd: null, change: "none" },
    nextSteps: [`Run \`nextly ai setup\` again to add ${pkg}.`],
  });
}

/**
 * The run after the add as this run's outcome: its report, marked as having added the plugin;
 * or, where it wrote to the terminal itself, its exit code, with its problem where it failed.
 */
function afterTheAdd(
  rest: Awaited<ReturnType<SetupDeps["continueAfterAdd"]>>,
  plan: unknown
): RunOutcome<AISetupReport> {
  if (rest.report !== null) {
    return {
      exitCode: rest.exitCode,
      result: { ...rest.report, package: { added: true, plan } },
    };
  }
  if (rest.problem !== undefined && rest.exitCode !== 0) {
    return {
      exitCode: rest.exitCode,
      result: null,
      errors: [addProblem(rest.problem, rest.exitCode)],
    };
  }
  return { exitCode: rest.exitCode, result: null, errors: [] };
}

/**
 * Whether the add refused the provider as an install option: the package
 * takes none by that name (or refused its value), which an AI plugin from
 * before its `provider` option does.
 */
function refusedTheOption(run: AddRun): boolean {
  return run.exitCode !== 0 && run.problem?.code === "PLUGIN_OPTION_INVALID";
}

/** Whether any check of `report` failed. */
function anyFailed(report: AIKeyTestReport | null): boolean {
  return report?.checks.some(check => check.result === "failed") ?? false;
}

/**
 * `nextly ai setup`'s run, from its options, over `deps`: its report and
 * exit code, or the error it ended with.
 */
/**
 * The checks every run makes before anything is read: a key given as an
 * argument is refused, naming the flag, never the value; and the flags are
 * read, so a bad one stops a run that has changed nothing.
 */
function checkFlags(options: AISetupOptions): void {
  if (options.key !== undefined) throw aiSetupKeyAsArgument("--key");
  if (options.apiKey !== undefined) throw aiSetupKeyAsArgument("--api-key");
  rolesFromFlags(options.role);
  budgetFromFlag(options.budget);
}

export async function runSetup(
  options: AISetupOptions,
  deps: SetupDeps
): Promise<RunOutcome<AISetupReport>> {
  checkFlags(options);
  if (deps.env[AI_LOCK_VARIABLE]?.trim().toLowerCase() === AI_LOCK_OFF) {
    throw aiSetupTurnedOff();
  }
  // The run after an add never adds again: a plugin it still can't find
  // (one from before `provides`, or one turned off) stops it, plainly.
  const afterAdd = deps.env[AFTER_ADD_VARIABLE] === "1";
  const add = () => {
    if (afterAdd) throw aiSetupPluginNotFound(THE_AI_PLUGIN);
    return addThenSetUp(options, deps);
  };
  // No installed package provides AI: it is added, with no site started.
  if (!(await deps.aiPluginInstalled())) return add();
  const report = await setUpOnSite(options, deps);
  // The site started, and no plugin provides AI: it is added first.
  if (report === "no-ai-plugin") return add();
  // 2: a failed check, or lines to add to the config before setup goes on.
  const refused = anyFailed(report.test) || report.addToConfig !== null;
  return { exitCode: refused ? 2 : 0, result: report };
}

// ─── A live site ────────────────────────────────────────────────────────────

/** What setup on a live site reaches, replaceable in a test. */
export interface LiveSetupDeps {
  readonly asker: SetupAsker;
  readonly env: Readonly<Record<string, string | undefined>>;
  readStdin(): string;
  readonly site: AILiveSite;
}

/** The answer a person gives for where a live site's key is kept. */
const ON_THE_SERVER = "On the server (recommended)";
const SAVED_HERE = "Saved in the site's AI settings, sealed";

/**
 * A live site's key: on the server, or saved in its AI settings through the
 * AI package's write-only key operation, read from standard input, the
 * operation's variable or a hidden prompt, never an argument. Saved only
 * where the site's config allows it; the site also refuses a save without
 * its secret, naming it.
 */
async function settleLiveKey(
  provider: AISettingsSummary["providers"][number],
  summary: AISettingsSummary,
  options: AISetupOptions,
  deps: LiveSetupDeps,
  held: string[]
): Promise<SettledKey> {
  const variable = provider.variable;
  const already = liveKeyInPlace(provider, deps.asker);
  if (already !== undefined || variable === null) {
    return kept(
      already ?? { variable, source: "not-needed", file: null, change: null }
    );
  }
  const none = kept({ variable, source: "none", file: null, change: null });
  if (!summary.storedKeys) return none;
  const key = await liveKeyGiven(provider, options, deps);
  if (key === undefined || key === "") return none;
  if (!KEY_SHAPE.test(key)) throw aiSetupKeyShape(variable);
  // A dry run sends no key: the plan would name the provider alone.
  if (options.dryRun === true) return none;
  // Sent only once every other answer is settled, so a run refused for one
  // sends nothing.
  return {
    key: { variable, source: "stored", file: null, change: "saved" },
    write: async () => {
      noteHeld(
        await deps.site.run(
          AI_SETTINGS_OPERATIONS.saveKey,
          { provider: provider.id, key } satisfies AISaveKeyInput,
          false
        ),
        held
      );
      return { variable, source: "stored", file: null, change: "saved" };
    },
  };
}

/**
 * The live site's key where it is already in place, said to the person: set on the server, or
 * saved in the site's AI settings; undefined where none is, or the kind needs none.
 */
function liveKeyInPlace(
  provider: AISettingsSummary["providers"][number],
  asker: SetupAsker
): AISetupReport["key"] | undefined {
  const variable = provider.variable;
  if (variable === null) return undefined;
  if (provider.key === "environment") {
    asker.say(`${variable} is set on the server.`);
    return { variable, source: "environment", file: null, change: null };
  }
  if (provider.key === "stored") {
    asker.say(`A key for ${provider.id} is saved in the site's AI settings.`);
    return { variable, source: "stored", file: null, change: null };
  }
  return undefined;
}

/**
 * The key given for a live site: standard input (never read on a dry run), the key input
 * variable, or, at a terminal, the hidden prompt where the person says it is to be saved here.
 */
async function liveKeyGiven(
  provider: AISettingsSummary["providers"][number],
  options: AISetupOptions,
  deps: LiveSetupDeps
): Promise<string | undefined> {
  if (options.keyStdin === true && options.dryRun !== true) {
    return deps.readStdin().replace(/\r?\n$/, "");
  }
  if ((deps.env[AI_KEY_INPUT_VARIABLE] ?? "") !== "") {
    return deps.env[AI_KEY_INPUT_VARIABLE];
  }
  if (!deps.asker.canAsk || options.dryRun === true) return undefined;
  const where = await deps.asker.select(
    `Where is the key for ${provider.id}?`,
    [ON_THE_SERVER, SAVED_HERE]
  );
  if (where !== SAVED_HERE) return undefined;
  return (
    await deps.asker.secret(`Paste your ${provider.kind} key (hidden)`)
  ).trim();
}

/** A run the site held for a person's approval, noted with where to approve it. */
function noteHeld(answer: SiteRunAnswer, held: string[]): void {
  if (answer.status === "held" && answer.approval !== undefined) {
    held.push(`Waiting for a person's approval: ${answer.approval.link}`);
  }
}

/**
 * Setup on a saved live site, through its command door: only the site's
 * stored AI settings change (the roles' models, the site budget, and a saved
 * key where the config allows one), each through the AI package's own
 * operation as the person this machine is signed in to the site as. Adding
 * the package and setting environment keys are done in code and in the
 * host, which it says; it runs no Test my key there.
 */
export async function setUpOnLiveSite(
  options: AISetupOptions,
  deps: LiveSetupDeps
): Promise<RunOutcome<AISetupReport>> {
  checkFlags(options);
  const site = deps.site;
  const dryRun = options.dryRun === true;
  deps.asker.say(site.line);
  if (!site.offers(AI_SETTINGS_OPERATIONS.show)) {
    throw aiSetupSiteHasNoAI(site.host, COMMAND.join(" "));
  }
  const summary = siteSummary(
    await site.run(AI_SETTINGS_OPERATIONS.show, {}, false)
  );
  const provider = await configuredProvider(summary, options, deps.asker);
  if (provider === undefined) {
    // Naming a provider is config work, then a deploy: the lines to add.
    const named = await providerToName(summary, options, deps.asker, dryRun);
    return {
      exitCode: 2,
      result: { ...named, target: "site", site: site.host },
    };
  }
  const held: string[] = [];
  const settledKey = await settleLiveKey(
    provider,
    summary,
    options,
    deps,
    held
  );
  const roles = await settleRoles(summary, provider, options, deps.asker);
  const budget = await settleBudget(summary, options, deps.asker);
  const changes = settingsChanges(roles, provider.id, budget);
  // Each change planned on the site first, which checks it as the real run
  // will: a refusal stops here, with no key sent and nothing changed.
  for (const change of changes) {
    await site.run(change.operation, change.input, true);
  }
  // Every answer settled and every change planned: only now is anything sent.
  const key = (await settledKey.write?.()) ?? settledKey.key;
  // A change held for a person's approval hasn't run: it is reported as
  // pending, never as set.
  const pending = new Set<SettingsChange>();
  if (!dryRun) {
    for (const change of changes) {
      const answer = await site.run(change.operation, change.input, false);
      if (answer.status === "held") pending.add(change);
      noteHeld(answer, held);
    }
  }
  const wasHeld = (operation: string, role?: string) =>
    [...pending].some(
      change =>
        change.operation === operation &&
        (role === undefined ||
          (change.input as { role?: string }).role === role)
    );
  const shownRoles = roles.map(role =>
    role.change === "set" && wasHeld(AI_SETTINGS_OPERATIONS.setRole, role.role)
      ? { ...role, change: "pending" as const }
      : role
  );
  const shownBudget =
    budget.change === "set" && wasHeld(AI_SETTINGS_OPERATIONS.setBudgets)
      ? { ...budget, change: "pending" as const }
      : budget;
  const variable = key.variable ?? "the provider's key variable";
  return {
    // 5: a change waits for a person's approval, as every run on a site says it.
    exitCode: held.length > 0 ? 5 : 0,
    result: {
      target: "site",
      site: site.host,
      dryRun,
      package: { added: false, plan: null },
      provider: { id: provider.id, kind: provider.kind },
      key,
      roles: shownRoles,
      budget: { offered: true, ...shownBudget },
      test: null,
      addToConfig: null,
      nextSteps: [
        ...held,
        `Adding ${THE_AI_PLUGIN} and setting provider keys are done in code and in your host: run \`nextly ai setup\` on your machine, deploy, and set ${variable} in the host's environment settings.`,
        `Test the keys in Settings › AI on ${site.host}.`,
      ],
    },
  };
}

// ─── Text ───────────────────────────────────────────────────────────────────

/** The lines a person reads for a report, made from the report alone: never a key. */
function setupLines(report: AISetupReport): string[] {
  const lines = [
    ...headLines(report),
    ...keyLines(report.key),
    ...roleLines(report),
    budgetLine(report.budget),
    ...(report.test?.checks ?? []).flatMap(checkLines),
    ...nextStepLines(report),
  ];
  return lines.map(printable);
}

/** The lines a report opens with: a dry run, the site, the plugin added, the provider. */
function headLines(report: AISetupReport): string[] {
  return [
    ...(report.dryRun ? ["Dry run: nothing was changed."] : []),
    ...(report.site === undefined ? [] : [`Site: ${report.site}`]),
    ...(report.package.added ? [`Added ${THE_AI_PLUGIN}.`] : []),
    ...(report.provider === null ? [] : [`Provider: ${report.provider.id}`]),
  ];
}

/** Where a key is, in words, by where it comes from; an env file's is worded apart. */
const KEY_WHERE: Readonly<
  Record<Exclude<AISetupReport["key"]["source"], "env-file">, string>
> = {
  environment: "from the environment",
  stored: "saved in the AI settings",
  none: "not set yet",
  "not-needed": "not set yet",
};

/** The key's line, for a kind that needs one: its variable and where it is. */
function keyLines(key: AISetupReport["key"]): string[] {
  if (key.variable === null) return [];
  const where =
    key.source !== "env-file"
      ? KEY_WHERE[key.source]
      : key.change === "unchanged"
        ? `already in ${key.file}`
        : `written to ${key.file}`;
  return [`Key: ${key.variable}, ${where}`];
}

/** What became of a role's model, in words; a set one "would be set" on a dry run. */
const ROLE_HOW: Readonly<Record<SetupRole["change"], string>> = {
  set: "set",
  pending: "waiting for approval",
  kept: "kept",
  config: "set in config",
  none: "",
};

/** The roles, one line each: the model, and what became of it. */
function roleLines(report: AISetupReport): string[] {
  if (report.roles.length === 0) return [];
  return [
    "Roles",
    ...report.roles.map(role => {
      const what =
        role.model === null
          ? "no model"
          : `${role.provider ?? ""} · ${role.model}`;
      const how =
        role.change === "set" && report.dryRun
          ? "would be set"
          : ROLE_HOW[role.change];
      return `  ${role.role.padEnd(10)} ${what}${how === "" ? "" : `  (${how})`}`;
    }),
  ];
}

/** What became of the budget, in words, after its amount. */
const BUDGET_HOW: Readonly<Record<AISetupReport["budget"]["change"], string>> =
  {
    set: "",
    pending: " (waiting for approval)",
    kept: " (kept)",
    none: "",
  };

/** The site budget's line. */
function budgetLine(budget: AISetupReport["budget"]): string {
  const amount =
    budget.siteUsd === null ? "none" : `$${budget.siteUsd} a month`;
  return `Site budget: ${amount}${BUDGET_HOW[budget.change]}`;
}

/** The mark a check's result is shown with; any other result is shown as "-". */
const CHECK_MARK: Readonly<Record<string, string>> = {
  passed: "✓",
  failed: "✗",
};

/** One check of Test my key: its mark, what it checked and its message; a failure's code and docs. */
function checkLines(check: AIKeyTestReport["checks"][number]): string[] {
  const subject =
    check.kind === "provider"
      ? `${check.provider} key`
      : `${check.role ?? ""}${check.fallback ? " (fallback)" : ""} · ${check.provider} · ${check.model ?? ""}`;
  const lines = [
    `${CHECK_MARK[check.result] ?? "-"} ${subject}: ${check.message}`,
  ];
  if (check.result === "failed" && check.code !== null) {
    lines.push(
      `  ${check.code}${check.docs === null ? "" : ` · ${check.docs}`}`
    );
  }
  return lines;
}

/** The next steps; the config step first, with its lines right under it. */
function nextStepLines(report: AISetupReport): string[] {
  const [first, ...rest] = report.nextSteps;
  if (report.addToConfig === null || first === undefined) {
    return [...report.nextSteps];
  }
  return [first, ...report.addToConfig.map(line => `  ${line}`), ...rest];
}

// ─── The command ────────────────────────────────────────────────────────────

/**
 * Runs setup with `run` and lays it out in `mode`, answering the exit code
 * to end with.
 */
export function runAISetupCommand(args: {
  mode: OutputMode;
  logger: Logger;
  run: () => Promise<RunOutcome<AISetupReport>>;
}): Promise<number> {
  return runRendered<AISetupReport>({
    operation: OPERATION,
    command: COMMAND,
    mode: args.mode,
    run: async () => {
      try {
        return await args.run();
      } catch (error) {
        return {
          exitCode: aiSetupExitStatus(error),
          result: null,
          errors: [error],
        };
      }
    },
    renderText: outcome => {
      if (outcome.result !== null) {
        for (const line of setupLines(outcome.result)) args.logger.info(line);
        return;
      }
      for (const error of outcome.errors ?? [])
        printCliError(args.logger, error);
    },
  });
}

/** The codes that refuse until something named is fixed: exit 2. */
const REFUSALS: ReadonlySet<string> = new Set([
  "AI_SETUP_KEY_AS_ARGUMENT",
  "AI_SETUP_ANSWER_NEEDED",
  "AI_SETUP_KEY_SHAPE",
  "AI_SETUP_FLAG_INVALID",
  "AI_SETUP_ENV_FILE_UNSAFE",
  "AI_SETUP_ENV_VALUE_DIFFERS",
  "AI_SETUP_PROVIDER_NEEDS_CONFIG",
  "AI_SETUP_SITE_HAS_NO_AI",
]);

/** The exit code a run that ended with `error` ends with. */
function aiSetupExitStatus(error: unknown): 1 | 2 {
  if (error instanceof CliError && REFUSALS.has(error.code)) return 2;
  return aiRefusalExitStatus(error);
}

/** The CLI's own prompts, at the terminal, or none where nothing may be asked. */
async function terminalAsker(
  mode: OutputMode,
  logger: Logger
): Promise<SetupAsker> {
  const { canPrompt } = await import("../../domains/schema/migrate/can-prompt");
  const canAsk =
    mode === "text" && canPrompt() && (await agentIn(process.env)) === null;
  const clack = await import("@clack/prompts");
  const { answered } = await import("../utils/prompt-cancelled");
  return {
    canAsk,
    select: async (message, choices) =>
      answered(
        await clack.select({
          message,
          options: choices.map(value => ({ value, label: value })),
        })
      ),
    confirm: async message => answered(await clack.confirm({ message })),
    // Masked: nothing typed is shown.
    secret: async message => answered(await clack.password({ message })),
    text: async (message, initial) =>
      answered(
        await clack.text({
          message,
          ...(initial === undefined ? {} : { initialValue: initial }),
        })
      ),
    say: line => {
      if (mode === "text") logger.info(printable(line));
    },
  };
}

/**
 * Whether a dependency of the project in `root` is installed with a plugin
 * manifest that says it provides `capability`, read as `nextly plugins add`
 * reads an installed package's manifest: nothing of it runs.
 */
export async function installedProviderOf(
  root: string,
  capability: string
): Promise<boolean> {
  const [{ findInstalledPackage }, { readPluginPackageDeclaration }] =
    await Promise.all([
      import("./plugins-add/installed-package"),
      import("../../plugins/declaration/read"),
    ]);
  let manifest: {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  try {
    manifest = JSON.parse(
      readFileSync(resolve(root, "package.json"), "utf8")
    ) as typeof manifest;
  } catch {
    return false;
  }
  const names = Object.keys({
    ...manifest.dependencies,
    ...manifest.devDependencies,
  });
  for (const name of names) {
    const installed = await findInstalledPackage(root, name);
    if (installed === undefined) continue;
    const reading = readPluginPackageDeclaration(installed.manifest);
    if (
      reading.kind === "declared" &&
      (reading.declaration.provides ?? []).includes(capability)
    ) {
      return true;
    }
  }
  return false;
}

/** The flags a run in its own process is given, as this run was. */
function forwardedFlags(
  options: AISetupOptions,
  context: CommandContext,
  asker: SetupAsker
): string[] {
  return [
    "--cwd",
    context.cwd,
    ...(context.options.config === undefined
      ? []
      : ["--config", context.options.config]),
    ...(options.role ?? []).flatMap(role => ["--role", role]),
    ...(typeof options.budget === "string" ? ["--budget", options.budget] : []),
    ...(options.budget === false ? ["--no-budget"] : []),
    ...(options.test === false ? ["--no-test"] : []),
    ...(options.yes === true ? ["--yes"] : []),
    // Asking nothing here means asking nothing there either.
    ...(asker.canAsk ? [] : ["--non-interactive"]),
  ];
}

/** What a real run reaches: this machine's project, prompts, processes and site. */
function realDeps(
  options: AISetupOptions,
  context: CommandContext,
  mode: OutputMode,
  asker: SetupAsker
): SetupDeps {
  const root = resolve(context.cwd);
  const own = async <R>(args: string[], input?: string) =>
    (await import("./plugins-update/own-process")).inItsOwnProcess<R>(
      args,
      true,
      input === undefined ? {} : { input }
    );
  const addArgs = (provider: string | undefined) => [
    "plugins",
    "add",
    AI_PLUGIN_TO_ADD,
    ...(provider === undefined ? [] : ["--option", `provider=${provider}`]),
    "--json",
    "--cwd",
    context.cwd,
    ...(context.options.config === undefined
      ? []
      : ["--config", context.options.config]),
  ];
  return {
    asker,
    env: process.env,
    readStdin: () => readFileSync(0, "utf8"),
    root,
    aiPluginInstalled: () => installedProviderOf(root, AI_CAPABILITY),
    planAdd: provider => own([...addArgs(provider), "--plan"]),
    applyAdd: provider => own([...addArgs(provider), "--yes"]),
    continueAfterAdd: async (provider, key) => {
      const args = [
        "ai",
        "setup",
        ...(provider === undefined ? [] : ["--provider", provider]),
        ...forwardedFlags(options, context, asker),
        ...(key === undefined ? [] : ["--key-stdin"]),
      ];
      const { inItsOwnProcess } = await import("./plugins-update/own-process");
      const afterAdd = afterAddEnvironment();
      if (mode === "text" && key === undefined) {
        // It shares the terminal, to ask there, and writes its own report.
        const run = await inItsOwnProcess<AISetupReport>(args, false, {
          env: afterAdd,
        });
        return { exitCode: run.exitCode, report: null, problem: undefined };
      }
      // Its document is read back, and written here as this run's own: as
      // text, or in this run's document. The key goes on its standard input,
      // which nothing else on the machine can see.
      const run = await inItsOwnProcess<AISetupReport>(
        [...args, "--json"],
        true,
        {
          env: afterAdd,
          ...(key === undefined ? {} : { input: `${key}\n` }),
        }
      );
      return {
        exitCode: run.exitCode,
        report: run.result ?? null,
        problem: run.problem,
      };
    },
    onSite: (dryRun, work) =>
      withLocalAISite(
        context,
        COMMAND,
        dryRun ? "plan-only" : "full",
        async local => {
          const [
            { siteOperationList },
            { getService },
            { localCaller },
            { localAndDeployApprovals },
            { LOCAL_SITE },
            { SITE_ACTIVITY_LOG },
            { readThisDatabaseEnvironment },
          ] = await Promise.all([
            import("../../api/command-door/site-actor"),
            import("../../di/service-access"),
            import("../../operations/run/local-door"),
            import("../../operations/run/approval"),
            import("../../operations/run/local-site"),
            import("../../operations/run/activity"),
            import("../../domains/environments/this-database"),
          ]);
          const here = await readThisDatabaseEnvironment(
            local.adapter,
            context.logger
          );
          const approval = localAndDeployApprovals({
            stamp: here.stampUnreadable ? "unreadable" : here.environment,
            productionDatabase: false,
          });
          const caller = localCaller(
            local.adapter,
            local.gate,
            local.loaded.config
          );
          return work({
            person: local.person.name,
            status: () =>
              local.nextly.ai.status({
                user: { id: local.person.userId },
                settings: true,
              }),
            run: async (operation, input, dryRunOnly) =>
              (await siteOperationList(getService("config"))).run(
                { operation, input, door: "local", caller, dryRun: dryRunOnly },
                { approval, site: LOCAL_SITE, activity: SITE_ACTIVITY_LOG }
              ),
            test: () =>
              testAsPerson(local.person, args => local.nextly.ai.test(args)),
          });
        }
      ),
    gitKeeps: file => gitKeepsIn(root, file),
    // The loader's own list, in its own order: one reading of precedence.
    envMode: () => environmentMode(),
    envFiles: () =>
      environmentFilesRead()
        .map(path => relative(root, path))
        .filter(name => !name.startsWith("..") && !isAbsolute(name)),
  };
}

/** The action of `nextly ai setup`, loaded when it runs. */
export async function aiSetupAction(
  options: AISetupOptions,
  cmd: Command
): Promise<void> {
  const context = createContext(cmd.optsWithGlobals());
  const mode = outputModeOf(options, process.env);
  const target = runTargetOf(cmd);
  const exitCode = await runAISetupCommand({
    mode,
    logger: context.logger,
    run: async () => {
      const asker = await terminalAsker(mode, context.logger);
      if (target.kind === "site") {
        // Refused before the site is reached: a key as an argument is never sent anywhere.
        checkFlags(options);
        return setUpOnLiveSite(options, {
          asker,
          env: process.env,
          readStdin: () => readFileSync(0, "utf8"),
          site: await reachAILiveSite(target.name, context.cwd),
        });
      }
      return runSetup(options, realDeps(options, context, mode, asker));
    },
  });
  await exitRun(exitCode);
}
