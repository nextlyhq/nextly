import { existsSync } from "fs";

import { AGENT_NAMES, type AgentName } from "./catalog.js";
import { isMarkerSet, type Env } from "./env-flags.js";

// Who ran the installer or the CLI: a person, or a coding agent and which.
//
// `AI_AGENT` comes first: it is the variable agents set to name themselves,
// so when it names an agent on the list that name wins over any other marker.
// Agents may add a version to the name (Claude Code sends
// `claude-code_2-1-337_agent`), so the part before the first `_` is read too.
// Then each known agent's own variables, in the order `@vercel/detect-agent`
// 2.0.2 checks them (read 2026-12-29). A run with an `AI_AGENT` name not on
// the catalog's fixed list and no known marker is sent as `other`: `AI_AGENT`
// is free text, and free text never leaves the machine.
//
// A marker says that an agent runs this command, not that the command runs in
// a program that has one. A variable that also stands in a terminal a person
// types in is no marker alone: it counts only beside a second one that the
// agent's own runs carry (Cursor, Replit), where that package takes the first
// alone, or not at all where it is a setting people export (GitHub Copilot's
// model, permissions and token, and OpenCode's client name).

export interface RunBy {
  run_by: "person" | "agent";
  /** Present only when `run_by` is `agent`. */
  agent?: AgentName;
}

interface AgentMarker {
  agent: AgentName;
  /** True when the agent's variables are set in `env`. */
  matches(env: Env): boolean;
}

/** Cursor's agent gives the commands it runs this pager; a person's terminal there keeps its own. */
const CURSOR_AGENT_PAGER = "head -n 10000 | cat";

const anyOf =
  (...names: string[]) =>
  (env: Env): boolean =>
    names.some(name => isMarkerSet(env[name]));

/** Each known agent's own markers, checked in this order after `AI_AGENT`. */
const AGENT_MARKERS: readonly AgentMarker[] = [
  {
    agent: "cursor",
    // The trace ID alone stands in every terminal of the editor.
    matches: env =>
      isMarkerSet(env.CURSOR_TRACE_ID) && env.PAGER === CURSOR_AGENT_PAGER,
  },
  {
    agent: "cursor-cli",
    matches: env =>
      isMarkerSet(env.CURSOR_AGENT) ||
      env.CURSOR_EXTENSION_HOST_ROLE === "agent-exec",
  },
  { agent: "gemini", matches: anyOf("GEMINI_CLI") },
  {
    agent: "codex",
    matches: anyOf("CODEX_SANDBOX", "CODEX_CI", "CODEX_THREAD_ID"),
  },
  { agent: "antigravity", matches: anyOf("ANTIGRAVITY_AGENT") },
  { agent: "augment-cli", matches: anyOf("AUGMENT_AGENT") },
  { agent: "opencode", matches: anyOf("OPENCODE") },
  {
    agent: "cowork",
    matches: env =>
      anyOf("CLAUDECODE", "CLAUDE_CODE")(env) &&
      isMarkerSet(env.CLAUDE_CODE_IS_COWORK),
  },
  { agent: "claude", matches: anyOf("CLAUDECODE", "CLAUDE_CODE") },
  {
    agent: "replit",
    // The app's ID alone is set for everything that runs in it, its Shell included.
    matches: env => isMarkerSet(env.REPL_ID) && env.REPLIT_MODE === "assistant",
  },
  {
    agent: "github-copilot",
    // What Copilot CLI sets on the commands it runs.
    matches: anyOf("COPILOT_CLI", "COPILOT_AGENT_SESSION_ID"),
  },
];

/** Claude Code's Cowork names itself as Claude Code and adds its own marker. */
function coworkOrSelf(agent: AgentName, env: Env): AgentName {
  return agent === "claude" && isMarkerSet(env.CLAUDE_CODE_IS_COWORK)
    ? "cowork"
    : agent;
}

/** Devin marks its machines with this file rather than a variable. */
const DEVIN_MARKER_FILE = "/opt/.devin";

/** `AI_AGENT`'s spellings that mean an agent on the list under another name. */
const AI_AGENT_ALIASES: Readonly<Record<string, AgentName>> = {
  "github-copilot-cli": "github-copilot",
  "claude-code": "claude",
};

function listedName(name: string): AgentName | undefined {
  const alias = AI_AGENT_ALIASES[name];
  if (alias) return alias;
  return AGENT_NAMES.find(known => known !== "other" && known === name);
}

/** The listed agent `AI_AGENT` names, whole or before its first `_`. */
function knownAgent(name: string): AgentName | undefined {
  const normalised = name.trim().toLowerCase();
  return (
    listedName(normalised) ?? listedName(normalised.split("_", 1)[0] ?? "")
  );
}

export interface DetectAgentOptions {
  /** For tests: whether a file exists. Defaults to the real file system. */
  fileExists?: (path: string) => boolean;
}

/** Decides `run_by` and the agent's name for this run from its environment. */
export function detectAgent(env: Env, opts: DetectAgentOptions = {}): RunBy {
  // Read like any marker: `0`, `false` or nothing means no agent.
  const named = env.AI_AGENT;
  const namesAgent = named !== undefined && isMarkerSet(named);
  const listed = namesAgent ? knownAgent(named) : undefined;
  if (listed) return { run_by: "agent", agent: coworkOrSelf(listed, env) };

  for (const marker of AGENT_MARKERS) {
    if (marker.matches(env)) return { run_by: "agent", agent: marker.agent };
  }
  if (namesAgent) return { run_by: "agent", agent: "other" };

  const fileExists = opts.fileExists ?? existsSync;
  try {
    if (fileExists(DEVIN_MARKER_FILE))
      return { run_by: "agent", agent: "devin" };
  } catch {
    // An unreadable file system means no marker, not a failed run.
  }
  return { run_by: "person" };
}
