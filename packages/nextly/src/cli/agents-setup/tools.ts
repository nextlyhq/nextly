/**
 * The coding tools `nextly agents setup` knows: the three it sets up (an MCP file that starts the
 * project's own `nextly mcp`, and the tool's permission rules where it honours them) and the ones
 * it finds but writes nothing for, with the reason the plan gives.
 *
 * What each tool reads, from its own documentation:
 * - Claude Code: `.mcp.json` at the project's root (`mcpServers`); `.claude/settings.json`, the
 *   project settings shared with the team (`permissions.allow` once the folder is trusted,
 *   `permissions.ask` always).
 * - Grok Build (formerly Cursor): `.cursor/mcp.json` (`mcpServers`); `.cursor/permissions.json`,
 *   whose `terminalAllowlist` is an allow list only.
 * - OpenAI's coding agent: its project config (`[mcp_servers.<name>]`, with a per-tool
 *   `approval_mode`) and its project rules files, both read only in a project the person trusts.
 * - Gemini CLI: its project policy files are switched off, so it honours no project rules today.
 * - Antigravity: its permission rules live in each person's own settings.
 *
 * A tool is found in use by the files it keeps in the project, or by being the coding tool that
 * runs the command (`@nextlyhq/telemetry`'s agent detection).
 *
 * @module cli/agents-setup/tools
 * @experimental
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { NextlyError } from "../../errors/nextly-error";

/** The tools Nextly sets up, by the IDs the installer's `--agents` takes. */
export const SETUP_TOOL_IDS = ["claude-code", "cursor", "codex"] as const;

export type SetupToolId = (typeof SETUP_TOOL_IDS)[number];

/** A tool Nextly sets up. */
export interface SetupTool {
  readonly id: SetupToolId;
  readonly label: string;
  /** Files or folders in the project that show the tool is in use. */
  readonly markers: readonly string[];
  /** The names agent detection gives the tool when it runs the command. */
  readonly agents: readonly string[];
  /** Its project MCP file. */
  readonly mcpFile: string;
  /** Its project permission rules file. */
  readonly rulesFile: string;
}

/** A tool Nextly finds but writes nothing for. */
export interface NoRulesTool {
  readonly id: string;
  readonly label: string;
  readonly markers: readonly string[];
  readonly agents: readonly string[];
  /** Why nothing is written, after "<label>: nothing written: ". */
  readonly why: string;
}

export const SETUP_TOOLS: readonly SetupTool[] = Object.freeze([
  {
    id: "claude-code",
    label: "Claude Code",
    markers: [".claude", "CLAUDE.md", ".mcp.json"],
    agents: ["claude"],
    mcpFile: ".mcp.json",
    rulesFile: ".claude/settings.json",
  },
  {
    id: "cursor",
    label: "Grok Build (formerly Cursor)",
    markers: [".cursor", ".cursorrules"],
    agents: ["cursor", "cursor-cli"],
    mcpFile: ".cursor/mcp.json",
    rulesFile: ".cursor/permissions.json",
  },
  {
    id: "codex",
    label: "Codex",
    markers: [".codex"],
    agents: ["codex"],
    mcpFile: ".codex/config.toml",
    rulesFile: ".codex/rules/nextly.rules",
  },
]);

const NO_RULES_TOOLS: readonly NoRulesTool[] = Object.freeze([
  {
    id: "gemini-cli",
    label: "Gemini CLI",
    markers: [".gemini", "GEMINI.md"],
    agents: ["gemini"],
    why: "it doesn't read a project's own policy rules today (its project policies are switched off)",
  },
  {
    id: "antigravity",
    label: "Antigravity",
    markers: [".agents/mcp_config.json"],
    agents: ["antigravity"],
    why: "it keeps permission rules only in each person's own settings, not in the project",
  },
]);

/** The tool with `id`. */
export function setupTool(id: SetupToolId): SetupTool {
  const tool = SETUP_TOOLS.find(each => each.id === id);
  // The IDs and the table are one list; a miss is a table out of step with its type.
  if (tool === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "agents-setup-tool-unknown", tool: id },
    });
  }
  return tool;
}

/** What was found of the tools in a project. */
export interface FoundTools {
  /** The tools Nextly sets up, in the table's order, each with what showed it. */
  readonly setup: readonly { readonly id: SetupToolId; readonly by: string }[];
  /** The tools found that Nextly writes nothing for. */
  readonly noRules: readonly NoRulesTool[];
}

/** What shows `tool` in use in `projectRoot`, or undefined where nothing does. */
function evidenceOf(
  tool: {
    readonly markers: readonly string[];
    readonly agents: readonly string[];
  },
  projectRoot: string,
  runningAgent: string | null
): string | undefined {
  if (runningAgent !== null && tool.agents.includes(runningAgent)) {
    return "it is running this command";
  }
  const marker = tool.markers.find(each => existsSync(join(projectRoot, each)));
  return marker === undefined ? undefined : `found ${marker}`;
}

/** The coding tools in use in `projectRoot`, `runningAgent` being the one running the command. */
export function findTools(
  projectRoot: string,
  runningAgent: string | null
): FoundTools {
  const setup: { id: SetupToolId; by: string }[] = [];
  for (const tool of SETUP_TOOLS) {
    const by = evidenceOf(tool, projectRoot, runningAgent);
    if (by !== undefined) setup.push({ id: tool.id, by });
  }
  return {
    setup,
    noRules: NO_RULES_TOOLS.filter(
      tool => evidenceOf(tool, projectRoot, runningAgent) !== undefined
    ),
  };
}
