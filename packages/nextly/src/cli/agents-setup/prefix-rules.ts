/**
 * Nextly's command rules for OpenAI's coding agent, in its project rules file (named in
 * `tools.ts`), written as the agent's `prefix_rule` calls: an `allow` rule for each command that
 * changes nothing and a `prompt` rule for each command that changes something on a saved site.
 * Those rules match the start of a command's arguments, so they can't ask only when `--site` is
 * given: the prompt rules ask before those commands on this machine too. (The agent runs an
 * `allow`ed command outside its sandbox without asking.)
 *
 * The agent loads a project's rules only once the person trusts the project, and its rules feature
 * is marked experimental. Nextly keeps its rules between two marker comments, which are what it owns
 * of the file: a refresh replaces what is between them, and a rule the person writes in the file
 * outside them stays as it was.
 *
 * @module cli/agents-setup/prefix-rules
 * @experimental
 */
import type {
  EditMode,
  EntryChange,
  Owned,
  OwnedEdit,
} from "../agents/mcp-files/file-edit";
import { writeOrKeep } from "../agents/mcp-files/file-edit";

import type { RuleSets } from "./rule-sets";
import { codexAllowPatterns, codexPromptPatterns } from "./rule-spellings";

/** The marker lines around Nextly's rules. */
const BEGIN =
  "# nextly agents setup: begin. `nextly agents setup --refresh` rewrites the rules up to the end marker; keep your own rules outside them.";
const END = "# nextly agents setup: end";

/** The list the record names: the rules between the markers. */
const RULES = "rules";

/** Why each kind of rule is there, as the agent shows it beside its prompt. */
const JUSTIFICATION = {
  allow: "Nextly: this command changes nothing",
  prompt: "Nextly: this command changes a live site when run with --site",
} as const;

/** One rule's line. */
function ruleLine(
  pattern: readonly string[],
  decision: "allow" | "prompt"
): string {
  const words = pattern.map(word => JSON.stringify(word)).join(", ");
  return `prefix_rule(pattern = [${words}], decision = ${JSON.stringify(decision)}, justification = ${JSON.stringify(JUSTIFICATION[decision])})`;
}

/** The rules Nextly wants, one line each. */
export function codexRuleLines(sets: RuleSets): readonly string[] {
  return [
    ...sets.reads.flatMap(words =>
      codexAllowPatterns(words).map(pattern => ruleLine(pattern, "allow"))
    ),
    ...sets.siteChanges.flatMap(words =>
      codexPromptPatterns(words).map(pattern => ruleLine(pattern, "prompt"))
    ),
  ];
}

/** The plan's words for one rule line. */
function describe(line: string): string {
  const match = /pattern = \[(.*)\], decision = "(\w+)"/.exec(line);
  if (match === null) return line;
  const words = (match[1] ?? "")
    .split(", ")
    .map(word => {
      const value: unknown = JSON.parse(word);
      return typeof value === "string" ? value : "";
    })
    .join(" ");
  return `${match[2] === "allow" ? "allow" : "ask before"} ${words}`;
}

/** Where Nextly's block sits in `lines`, or undefined without both markers. */
function blockIn(
  lines: readonly string[]
): { start: number; end: number } | undefined {
  const start = lines.indexOf(BEGIN);
  const end = lines.indexOf(END);
  return start !== -1 && end > start ? { start, end } : undefined;
}

/** Whether the rules `text` hold Nextly's block. */
export function codexRulesHoldNextly(text: string | undefined): boolean {
  return text !== undefined && blockIn(text.split(/\r?\n/)) !== undefined;
}

/**
 * The edit that brings the agent's project rules `text` (undefined where there is none) in step with
 * Nextly's rules from `sets`, with what Nextly owns in the file after it. A refresh changes only a
 * file whose block is there: it never starts one.
 */
export function editCodexRules(
  text: string | undefined,
  sets: RuleSets,
  mode: EditMode
): OwnedEdit {
  const eol = text?.includes("\r\n") === true ? "\r\n" : "\n";
  const lines = text === undefined ? [] : text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const wanted = codexRuleLines(sets);
  const block = blockIn(lines);
  if (block === undefined && (lines.includes(BEGIN) || lines.includes(END))) {
    return {
      edit: {
        kind: "unreadable",
        reason: "one of Nextly's marker lines in it is missing or out of order",
      },
      owned: {},
    };
  }
  if (block === undefined && mode === "refresh") {
    return { edit: { kind: "unchanged" }, owned: {} };
  }
  const had =
    block === undefined ? [] : lines.slice(block.start + 1, block.end);
  const changes: EntryChange[] = [
    ...had
      .filter(line => line.trim() !== "" && !wanted.includes(line))
      .map(line => ({ action: "remove" as const, what: describe(line) })),
    ...wanted
      .filter(line => !had.includes(line))
      .map(line => ({ action: "add" as const, what: describe(line) })),
  ];
  const next =
    block === undefined
      ? [...lines, ...(lines.length > 0 ? [""] : []), BEGIN, ...wanted, END]
      : [
          ...lines.slice(0, block.start + 1),
          ...wanted,
          ...lines.slice(block.end),
        ];
  const owned: Owned = { [RULES]: [...wanted] };
  return {
    edit: writeOrKeep(`${next.join(eol)}${eol}`, text === undefined, changes),
    owned,
  };
}
