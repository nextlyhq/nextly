/**
 * How each coding tool's rules spell a Nextly command or tool.
 *
 * An allow rule names the command as `npx --no nextly <words>`, the one spelling that runs only a
 * `nextly` already installed: `--no` keeps npx from fetching and running the registry's newest
 * `nextly` where the project has none, which an allow rule for a bare `npx nextly` would approve
 * without a question. Spellings that may fetch (`npx nextly`, `pnpm dlx`, `yarn dlx`, `bunx`) are
 * never allowed.
 *
 * An ask rule only ever makes a tool ask, so it also names the spelling the docs show today,
 * `npx nextly <words>`: a change to a live site asks first whichever way it is typed.
 *
 * @module cli/agents-setup/rule-spellings
 * @experimental
 */
import { NEXTLY_SERVER } from "../agents/mcp-files/entry";

/** The command an allow rule names, before the operation's words: never one that fetches. */
const ALLOWED_RUNNER = "npx --no nextly";

/** Every spelling an ask rule names: the allowed one, and the one the docs show today. */
const ASKED_RUNNERS: readonly string[] = [ALLOWED_RUNNER, "npx nextly"];

/** How every rule tells the person to type Nextly's commands, so the rules match them. */
export const RULE_SPELLING = `${ALLOWED_RUNNER} <command>`;

/**
 * Claude Code's allow rule for a command: the command alone or with anything after it. The space
 * before the `*` keeps it to these words (`jobs list`, never `jobs lister`).
 */
export function claudeAllowRule(words: string): string {
  return `Bash(${ALLOWED_RUNNER} ${words} *)`;
}

/** Claude Code's ask rules for a command run against a saved site: `--site` anywhere after its words. */
export function claudeSiteAskRules(words: string): string[] {
  return ASKED_RUNNERS.map(runner => `Bash(${runner} ${words} *--site*)`);
}

/** Claude Code's ask rule for one tool of the `nextly` MCP server. */
export function claudeToolAskRule(tool: string): string {
  return `mcp__${NEXTLY_SERVER}__${tool}`;
}

/**
 * Grok Build's terminal allowlist entry for a command: a prefix, so the command with anything after
 * it runs without approval (`npx --no nextly jobs list --json`), and no other command.
 */
export function cursorAllowEntry(words: string): string {
  return `${ALLOWED_RUNNER} ${words}`;
}

/** The argument list an allow `prefix_rule` matches the start of: `["npx", "--no", "nextly", …words]`. */
export function codexAllowPattern(words: string): readonly string[] {
  return [...ALLOWED_RUNNER.split(" "), ...words.split(" ")];
}

/** The argument lists the prompt `prefix_rule`s for a command match the start of, one per spelling. */
export function codexPromptPatterns(
  words: string
): readonly (readonly string[])[] {
  return ASKED_RUNNERS.map(runner => [
    ...runner.split(" "),
    ...words.split(" "),
  ]);
}

/**
 * Whether `rule`, from any coding tool's rules, names a Nextly command or the `nextly` server's
 * tools: what a file Nextly hasn't recorded looks like when Nextly may have written it before.
 * Used only to say a file is left alone, never to change one.
 */
export function looksLikeNextlyRule(rule: string): boolean {
  return (
    /^(?:Bash\()?npx (?:--no )?nextly /.test(rule) ||
    rule.startsWith(`mcp__${NEXTLY_SERVER}__`)
  );
}
