/**
 * `nextly ai setup`: adds AI to the project on this machine in one command.
 *
 * In order, each step skipped where it is already done, so running it again
 * asks only what is still open and changes nothing that is set:
 *
 * 1. `@nextlyhq/plugin-ai`, where the project doesn't have it: the provider
 *    is asked (`--provider`), `nextly plugins add`'s own plan is shown, and
 *    once approved (`--yes`) the add applies it, putting every file back if
 *    any step fails. Setup writes no second installer: it runs the add in a
 *    process of its own, then runs the rest of setup in another, which loads
 *    the package the add installed.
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
  AI_MODEL_ROLES,
  AI_SETTINGS_OPERATIONS,
  type AIKeyTestReport,
  type AISaveKeyInput,
  type AISetBudgetsInput,
  type AISetRoleInput,
  type AIModelRole,
  type AISettingsSummary,
  type AIStatus,
} from "../../domains/ai/ai-contract";
import { NextlyError } from "../../errors/nextly-error";
import type { OperationRunOutcome } from "../../operations/run/request";
import { createContext, type CommandContext } from "../context";
import type { SiteRunAnswer } from "../door-client/site-run";
import { runTargetOf } from "../door-client/target";
import { environmentFilesRead } from "../environment";
import { CliError, printCliError } from "../errors";
import {
  aiSetupAnswerNeeded,
  aiSetupFlagInvalid,
  aiSetupKeyAsArgument,
  aiSetupKeyShape,
  aiSetupProviderNeedsConfig,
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

/** The AI plugin, in what a person reads, where the add's plan names no package. */
const THE_AI_PLUGIN = "the AI plugin";

/**
 * What a key may be, as an environment file holds it safely on one line:
 * the characters every provider's keys use, nothing an env file would read
 * as a quote, a comment, a variable or a second line.
 */
const KEY_SHAPE = /^[A-Za-z0-9._~+/=:-]{8,1000}$/;

/** The options `nextly ai setup` takes. */
export interface AISetupOptions {
  readonly provider?: string;
  /** `<role>=<model>`, once for each role given. */
  readonly role?: readonly string[];
  /** `--budget <usd>`, or false for `--no-budget`. */
  readonly budget?: string | false;
  readonly keyStdin?: boolean;
  /** Commander's `--no-test`: false when given. */
  readonly test?: boolean;
  readonly yes?: boolean;
  readonly dryRun?: boolean;
  readonly json?: boolean;
  /** Declared only to be refused: a key is never an argument. */
  readonly key?: string;
  readonly apiKey?: string;
}

/** How a role came out of setup. */
export interface SetupRole {
  readonly role: AIModelRole;
  readonly provider: string | null;
  readonly model: string | null;
  /**
   * `set` by this run; `kept`, saved before; `config`, set in the config,
   * which setup never changes; `none`, no model for it (the provider
   * proposes none).
   */
  readonly change: "set" | "kept" | "config" | "none";
}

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
    readonly change: "set" | "kept" | "none";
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

/**
 * How setup asks a person: the CLI's prompts at a terminal, or a script in
 * a test. `canAsk` false means nothing is asked and every answer needs its
 * flag.
 */
export interface SetupAsker {
  readonly canAsk: boolean;
  select(question: string, choices: readonly string[]): Promise<string>;
  confirm(question: string): Promise<boolean>;
  /** A hidden answer: nothing typed is shown. */
  secret(question: string): Promise<string>;
  text(question: string, initial?: string): Promise<string>;
  /** A line for the person, on the terminal; nothing under `--json`. */
  say(line: string): void;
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
}

// ─── Answers from flags ─────────────────────────────────────────────────────

/** `--role <role>=<model>`, each read and checked, by role. */
export function rolesFromFlags(
  given: readonly string[] = []
): Partial<Record<AIModelRole, string>> {
  const roles: Partial<Record<AIModelRole, string>> = {};
  for (const each of given) {
    const at = each.indexOf("=");
    const role = at < 0 ? each : each.slice(0, at);
    const model = at < 0 ? "" : each.slice(at + 1).trim();
    const known = AI_MODEL_ROLES.find(name => name === role.trim());
    if (known === undefined || model === "" || model.length > 200) {
      throw aiSetupFlagInvalid(
        "--role",
        `<role>=<model>, with a role of ${AI_MODEL_ROLES.join(", ")}`
      );
    }
    roles[known] = model;
  }
  return roles;
}

/** `--budget <usd>`: a whole or decimal dollar amount, 0 or more. */
export function budgetFromFlag(
  given: string | false | undefined
): string | undefined {
  if (given === undefined || given === false) return undefined;
  const text = given.trim();
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) {
    throw aiSetupFlagInvalid(
      "--budget",
      "a dollar amount, such as 20 or 12.50: the monthly site budget in US dollars of estimated cost"
    );
  }
  return text;
}

/** The add's problem as this command's own error, its code kept where it is one of the CLI's. */
function addProblem(problem: AddRun["problem"], exitCode: number): CliError {
  const named = problem?.code ?? "";
  const code: CliErrorCode = Object.hasOwn(CLI_ERROR_CODES, named)
    ? (named as CliErrorCode)
    : "PLUGIN_ADD_FAILED";
  return new CliError(code, {
    what: printable(
      problem?.message ??
        `\`nextly plugins add ${AI_PLUGIN_TO_ADD}\` ended with ${exitCode} and said nothing.`
    ),
    why: printable(problem?.cause ?? "Every file it changed was put back."),
    next: printable(
      problem?.next ??
        `Run \`nextly plugins add ${AI_PLUGIN_TO_ADD}\` yourself to see why, then \`nextly ai setup\` again.`
    ),
  });
}

/** The package the add's plan names, or "the AI plugin" where it can't be read. */
async function plannedPackage(plan: unknown): Promise<string> {
  const { PLUGIN_ADD_PLAN_SCHEMA } = await import("./plugins-add/plan");
  const parsed = PLUGIN_ADD_PLAN_SCHEMA.safeParse(plan);
  return parsed.success ? parsed.data.plugin.package : THE_AI_PLUGIN;
}

/** The kinds of provider the package offers, as `--provider` names them. */
function kindNames(settings: AISettingsSummary): string {
  return settings.kinds.map(kind => kind.kind).join("|");
}

/**
 * The kind of provider to name in the config, where it names none yet: the
 * flag, or the person's choice among the kinds the package offers.
 */
async function kindToName(
  settings: AISettingsSummary,
  options: AISetupOptions,
  asker: SetupAsker
): Promise<AISettingsSummary["kinds"][number]> {
  let asked = options.provider?.trim();
  if (asked === undefined || asked === "") {
    if (!asker.canAsk) {
      throw aiSetupAnswerNeeded(
        "which AI provider to use",
        `--provider <${kindNames(settings)}>`
      );
    }
    asked = await asker.select(
      "Which AI provider?",
      settings.kinds.map(kind => kind.kind)
    );
  }
  const found = settings.kinds.find(kind => kind.kind === asked);
  if (found === undefined) {
    throw aiSetupAnswerNeeded(
      "which AI provider to use",
      `--provider with one of ${kindNames(settings)}`
    );
  }
  return found;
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

/**
 * The provider among those the config names that setup sets up, or none
 * where the config names none yet.
 */
async function configuredProvider(
  settings: AISettingsSummary,
  options: AISetupOptions,
  asker: SetupAsker
): Promise<AISettingsSummary["providers"][number] | undefined> {
  const providers = settings.providers;
  const [first] = providers;
  if (first === undefined) return undefined;
  const asked = options.provider?.trim();
  if (asked !== undefined && asked !== "") {
    // A provider's own ID first; a kind only where no ID is it, and only
    // where one provider alone is of that kind.
    const byId = providers.find(p => p.id === asked);
    if (byId !== undefined) return byId;
    const byKind = providers.filter(p => p.kind === asked);
    if (byKind.length > 1) {
      throw aiSetupAnswerNeeded(
        `which of the ${printable(asked).slice(0, 40)} providers to set up`,
        `--provider with one of their IDs: ${byKind.map(p => p.id).join(", ")}`
      );
    }
    const [found] = byKind;
    if (found !== undefined) return found;
    // The package's own lines for the kind asked, where it offers one.
    const kind = settings.kinds.find(each => each.kind === asked);
    throw aiSetupProviderNeedsConfig(
      `nextly.config.ts doesn't name "${printable(asked).slice(0, 40)}": adding a provider is done in the config.`,
      kind?.configLines ?? [
        `Name one of the kinds the AI plugin offers: ${kindNames(settings).replaceAll("|", ", ")}.`,
      ]
    );
  }
  if (providers.length === 1) return first;
  if (!asker.canAsk) {
    throw aiSetupAnswerNeeded(
      "which of the configured providers to set up",
      `--provider <${providers.map(p => p.id).join("|")}>`
    );
  }
  const id = await asker.select(
    "Which provider's key and models?",
    providers.map(p => p.id)
  );
  return providers.find(p => p.id === id) ?? first;
}

/** The key for `provider`: from the environment, kept as saved, from stdin or the hidden prompt, or none. */
async function settleKey(
  provider: AISettingsSummary["providers"][number],
  options: AISetupOptions,
  deps: SetupDeps
): Promise<SettledKey> {
  const variable = provider.variable;
  if (variable === null) {
    return kept({ variable, source: "not-needed", file: null, change: null });
  }
  const fromEnv = deps.env[variable];
  if (
    provider.key === "environment" ||
    (fromEnv !== undefined && fromEnv !== "")
  ) {
    deps.asker.say(`Using ${variable} from the environment.`);
    return kept({ variable, source: "environment", file: null, change: null });
  }
  if (provider.key === "stored") {
    deps.asker.say(`A key for ${provider.id} is saved in the AI settings.`);
    return kept({ variable, source: "stored", file: null, change: null });
  }
  if (options.dryRun === true) {
    return kept({
      variable,
      source: "none",
      file: localEnvFile(deps.root),
      change: null,
    });
  }
  let key: string | undefined;
  if (options.keyStdin === true) {
    key = deps.readStdin().replace(/\r?\n$/, "");
  }
  if (key === undefined && deps.asker.canAsk) {
    key = (
      await deps.asker.secret(
        `Paste your ${provider.kind} key for ${variable} (hidden; Enter to skip)`
      )
    ).trim();
  }
  if (key === undefined || key === "") {
    return kept({ variable, source: "none", file: null, change: null });
  }
  if (!KEY_SHAPE.test(key)) throw aiSetupKeyShape(variable);
  const given = key;
  // Written only once every other answer is settled, so a run refused for
  // one writes nothing.
  return {
    key: { variable, source: "env-file", file: null, change: null },
    write: () => {
      const written = writeKeyLine(
        deps.root,
        variable,
        given,
        file => deps.gitKeeps(file),
        undefined,
        deps.envFiles()
      );
      // This process's environment too, so the site started here, and Test
      // my key, read the key just written, as the next start reads the file.
      deps.env[variable] = given;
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

/** The roles setup would set, keep or leave, from the flags and the provider's proposals. */
async function settleRoles(
  settings: AISettingsSummary,
  provider: AISettingsSummary["providers"][number],
  options: AISetupOptions,
  asker: SetupAsker
): Promise<SetupRole[]> {
  const flagged = rolesFromFlags(options.role);
  const roles: SetupRole[] = [];
  const proposed: { role: AIModelRole; model: string }[] = [];
  for (const role of AI_MODEL_ROLES) {
    const now = settings.roles[role];
    if (now?.setIn === "config") {
      roles.push({
        role,
        provider: now.provider,
        model: now.model,
        change: "config",
      });
      continue;
    }
    const asked = flagged[role];
    if (asked !== undefined) {
      roles.push({ role, provider: provider.id, model: asked, change: "set" });
      continue;
    }
    if (now !== null) {
      roles.push({
        role,
        provider: now.provider,
        model: now.model,
        change: "kept",
      });
      continue;
    }
    const model = provider.proposed[role];
    if (model === undefined) {
      roles.push({ role, provider: null, model: null, change: "none" });
      continue;
    }
    proposed.push({ role, model });
  }
  if (proposed.length > 0) {
    let accept = options.yes === true;
    if (!accept && asker.canAsk) {
      asker.say(`Proposed models for ${provider.id}:`);
      for (const each of proposed)
        asker.say(`  ${each.role.padEnd(10)} ${each.model}`);
      accept = await asker.confirm("Use these models?");
      if (!accept) {
        for (const each of proposed) {
          const typed = (
            await asker.text(
              `Model for the ${each.role} role (Enter for none)`,
              each.model
            )
          ).trim();
          each.model = typed;
        }
        accept = true;
      }
    } else if (!accept) {
      throw aiSetupAnswerNeeded(
        "whether to use the proposed models",
        "--yes to take them, or --role <role>=<model> for each role"
      );
    }
    for (const each of proposed) {
      roles.push(
        each.model === ""
          ? { role: each.role, provider: null, model: null, change: "none" }
          : {
              role: each.role,
              provider: provider.id,
              model: each.model,
              change: "set",
            }
      );
    }
  }
  // In the roles' own order, whatever order they were settled in.
  return AI_MODEL_ROLES.flatMap(role =>
    roles.filter(each => each.role === role)
  );
}

/** The site budget: the flag, kept as set, asked, or none. */
async function settleBudget(
  settings: AISettingsSummary,
  options: AISetupOptions,
  asker: SetupAsker
): Promise<{ siteUsd: string | null; change: "set" | "kept" | "none" }> {
  const flagged = budgetFromFlag(options.budget);
  if (flagged !== undefined) return { siteUsd: flagged, change: "set" };
  const site = settings.budgets.find(budget => budget.scope === "site");
  if (site !== undefined) {
    return {
      siteUsd: (site.limitMicroUsd / 1_000_000).toFixed(2),
      change: "kept",
    };
  }
  if (options.budget === false || !asker.canAsk) {
    return { siteUsd: null, change: "none" };
  }
  for (;;) {
    const typed = (
      await asker.text(
        "Monthly site budget in US dollars of estimated cost (Enter for none; none is set by default)"
      )
    ).trim();
    if (typed === "" || typed === "none")
      return { siteUsd: null, change: "none" };
    try {
      return { siteUsd: budgetFromFlag(typed) ?? null, change: "set" };
    } catch {
      asker.say(
        "Give a dollar amount, such as 20 or 12.50, or press Enter for none."
      );
    }
  }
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
  return deps.onSite(dryRun, async site => {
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
    // Every answer settled: only now is anything written.
    const key = (await settledKey.write?.()) ?? settledKey.key;
    for (const role of roles) {
      if (role.change !== "set" || role.model === null) continue;
      settled(
        await site.run(
          AI_SETTINGS_OPERATIONS.setRole,
          {
            role: role.role,
            provider: provider.id,
            model: role.model,
          } satisfies AISetRoleInput,
          dryRun
        )
      );
    }
    if (budget.change === "set" && budget.siteUsd !== null) {
      settled(
        await site.run(
          AI_SETTINGS_OPERATIONS.setBudgets,
          { siteUsd: budget.siteUsd } satisfies AISetBudgetsInput,
          dryRun
        )
      );
    }
    const runTest = !dryRun && options.test !== false && key.source !== "none";
    const test = runTest ? await site.test() : null;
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
  });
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
  // Every answer the rest needs, before anything is changed: with no one to
  // ask, the plan needs --yes, which also takes the proposed models.
  if (!deps.asker.canAsk && options.yes !== true && options.dryRun !== true) {
    throw aiSetupAnswerNeeded(
      `whether to add ${THE_AI_PLUGIN} as its plan says`,
      "--yes to apply the plan (see it first with --dry-run)"
    );
  }
  // The provider, where one is given, as the plugin's install option; a
  // plugin that takes no such option refuses it, and is added without it,
  // the provider then named in the config by hand.
  const asked = options.provider?.trim() || undefined;
  let option = asked;
  let planned = await deps.planAdd(option);
  if (option !== undefined && refusedTheOption(planned)) {
    option = undefined;
    planned = await deps.planAdd(undefined);
  }
  if (planned.exitCode !== 0 || planned.result === undefined) {
    throw addProblem(planned.problem, planned.exitCode);
  }
  const pkg = await plannedPackage(planned.result);
  for (const line of await planLines(planned.result)) deps.asker.say(line);
  if (options.dryRun === true) {
    return {
      exitCode: 0,
      result: {
        target: "local",
        dryRun: true,
        package: { added: false, plan: planned.result },
        provider: asked === undefined ? null : { id: asked, kind: asked },
        key: { variable: null, source: "none", file: null, change: null },
        roles: [],
        budget: {
          offered: true,
          siteUsd: budgetFromFlag(options.budget) ?? null,
          change: "none",
        },
        test: null,
        addToConfig: null,
        nextSteps: [
          `Once ${pkg} is added, setup names the provider (or gives the config lines to add where the plugin takes no provider option), reads its key, proposes a model for each role and offers a monthly site budget.`,
        ],
      },
    };
  }
  const apply =
    options.yes === true ||
    (await deps.asker.confirm(`Add ${pkg} as planned?`));
  if (!apply) {
    deps.asker.say("Nothing was changed.");
    return {
      exitCode: 0,
      result: {
        target: "local",
        dryRun: false,
        package: { added: false, plan: planned.result },
        provider: null,
        key: { variable: null, source: "none", file: null, change: null },
        roles: [],
        budget: { offered: true, siteUsd: null, change: "none" },
        test: null,
        addToConfig: null,
        nextSteps: [`Run \`nextly ai setup\` again to add ${pkg}.`],
      },
    };
  }
  // Read now, before the add's process starts, which shares no input.
  const key =
    options.keyStdin === true
      ? deps.readStdin().replace(/\r?\n$/, "")
      : undefined;
  let applied = await deps.applyAdd(option);
  if (option !== undefined && refusedTheOption(applied)) {
    // Refused at the apply, which put every file back: added without it.
    applied = await deps.applyAdd(undefined);
  }
  if (applied.exitCode !== 0)
    throw addProblem(applied.problem, applied.exitCode);
  deps.asker.say(`${pkg} is added.`);
  // The rest in a process of its own, which loads the plugin just added: it
  // names the provider in the config's words where the config names none.
  const rest = await deps.continueAfterAdd(asked, key);
  if (rest.report === null) {
    if (rest.problem !== undefined && rest.exitCode !== 0) {
      return {
        exitCode: rest.exitCode,
        result: null,
        errors: [addProblem(rest.problem, rest.exitCode)],
      };
    }
    // The rest wrote to the terminal itself; its code is the run's.
    return { exitCode: rest.exitCode, result: null, errors: [] };
  }
  return {
    exitCode: rest.exitCode,
    result: { ...rest.report, package: { added: true, plan: planned.result } },
  };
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
  const report = await setUpOnSite(options, deps);
  // The site started, and no plugin provides AI: it is added first.
  if (report === "no-ai-plugin") return addThenSetUp(options, deps);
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
  if (variable === null) {
    return kept({ variable, source: "not-needed", file: null, change: null });
  }
  if (provider.key === "environment") {
    deps.asker.say(`${variable} is set on the server.`);
    return kept({ variable, source: "environment", file: null, change: null });
  }
  if (provider.key === "stored") {
    deps.asker.say(
      `A key for ${provider.id} is saved in the site's AI settings.`
    );
    return kept({ variable, source: "stored", file: null, change: null });
  }
  const none = kept({ variable, source: "none", file: null, change: null });
  if (!summary.storedKeys) return none;
  let key: string | undefined;
  if (options.keyStdin === true && options.dryRun !== true) {
    key = deps.readStdin().replace(/\r?\n$/, "");
  } else if ((deps.env[AI_KEY_INPUT_VARIABLE] ?? "") !== "") {
    key = deps.env[AI_KEY_INPUT_VARIABLE];
  } else if (deps.asker.canAsk && options.dryRun !== true) {
    const where = await deps.asker.select(
      `Where is the key for ${provider.id}?`,
      [ON_THE_SERVER, SAVED_HERE]
    );
    if (where === SAVED_HERE) {
      key = (
        await deps.asker.secret(`Paste your ${provider.kind} key (hidden)`)
      ).trim();
    }
  }
  if (key === undefined || key === "") return none;
  if (!KEY_SHAPE.test(key)) throw aiSetupKeyShape(variable);
  if (options.dryRun === true) {
    // A dry run sends no key: the plan would name the provider alone.
    return none;
  }
  const given = key;
  // Sent only once every other answer is settled, so a run refused for one
  // sends nothing.
  return {
    key: { variable, source: "stored", file: null, change: "saved" },
    write: async () => {
      noteHeld(
        await deps.site.run(
          AI_SETTINGS_OPERATIONS.saveKey,
          { provider: provider.id, key: given } satisfies AISaveKeyInput,
          false
        ),
        held
      );
      return { variable, source: "stored", file: null, change: "saved" };
    },
  };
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
  // Every answer settled: only now is anything sent.
  const key = (await settledKey.write?.()) ?? settledKey.key;
  for (const role of roles) {
    if (role.change !== "set" || role.model === null) continue;
    noteHeld(
      await site.run(
        AI_SETTINGS_OPERATIONS.setRole,
        {
          role: role.role,
          provider: provider.id,
          model: role.model,
        } satisfies AISetRoleInput,
        dryRun
      ),
      held
    );
  }
  if (budget.change === "set" && budget.siteUsd !== null) {
    noteHeld(
      await site.run(
        AI_SETTINGS_OPERATIONS.setBudgets,
        { siteUsd: budget.siteUsd } satisfies AISetBudgetsInput,
        dryRun
      ),
      held
    );
  }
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
      roles,
      budget: { offered: true, ...budget },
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
export function setupLines(report: AISetupReport): string[] {
  const lines: string[] = [];
  if (report.dryRun) lines.push("Dry run: nothing was changed.");
  if (report.site !== undefined) lines.push(`Site: ${report.site}`);
  if (report.package.added) lines.push(`Added ${THE_AI_PLUGIN}.`);
  if (report.provider !== null) lines.push(`Provider: ${report.provider.id}`);
  const key = report.key;
  if (key.variable !== null) {
    const where =
      key.source === "environment"
        ? "from the environment"
        : key.source === "stored"
          ? "saved in the AI settings"
          : key.source === "env-file"
            ? key.change === "unchanged"
              ? `already in ${key.file}`
              : `written to ${key.file}`
            : "not set yet";
    lines.push(`Key: ${key.variable}, ${where}`);
  }
  if (report.roles.length > 0) {
    lines.push("Roles");
    for (const role of report.roles) {
      const what =
        role.model === null
          ? "no model"
          : `${role.provider ?? ""} · ${role.model}`;
      const how =
        role.change === "set"
          ? report.dryRun
            ? "would be set"
            : "set"
          : role.change === "kept"
            ? "kept"
            : role.change === "config"
              ? "set in config"
              : "";
      lines.push(
        `  ${role.role.padEnd(10)} ${what}${how === "" ? "" : `  (${how})`}`
      );
    }
  }
  lines.push(
    `Site budget: ${report.budget.siteUsd === null ? "none" : `$${report.budget.siteUsd} a month`}${report.budget.change === "kept" ? " (kept)" : ""}`
  );
  if (report.test !== null) {
    for (const check of report.test.checks) {
      const subject =
        check.kind === "provider"
          ? `${check.provider} key`
          : `${check.role ?? ""}${check.fallback ? " (fallback)" : ""} · ${check.provider} · ${check.model ?? ""}`;
      lines.push(
        `${check.result === "passed" ? "✓" : check.result === "failed" ? "✗" : "-"} ${subject}: ${check.message}`
      );
      if (check.result === "failed" && check.code !== null) {
        lines.push(
          `  ${check.code}${check.docs === null ? "" : ` · ${check.docs}`}`
        );
      }
    }
  }
  // The config step first, with its lines right under it.
  const [first, ...rest] = report.nextSteps;
  if (report.addToConfig !== null && first !== undefined) {
    lines.push(first, ...report.addToConfig.map(line => `  ${line}`), ...rest);
  } else {
    lines.push(...report.nextSteps);
  }
  return lines.map(printable);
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
export function aiSetupExitStatus(error: unknown): 1 | 2 {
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

/** The flags a run in its own process is given, as this run was. */
function forwardedFlags(
  options: AISetupOptions,
  context: CommandContext,
  asker: SetupAsker
): string[] {
  return [
    "--cwd",
    context.options.cwd,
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
  const root = resolve(context.options.cwd);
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
    context.options.cwd,
    ...(context.options.config === undefined
      ? []
      : ["--config", context.options.config]),
  ];
  return {
    asker,
    env: process.env,
    readStdin: () => readFileSync(0, "utf8"),
    root,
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
      if (mode === "text" && key === undefined) {
        // It shares the terminal, to ask there, and writes its own report.
        const run = await inItsOwnProcess<AISetupReport>(args, false);
        return { exitCode: run.exitCode, report: null, problem: undefined };
      }
      // Its document is read back, and written here as this run's own: as
      // text, or in this run's document. The key goes on its standard input,
      // which nothing else on the machine can see.
      const run = await inItsOwnProcess<AISetupReport>(
        [...args, "--json"],
        true,
        {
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
          site: await reachAILiveSite(target.name, context.options.cwd),
        });
      }
      return runSetup(options, realDeps(options, context, mode, asker));
    },
  });
  await exitRun(exitCode);
}
