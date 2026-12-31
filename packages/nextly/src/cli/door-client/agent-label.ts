/**
 * The name an agent pass is asked for under: how the person knows the coding agent the command
 * line found running it (`agentIn`), as its maker names it. The site records it on the pass and
 * shows it wherever the pass's work is listed, so an agent known by no name of its own, or a run
 * with no terminal attached and no agent found, is "an agent", as the site names one that gave
 * none.
 *
 * @module cli/door-client/agent-label
 * @experimental
 */

/** The labels, by the name the agent's detection gives it. */
const LABELS: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  "augment-cli": "Augment CLI",
  claude: "Claude Code",
  codex: "Codex",
  cowork: "Claude Cowork",
  // Its name since 30 November 2026. A pass asked for before keeps "Cursor".
  cursor: "Grok Build",
  // Its maker names a new terminal tool, and says of this one only that it keeps working.
  "cursor-cli": "Cursor CLI",
  devin: "Devin",
  gemini: "Gemini CLI",
  "github-copilot": "GitHub Copilot",
  opencode: "opencode",
  replit: "Replit Agent",
  v0: "v0",
};

/** What an agent with no name of its own is called, on the site as here. */
export const UNNAMED_AGENT = "an agent";

/**
 * The label of the agent `name` (an `agentIn` answer), or "an agent" where it has none: no agent
 * found, or one known by no name.
 *
 * @experimental
 */
export function agentLabel(name: string | null): string {
  return (name !== null && LABELS[name]) || UNNAMED_AGENT;
}
