/**
 * Nextly's command rules for Codex, in the project's `.codex/rules/nextly.rules`: an `allow` rule
 * for each command that changes nothing and a `prompt` rule for each command that changes
 * something on a saved site. Codex's rules match the start of a command's arguments, so they
 * can't ask only when `--site` is given: the prompt rules ask before those commands on this
 * machine too. (Codex runs an `allow`ed command outside its sandbox without asking.)
 *
 * Codex loads a project's rules only once the person trusts the project, and its rules feature is
 * marked experimental. Nextly keeps its rules between two marker comments: a refresh replaces what
 * is between them, and a rule the person writes in the file outside them stays as it was.
 *
 * @module cli/agents-setup/codex-rules
 * @experimental
 */
import type { EntryChange, FileEdit } from "../agents/mcp-files/file-edit";
import { writeOrKeep } from "../agents/mcp-files/file-edit";

import type { RuleSets } from "./rule-sets";
import { codexPattern } from "./rule-spellings";

/** The marker lines around Nextly's rules. */
const BEGIN =
  "# nextly agents setup: begin. `nextly agents setup --refresh` rewrites the rules up to the end marker; keep your own rules outside them.";
const END = "# nextly agents setup: end";

/** Why each kind of rule is there, as Codex shows it beside its prompt. */
const JUSTIFICATION = {
  allow: "Nextly: this command changes nothing",
  prompt: "Nextly: this command changes a live site when run with --site",
} as const;

/** One rule's line. */
function ruleLine(words: string, decision: "allow" | "prompt"): string {
  const pattern = codexPattern(words)
    .map(word => JSON.stringify(word))
    .join(", ");
  return `prefix_rule(pattern = [${pattern}], decision = ${JSON.stringify(decision)}, justification = ${JSON.stringify(JUSTIFICATION[decision])})`;
}

/** The rules Nextly wants, one line each. */
export function codexRuleLines(sets: RuleSets): readonly string[] {
  return [
    ...sets.reads.map(words => ruleLine(words, "allow")),
    ...sets.siteChanges.map(words => ruleLine(words, "prompt")),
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

/** The lines of `text` and where Nextly's block sits in them, or undefined without both markers. */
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
 * The edit that brings Codex's project rules `text` (undefined where there is none) in step with
 * Nextly's rules from `sets`.
 */
export function editCodexRules(
  text: string | undefined,
  sets: RuleSets
): FileEdit {
  const eol = text?.includes("\r\n") === true ? "\r\n" : "\n";
  const lines = text === undefined ? [] : text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop();
  const wanted = codexRuleLines(sets);
  const block = blockIn(lines);
  if (block === undefined && (lines.includes(BEGIN) || lines.includes(END))) {
    return {
      kind: "unreadable",
      reason: "one of Nextly's marker lines in it is missing or out of order",
    };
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
  return writeOrKeep(`${next.join(eol)}${eol}`, text === undefined, changes);
}
