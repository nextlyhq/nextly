/**
 * `nextly ai setup`'s answers: its options, how it asks a person, and each
 * answer it settles from a flag, the summary the AI plugin gives, or a
 * question: the provider, each role's model and the site budget. Nothing
 * here writes or sends anything.
 *
 * **Runtime restriction:** CLI-only. Do NOT import from runtime code.
 *
 * @experimental
 * @module cli/commands/ai-setup-answers
 */
import {
  AI_MODEL_ROLES,
  type AIModelRole,
  type AISettingsSummary,
} from "../../domains/ai/ai-contract";
import {
  aiSetupAnswerNeeded,
  aiSetupFlagInvalid,
  aiSetupProviderNeedsConfig,
} from "../errors/areas/ai";

import { printable } from "./ai-status";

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
   * `set` by this run; `pending`, asked for by this run and waiting for a
   * person's approval on a live site; `kept`, saved before; `config`, set in the config,
   * which setup never changes; `none`, no model for it (the provider
   * proposes none).
   */
  readonly change: "set" | "pending" | "kept" | "config" | "none";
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

/** The kinds of provider the package offers, as `--provider` names them. */
function kindNames(settings: AISettingsSummary): string {
  return settings.kinds.map(kind => kind.kind).join("|");
}

/**
 * The kind of provider to name in the config, where it names none yet: the
 * flag, or the person's choice among the kinds the package offers.
 */
export async function kindToName(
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

/**
 * The provider among those the config names that setup sets up, or none
 * where the config names none yet.
 */
export async function configuredProvider(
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

/** A role's model the provider proposes, waiting for the person's yes. */
interface ProposedModel {
  readonly role: AIModelRole;
  model: string;
}

/**
 * One role as setup finds it, before any proposal is taken: set in the config, given by a
 * `--role` flag, kept as saved, left with none where the provider proposes none, or a proposal.
 */
function roleBeforeProposals(
  role: AIModelRole,
  settings: AISettingsSummary,
  provider: AISettingsSummary["providers"][number],
  asked: string | undefined
): SetupRole | ProposedModel {
  const now = settings.roles[role];
  if (now?.setIn === "config") {
    return { role, provider: now.provider, model: now.model, change: "config" };
  }
  if (asked !== undefined) {
    return { role, provider: provider.id, model: asked, change: "set" };
  }
  if (now !== null) {
    return { role, provider: now.provider, model: now.model, change: "kept" };
  }
  const model = provider.proposed[role];
  if (model === undefined) {
    return { role, provider: null, model: null, change: "none" };
  }
  return { role, model };
}

/** Whether `settled` is a proposal still to be taken, not a settled role. */
function isProposal(
  settled: SetupRole | ProposedModel
): settled is ProposedModel {
  return !("change" in settled);
}

/**
 * Takes the proposals: with `--yes` as they are; at a terminal, shown and confirmed, or each
 * typed in place of its proposal (Enter for none); with nothing to ask, refused naming the flags.
 */
async function takeProposals(
  proposed: ProposedModel[],
  providerId: string,
  options: AISetupOptions,
  asker: SetupAsker
): Promise<void> {
  if (options.yes === true) return;
  if (!asker.canAsk) {
    throw aiSetupAnswerNeeded(
      "whether to use the proposed models",
      "--yes to take them, or --role <role>=<model> for each role"
    );
  }
  asker.say(`Proposed models for ${providerId}:`);
  for (const each of proposed)
    asker.say(`  ${each.role.padEnd(10)} ${each.model}`);
  if (await asker.confirm("Use these models?")) return;
  for (const each of proposed) {
    each.model = (
      await asker.text(
        `Model for the ${each.role} role (Enter for none)`,
        each.model
      )
    ).trim();
  }
}

/** A taken proposal as a role: set, or none where the person left it empty. */
function proposalTaken(each: ProposedModel, providerId: string): SetupRole {
  return each.model === ""
    ? { role: each.role, provider: null, model: null, change: "none" }
    : {
        role: each.role,
        provider: providerId,
        model: each.model,
        change: "set",
      };
}

/** The roles setup would set, keep or leave, from the flags and the provider's proposals. */
export async function settleRoles(
  settings: AISettingsSummary,
  provider: AISettingsSummary["providers"][number],
  options: AISetupOptions,
  asker: SetupAsker
): Promise<SetupRole[]> {
  const flagged = rolesFromFlags(options.role);
  const found = AI_MODEL_ROLES.map(role =>
    roleBeforeProposals(role, settings, provider, flagged[role])
  );
  const proposed = found.filter(isProposal);
  if (proposed.length > 0) {
    await takeProposals(proposed, provider.id, options, asker);
  }
  // In the roles' own order, whatever order they were settled in.
  return found.map(each =>
    isProposal(each) ? proposalTaken(each, provider.id) : each
  );
}

/** The site budget: the flag, kept as set, asked, or none. */
export async function settleBudget(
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
