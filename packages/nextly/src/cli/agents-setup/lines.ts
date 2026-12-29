/**
 * The words of `nextly agents setup`: the plan the one question shows (every file, and every entry
 * and rule Nextly adds, changes or takes out of it, tool by tool), what a file Nextly can't edit
 * needs by hand, and what the run did.
 *
 * @module cli/agents-setup/lines
 * @experimental
 */
import {
  entryArgs,
  jsonServerEntry,
  MCP_ENTRY_COMMAND,
  NEXTLY_SERVER,
  type EntryTarget,
} from "../agents/mcp-files/entry";
import type { EntryChange } from "../agents/mcp-files/file-edit";

import { claudeRules } from "./claude-settings";
import { cursorEntries } from "./cursor-permissions";
import {
  recordChanges,
  type PlannedFile,
  type PlannedTool,
  type SetupPlan,
} from "./plan";
import { codexRuleLines } from "./prefix-rules";
import { RECORD_FILE } from "./record";
import type { RuleSets } from "./rule-sets";
import { ruleSpelling } from "./rule-spellings";

/**
 * What the rules are, and what they are not, said wherever they are offered: how a coding tool asks
 * its person before work that runs without the approval page, never what guards the page's list.
 */
export const RULES_STATEMENT =
  "The coding tool runs without asking a command that changes nothing and shows nothing the site holds, and asks you before one that shows content, media, people, settings or a run's result, or that changes something. These rules are how each coding tool asks you before work that runs without Nextly's approval page. They never guard the approval page's list: on a live site, the site holds that work for the page whatever a coding tool's rules allow.";

/** The question, as a setup and as a refresh ask it. */
export const SETUP_QUESTION = "Set up these coding tools?";
export const REFRESH_QUESTION = "Bring these up to date?";

/** The mark before a change. */
const MARK: Record<EntryChange["action"], string> = {
  add: "+",
  update: "~",
  remove: "-",
};

/** A file's state, as the plan names it. */
export function fileStatus(file: PlannedFile): string {
  switch (file.edit.kind) {
    case "write":
      return file.edit.created ? "create" : "edit";
    case "unchanged":
      return "up to date";
    case "unreadable":
      return `left alone: Nextly can't edit it: ${file.edit.reason}`;
  }
}

/** What a file Nextly can't edit needs by hand, line by line: the entry for `target`, or the rules. */
export function byHandLines(
  tool: PlannedTool,
  file: PlannedFile,
  sets: RuleSets,
  target: EntryTarget
): string[] {
  if (file.part === "mcp") {
    if (tool.id === "codex") {
      return [
        `[mcp_servers.${NEXTLY_SERVER}]`,
        `command = ${JSON.stringify(MCP_ENTRY_COMMAND)}`,
        `args = [${entryArgs(target)
          .map(arg => JSON.stringify(arg))
          .join(", ")}]`,
        ...sets.riskyTools.flatMap(name => [
          `[mcp_servers.${NEXTLY_SERVER}.tools.${name}]`,
          'approval_mode = "prompt"',
        ]),
      ];
    }
    return [
      `under "mcpServers": "${NEXTLY_SERVER}": ${JSON.stringify(jsonServerEntry(target))}`,
    ];
  }
  switch (tool.id) {
    case "claude-code": {
      const rules = claudeRules(sets);
      return [
        ...rules.allow.map(rule => `"permissions.allow": ${rule}`),
        ...rules.ask.map(rule => `"permissions.ask": ${rule}`),
      ];
    }
    case "cursor":
      return cursorEntries(sets).map(entry => `"terminalAllowlist": ${entry}`);
    case "codex":
      return [...codexRuleLines(sets)];
  }
}

/** One file's lines: its state, then each change, or what it needs by hand, then its notes. */
function fileLines(
  tool: PlannedTool,
  file: PlannedFile,
  plan: SetupPlan,
  sets: RuleSets
): string[] {
  const changes =
    file.edit.kind === "write"
      ? file.edit.changes.map(
          change => `      ${MARK[change.action]} ${change.what}`
        )
      : [];
  const byHand =
    file.edit.kind === "unreadable"
      ? [
          "      Add by hand:",
          ...byHandLines(tool, file, sets, plan).map(line => `        ${line}`),
        ]
      : [];
  return [
    `    ${file.file}: ${fileStatus(file)}`,
    ...changes,
    ...byHand,
    ...file.notes.map(note => `      ! ${note}`),
  ];
}

/** One tool's lines: its name and why it was chosen, its notes, then each file. */
function toolLines(
  tool: PlannedTool,
  plan: SetupPlan,
  sets: RuleSets
): string[] {
  return [
    `  ${tool.label} (${tool.by})`,
    ...tool.notes.map(note => `    ! ${note}`),
    ...tool.files.flatMap(file => fileLines(tool, file, plan, sets)),
  ];
}

/** The record's lines: what it is, where it is written, and a record that couldn't be read. */
function recordLines(plan: SetupPlan): string[] {
  return [
    ...(recordChanges(plan)
      ? [
          `  ${RECORD_FILE}: Nextly's record of the entries it writes, so a refresh changes only those; commit it beside them.`,
        ]
      : []),
    ...(plan.recordProblem === undefined
      ? []
      : [
          `  ! ${RECORD_FILE} can't be read (${plan.recordProblem}): Nextly treats every entry as yours and records only what this run writes.`,
        ]),
  ];
}

/** Whether the plan writes or keeps any rules, so it says what they are. */
export function offersRules(plan: SetupPlan): boolean {
  return plan.tools.some(tool =>
    tool.files.some(file => file.part === "rules")
  );
}

/** The plan as the question shows it, and a dry run prints it. */
export function planLines(plan: SetupPlan, sets: RuleSets): string[] {
  return [
    plan.refresh
      ? "Nextly's entries in your coding tools' files:"
      : "Coding tools to set up:",
    ...plan.tools.flatMap(tool => toolLines(tool, plan, sets)),
    ...plan.skipped.map(file => `  ${file.file}: left alone: ${file.why}.`),
    ...(plan.package === undefined ? [] : [`  ${packageLine(plan.package)}`]),
    ...recordLines(plan),
    ...plan.noRules.map(
      tool => `  ${tool.label}: nothing written: ${tool.why}.`
    ),
    ...(offersRules(plan)
      ? [
          RULES_STATEMENT,
          `They match Nextly's commands typed as \`${ruleSpelling(plan.manager)}\`.`,
        ]
      : []),
  ];
}

/** The package step's line. */
function packageLine(step: NonNullable<SetupPlan["package"]>): string {
  switch (step.state) {
    case "present":
      return `${step.name} ${step.version}: installed already.`;
    case "missing":
      return `${step.name} ${step.version}: add as a development dependency (${step.install}).`;
    case "other-version":
      return `${step.name}: ${step.found ?? "another version"} is installed; add ${step.version}, the version of nextly here, as a development dependency (${step.install}).`;
  }
}
