/**
 * How each coding tool's rules spell a Nextly command or tool.
 *
 * An allow rule names the command in each spelling that runs only a `nextly` already installed in
 * the project, one per package manager: `npx --no nextly <words>` (`--no` keeps npx from fetching
 * and running the registry's newest `nextly` where the project has none), `pnpm exec nextly`,
 * `yarn nextly` (Yarn 1 and later, Plug'n'Play included) and `bun run nextly`, each of which ends
 * with "not found" where the project has no `nextly`, and fetches nothing. A spelling that may
 * fetch (`npx nextly`, `pnpm dlx`, `yarn dlx`, `bunx`) is never allowed. Every spelling carries the
 * same command words, so a read left out because its words start a command that writes is left
 * out of every spelling.
 *
 * An ask rule only ever makes a tool ask, so it also names the fetching spellings earlier guides
 * showed, `npx nextly <words>` and `bunx nextly <words>`: a change to a live site asks first
 * whichever way it is typed.
 *
 * @module cli/agents-setup/rule-spellings
 * @experimental
 */
import type { PackageManager } from "../../shared/lib/project-package-manager";
import { NEXTLY_SERVER } from "../agents/mcp-files/entry";

/** Each package manager's spelling of `nextly` that runs only the project's installed copy. */
const LOCAL_RUNNER: Readonly<Record<PackageManager, string>> = {
  npm: "npx --no nextly",
  pnpm: "pnpm exec nextly",
  yarn: "yarn nextly",
  bun: "bun run nextly",
};

/** The spellings an allow rule names, before the operation's words: never one that fetches. */
const ALLOWED_RUNNERS: readonly string[] = Object.values(LOCAL_RUNNER);

/** Every spelling an ask rule names: the allowed ones, and the fetching ones earlier guides showed. */
const ASKED_RUNNERS: readonly string[] = [
  ...ALLOWED_RUNNERS,
  "npx nextly",
  "bunx nextly",
];

/** How Nextly's commands are typed in a project installed with `manager`, so the rules match them. */
export function ruleSpelling(manager: PackageManager): string {
  return `${LOCAL_RUNNER[manager]} <command>`;
}

/**
 * Claude Code's allow rules for a command, one per spelling: the command alone or with anything
 * after it. The space before the `*` keeps it to these words (`jobs list`, never `jobs lister`).
 */
export function claudeAllowRules(words: string): string[] {
  return ALLOWED_RUNNERS.map(runner => `Bash(${runner} ${words} *)`);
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
 * Grok Build's terminal allowlist entries for a command, one per spelling: each a prefix, so the
 * command with anything after it runs without approval (`pnpm exec nextly jobs list --json`), and
 * no other command.
 */
export function cursorAllowEntries(words: string): string[] {
  return ALLOWED_RUNNERS.map(runner => `${runner} ${words}`);
}

/** The argument lists allow `prefix_rule`s match the start of, one per spelling: `["npx", "--no", "nextly", …words]`. */
export function codexAllowPatterns(
  words: string
): readonly (readonly string[])[] {
  return ALLOWED_RUNNERS.map(runner => [
    ...runner.split(" "),
    ...words.split(" "),
  ]);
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
    /^(?:Bash\()?(?:npx (?:--no )?|pnpm exec |yarn |bun run |bunx )nextly /.test(
      rule
    ) || rule.startsWith(`mcp__${NEXTLY_SERVER}__`)
  );
}
