/**
 * What `nextly ai setup` prints of its report in text mode: what was added, the provider, the
 * key and where it is, each role's model, the budget, Test my key's checks and the next steps.
 * Kept apart from the command so the command's module stays within its size limit.
 *
 * @module cli/commands/ai-setup-lines
 */
import type { AIKeyTestReport } from "../../domains/ai/ai-contract";

import type { AISetupReport } from "./ai-setup";
import type { SetupRole } from "./ai-setup-answers";
import { printable } from "./ai-status";

/** The AI plugin, in what a person reads, where the add's plan names no package. */
export const THE_AI_PLUGIN = "the AI plugin";

/** The lines a person reads for a report, made from the report alone: never a key. */
export function setupLines(report: AISetupReport): string[] {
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
