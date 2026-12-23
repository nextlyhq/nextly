/**
 * The plan of `nextly agents setup`: for each chosen coding tool, what becomes of its MCP file and
 * its permission rules file, then the one package to add. Worked out from the files as they stand,
 * read-only, so the person sees every file and every entry before anything is written; the run
 * then writes exactly this plan (`apply.ts`).
 *
 * A refresh (`--refresh`, and `nextly upgrade` after it moves the packages) plans only what Nextly
 * set up before: a tool's MCP file where it holds Nextly's server, its rules where they hold
 * Nextly's, each brought up to date. It adds no tool, no rules and no package.
 *
 * @module cli/agents-setup/plan
 * @experimental
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  codexConfigHoldsNextly,
  editCodexConfig,
} from "../agents/mcp-files/codex-config";
import type { FileEdit } from "../agents/mcp-files/file-edit";
import {
  editJsonServers,
  jsonServersHoldNextly,
} from "../agents/mcp-files/json-servers";
import { MCP_PACKAGE } from "../errors/areas/mcp";

import {
  claudeSettingsHoldNextly,
  editClaudeSettings,
} from "./claude-settings";
import { codexRulesHoldNextly, editCodexRules } from "./codex-rules";
import {
  CURSOR_ALLOWLIST_NOTES,
  cursorPermissionsHoldNextly,
  editCursorPermissions,
} from "./cursor-permissions";
import type { RuleSets } from "./rule-sets";
import {
  SETUP_TOOLS,
  setupTool,
  type NoRulesTool,
  type SetupTool,
  type SetupToolId,
} from "./tools";

/** One file the plan changes, or leaves alone and says why. */
export interface PlannedFile {
  readonly part: "mcp" | "rules";
  /** The file, from the project folder, with `/` between its parts. */
  readonly file: string;
  readonly edit: FileEdit;
  /** What the person must know about this file, said beside it. */
  readonly notes: readonly string[];
  /** The file's text when the plan read it; undefined where there was no file. */
  readonly read: string | undefined;
}

/** One chosen tool's part of the plan. */
export interface PlannedTool {
  readonly id: SetupToolId;
  readonly label: string;
  /** What showed the tool in use, or that it was named with `--tools`. */
  readonly by: string;
  readonly files: readonly PlannedFile[];
  /** What the person must know about the tool, said under its name. */
  readonly notes: readonly string[];
}

/** The package the MCP files start, and whether the run adds it. */
export interface PackageStep {
  readonly name: string;
  /** The version of `nextly` in the project, which the package must match exactly. */
  readonly version: string;
  /** Whether the project holds the package at that version already. */
  readonly state: "present" | "missing" | "other-version";
  /** The version found, where it is another. */
  readonly found?: string;
  /** The install that adds it, as a person types it. */
  readonly install: string;
}

/** Everything the run would do. */
export interface SetupPlan {
  readonly refresh: boolean;
  /** Whether the permission rules are part of it (`--no-rules` leaves them out). */
  readonly rules: boolean;
  readonly tools: readonly PlannedTool[];
  /** The tools found that get nothing, and why. */
  readonly noRules: readonly { readonly label: string; readonly why: string }[];
  /** The package step; undefined in a refresh, and where no tool is chosen. */
  readonly package?: PackageStep;
}

/** What the plan is worked out from. */
export interface PlanInput {
  readonly projectRoot: string;
  /** The chosen tools, each with what showed it; ignored in a refresh. */
  readonly tools: readonly { readonly id: SetupToolId; readonly by: string }[];
  readonly noRules: readonly NoRulesTool[];
  readonly rules: boolean;
  readonly refresh: boolean;
  readonly sets: RuleSets;
  /** The package step, worked out by the caller; undefined in a refresh. */
  readonly package?: PackageStep;
}

/** Codex's note, under its name: it reads nothing of the project until trusted. */
const CODEX_TRUST_NOTE =
  "Codex reads a project's .codex/ only once you trust the project: trust this project to turn these on.";

/** The text of the project's `file`, or undefined where there is none. */
function readProjectFile(
  projectRoot: string,
  file: string
): string | undefined {
  const path = join(projectRoot, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

/** The edit of `tool`'s MCP file, with the rules' tool prompts where Codex's file carries them. */
function mcpEdit(
  tool: SetupTool,
  text: string | undefined,
  sets: RuleSets,
  rules: boolean
): FileEdit {
  if (tool.id !== "codex") return editJsonServers(text);
  return editCodexConfig(
    text,
    rules ? { promptTools: sets.riskyTools, knownTools: sets.tools } : {}
  );
}

/** The edit of `tool`'s rules file. */
function rulesEdit(
  tool: SetupTool,
  text: string | undefined,
  sets: RuleSets
): FileEdit {
  switch (tool.id) {
    case "claude-code":
      return editClaudeSettings(text, sets);
    case "cursor":
      return editCursorPermissions(text, sets);
    case "codex":
      return editCodexRules(text, sets);
  }
}

/** Whether `tool`'s files hold what Nextly set up before: its server, its rules. */
function heldBefore(
  tool: SetupTool,
  projectRoot: string
): { readonly mcp: boolean; readonly rules: boolean } {
  const mcp = readProjectFile(projectRoot, tool.mcpFile);
  const rules = readProjectFile(projectRoot, tool.rulesFile);
  switch (tool.id) {
    case "claude-code":
      return {
        mcp: jsonServersHoldNextly(mcp),
        rules: claudeSettingsHoldNextly(rules),
      };
    case "cursor":
      return {
        mcp: jsonServersHoldNextly(mcp),
        rules: cursorPermissionsHoldNextly(rules),
      };
    case "codex":
      return {
        mcp: codexConfigHoldsNextly(mcp),
        rules: codexRulesHoldNextly(rules),
      };
  }
}

/** Whether any coding tool's files in `projectRoot` hold what Nextly set up before. */
export function setUpBefore(projectRoot: string): boolean {
  return SETUP_TOOLS.some(tool => {
    const held = heldBefore(tool, projectRoot);
    return held.mcp || held.rules;
  });
}

/** One tool's planned files: its MCP file, then its rules where they are part of the run. */
function plannedTool(
  tool: SetupTool,
  by: string,
  parts: { readonly mcp: boolean; readonly rules: boolean },
  input: PlanInput
): PlannedTool {
  const files: PlannedFile[] = [];
  if (parts.mcp) {
    const read = readProjectFile(input.projectRoot, tool.mcpFile);
    files.push({
      part: "mcp",
      file: tool.mcpFile,
      edit: mcpEdit(tool, read, input.sets, parts.rules),
      notes: [],
      read,
    });
  }
  if (parts.rules) {
    const read = readProjectFile(input.projectRoot, tool.rulesFile);
    const edit = rulesEdit(tool, read, input.sets);
    files.push({
      part: "rules",
      file: tool.rulesFile,
      edit,
      notes: tool.id === "cursor" ? CURSOR_ALLOWLIST_NOTES : [],
      read,
    });
  }
  return {
    id: tool.id,
    label: tool.label,
    by,
    files,
    notes: tool.id === "codex" ? [CODEX_TRUST_NOTE] : [],
  };
}

/** The plan for `input`. */
export function planSetup(input: PlanInput): SetupPlan {
  const tools = input.refresh
    ? SETUP_TOOLS.flatMap(tool => {
        const held = heldBefore(tool, input.projectRoot);
        return held.mcp || held.rules
          ? [plannedTool(tool, "set up before", held, input)]
          : [];
      })
    : input.tools.map(({ id, by }) =>
        plannedTool(setupTool(id), by, { mcp: true, rules: input.rules }, input)
      );
  return {
    refresh: input.refresh,
    rules: input.rules,
    tools,
    noRules: input.refresh
      ? []
      : input.noRules.map(tool => ({ label: tool.label, why: tool.why })),
    ...(input.package === undefined ? {} : { package: input.package }),
  };
}

/** The name of the package the MCP files start. */
export const SETUP_PACKAGE = MCP_PACKAGE;

/** Whether the plan changes anything: a file written, or the package added. */
export function planChangesAnything(plan: SetupPlan): boolean {
  return (
    plan.tools.some(tool =>
      tool.files.some(file => file.edit.kind === "write")
    ) ||
    (plan.package !== undefined && plan.package.state !== "present")
  );
}
