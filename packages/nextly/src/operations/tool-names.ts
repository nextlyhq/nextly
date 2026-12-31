/**
 * The agent tool names of the operation list: each operation's name, derived
 * from its command words or declared instead, the rule every name meets, and
 * the map from each name back to its operation, old names included.
 *
 * Agents call tools by these names, so they are as much a contract as the
 * command words: one rule derives them, one check refuses a list in which two
 * operations would answer to one name, and one map resolves them.
 *
 * @module operations/tool-names
 */
import type { OperationDefinition } from "./definition";
import { describeSource, type OperationContribution } from "./start-up-checks";

/**
 * The verbs a command may end with, one verb for one kind of action across
 * every group: reading, records, content, project parts, people, files, jobs,
 * verdicts, derived files, and the named one-off actions. The command-name
 * grammar (`cli/render/names`) holds every command to this list, and the
 * derived tool name puts one of these first, so both read this one list.
 */
export const COMMAND_VERBS: readonly string[] = Object.freeze([
  "list",
  "get",
  // what a collection or a Single is made of: `nextly posts describe`
  "describe",
  "create",
  "update",
  "delete",
  "publish",
  "unpublish",
  "new",
  "add",
  "remove",
  "invite",
  "deactivate",
  "import",
  "export",
  "restore",
  "run",
  "retry",
  "cancel",
  "check",
  "status",
  "diff",
  "generate",
  "print",
  "pull",
  "prune",
  "sync",
  "reset",
  "test",
  "redeliver",
  "purge",
  "schedule",
  "move",
  "abandon",
  "stranded",
  // what waits for you: `nextly workflows waiting`
  "waiting",
  "audit",
  "reindex",
  "orphans",
  "baseline",
  "resolve",
  "down",
  "snapshot",
  "move-storage",
  "setup",
  // the named actions the command design draws for its groups
  "info",
  "search",
  "revoke",
  "upload",
  "verify",
  "download",
  "push",
  "copy",
  "undo",
  "empty",
  "set",
  "permissions",
  "approve",
  "reject",
  "resume",
  "enable",
  "disable",
  // an agent asking for what a person then makes: `nextly api-keys request`
  "request",
]);

const VERBS: ReadonlySet<string> = new Set(COMMAND_VERBS);

/** Lower-case letters, digits and underscores: what agent tool names allow. */
const TOOL_NAME_PATTERN = /^[a-z0-9_]+$/;

/** The longest name the agent tool interfaces accept. */
const TOOL_NAME_MAX_LENGTH = 64;

/**
 * The tool name `command` derives: its verb first, then the words before it,
 * joined by underscores, with each hyphen turned into an underscore
 * (`posts create` is `create_posts`). Words that do not end in a listed verb
 * keep their order, so a group that is itself the action stays in front
 * (`repair plaintext-passwords` is `repair_plaintext_passwords`), as does a
 * top-level verb on its own (`migrate`).
 */
export function derivedToolName(command: readonly string[]): string {
  const words = command.map(word => word.replaceAll("-", "_"));
  const last = command.at(-1);
  if (command.length > 1 && last !== undefined && VERBS.has(last)) {
    return [words[words.length - 1], ...words.slice(0, -1)].join("_");
  }
  return words.join("_");
}

/** The fields an operation's tool names are read from. */
type ToolNamed = Pick<
  OperationDefinition,
  "id" | "command" | "toolName" | "toolNameAliases"
>;

/** The name `op` is listed under: the one it declares, or the derived one. */
function toolNameOf(op: Pick<ToolNamed, "command" | "toolName">): string {
  return op.toolName ?? derivedToolName(op.command);
}

/** Why `name` is not a tool name, or undefined where it is one. */
function nameRuleProblem(name: string, what: string): string | undefined {
  if (!TOOL_NAME_PATTERN.test(name)) {
    return `its ${what} "${name}" is not lower-case letters, digits and underscores`;
  }
  if (name.length > TOOL_NAME_MAX_LENGTH) {
    return `its ${what} "${name}" is longer than ${TOOL_NAME_MAX_LENGTH} characters`;
  }
  return undefined;
}

/**
 * Whether `op`'s names can be read at all: its command words a list of text,
 * its declared name text when given. The definition checks refuse anything
 * else by name, so the names of such a declaration are not judged twice.
 */
function namesReadable(op: unknown): op is ToolNamed {
  if (typeof op !== "object" || op === null) return false;
  const { command, toolName } = op as Partial<ToolNamed>;
  return (
    Array.isArray(command) &&
    command.length > 0 &&
    command.every(word => typeof word === "string") &&
    (toolName === undefined || typeof toolName === "string")
  );
}

/** The old names `op` declares as text; the definition checks refuse the rest. */
function oldNamesOf(op: ToolNamed): string[] {
  if (!Array.isArray(op.toolNameAliases)) return [];
  return op.toolNameAliases
    .map(alias => (alias as { name?: unknown } | undefined)?.name)
    .filter((name): name is string => typeof name === "string");
}

/**
 * What the list refuses to start with in its agent tool names, each problem a
 * line: a name, current or old, that breaks the name rule, and any name two
 * operations would both answer to, naming both. A collision is never settled
 * by keeping one, since the other would then be unreachable by agents.
 */
export function toolNameProblems(
  contributions: readonly OperationContribution[]
): string[] {
  const problems: string[] = [];
  const claims = new Map<string, { id: string; from: string }>();
  const claim = (name: string, id: string, from: string) => {
    const held = claims.get(name);
    if (held === undefined) {
      claims.set(name, { id, from });
    } else if (held.id !== id) {
      problems.push(
        `Operations "${held.id}" from ${held.from} and "${id}" from ${from} would both be the agent tool "${name}"`
      );
    }
  };
  for (const { source, operations } of contributions) {
    if (!Array.isArray(operations)) continue;
    const from = describeSource(source);
    for (const op of operations as readonly unknown[]) {
      if (!namesReadable(op)) continue;
      const current = toolNameOf(op);
      const old = oldNamesOf(op);
      const own = [
        nameRuleProblem(current, "agent tool name"),
        ...old.map(name => nameRuleProblem(name, "old agent tool name")),
      ].filter((problem): problem is string => problem !== undefined);
      problems.push(
        ...own.map(problem => `Operation "${op.id}" from ${from}: ${problem}`)
      );
      for (const name of [current, ...old]) claim(name, op.id, from);
    }
  }
  return problems;
}

/** What a tool name resolves to: its operation, and the old name it was called by. */
export interface ToolNameMatch<Op> {
  readonly operation: Op;
  /** Set when the name called was an old one the operation was renamed from. */
  readonly renamedFrom?: string;
}

/** The list's tool names, and the operation each one names. */
export interface ToolNameMap<Op> {
  /** The names the list serves, in its order: current names only. */
  readonly names: readonly string[];
  /** The operation `name` names, by its current name or an old one. */
  byToolName(name: string): ToolNameMatch<Op> | undefined;
}

/**
 * The two-way map of `operations`' tool names. Assembly has refused any name two
 * operations would share, so each name has one operation. Old names resolve
 * with `renamedFrom` set and are not listed, so an agent calling one is told
 * the new name and a tool list never shows both.
 */
export function toolNameMap<Op extends ToolNamed>(
  operations: readonly Op[]
): ToolNameMap<Op> {
  const byName = new Map<string, ToolNameMatch<Op>>();
  const names: string[] = [];
  for (const operation of operations) {
    const current = toolNameOf(operation);
    names.push(current);
    byName.set(current, Object.freeze({ operation }));
    for (const old of oldNamesOf(operation)) {
      byName.set(old, Object.freeze({ operation, renamedFrom: old }));
    }
  }
  return Object.freeze({
    names: Object.freeze(names),
    byToolName: (name: string) => byName.get(name),
  });
}
