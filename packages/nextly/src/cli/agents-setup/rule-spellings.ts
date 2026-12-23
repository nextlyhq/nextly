/**
 * How each coding tool's rules spell a Nextly command or tool, and how a rule of that shape is
 * read back, so a refresh can tell the rules Nextly writes from any other.
 *
 * Every rule names the command as the docs and Nextly's agent skills teach it, `npx nextly <words>`:
 * a coding tool's rules match the command as typed, so a rule for another spelling (`pnpm nextly`)
 * would never meet the commands an agent runs.
 *
 * @module cli/agents-setup/rule-spellings
 * @experimental
 */
import { NEXTLY_SERVER } from "../agents/mcp-files/entry";

/** The command a rule names, before the operation's words. */
const RULE_RUNNER: readonly string[] = Object.freeze(["npx", "nextly"]);

/** `npx nextly`, as the rules type it. */
const RUNNER_TEXT = RULE_RUNNER.join(" ");

/**
 * Claude Code's allow rule for a command: the command alone or with anything after it. The space
 * before the `*` keeps it to these words (`jobs list`, never `jobs lister`).
 */
export function claudeAllowRule(words: string): string {
  return `Bash(${RUNNER_TEXT} ${words} *)`;
}

/** Claude Code's ask rule for a command run against a saved site: `--site` anywhere after its words. */
export function claudeSiteAskRule(words: string): string {
  return `Bash(${RUNNER_TEXT} ${words} *--site*)`;
}

/** Claude Code's ask rule for one tool of the `nextly` MCP server. */
export function claudeToolAskRule(tool: string): string {
  return `mcp__${NEXTLY_SERVER}__${tool}`;
}

/** A rule of Nextly's shape, read back: the command words or the tool it names. */
export type ShapedRule =
  | { readonly kind: "allow"; readonly words: string }
  | { readonly kind: "site-ask"; readonly words: string }
  | { readonly kind: "tool"; readonly tool: string };

/** Escapes `text` for a regular expression. */
function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CLAUDE_ALLOW = new RegExp(`^Bash\\(${literal(RUNNER_TEXT)} (.+) \\*\\)$`);
const CLAUDE_SITE_ASK = new RegExp(
  `^Bash\\(${literal(RUNNER_TEXT)} (.+) \\*--site\\*\\)$`
);
const CLAUDE_TOOL = new RegExp(
  `^mcp__${literal(NEXTLY_SERVER)}__([A-Za-z0-9_-]+)$`
);

/** The Claude Code rule `rule` read as one of Nextly's shape, or undefined for any other rule. */
export function claudeRuleShape(rule: string): ShapedRule | undefined {
  const siteAsk = CLAUDE_SITE_ASK.exec(rule);
  if (siteAsk !== null) return { kind: "site-ask", words: siteAsk[1] ?? "" };
  const allow = CLAUDE_ALLOW.exec(rule);
  if (allow !== null) return { kind: "allow", words: allow[1] ?? "" };
  const tool = CLAUDE_TOOL.exec(rule);
  if (tool !== null) return { kind: "tool", tool: tool[1] ?? "" };
  return undefined;
}

/**
 * Grok Build's terminal allowlist entry for a command: a prefix, so the command with anything after
 * it runs without approval (`npx nextly jobs list --json`), and no other command.
 */
export function cursorAllowEntry(words: string): string {
  return `${RUNNER_TEXT} ${words}`;
}

const CURSOR_ALLOW = new RegExp(`^${literal(RUNNER_TEXT)} (.+)$`);

/** The command words a Grok Build allowlist entry of Nextly's shape names, or undefined. */
export function cursorEntryWords(entry: string): string | undefined {
  return CURSOR_ALLOW.exec(entry)?.[1];
}

/** The argument list a Codex command rule matches the start of: `["npx", "nextly", …words]`. */
export function codexPattern(words: string): readonly string[] {
  return [...RULE_RUNNER, ...words.split(" ")];
}
