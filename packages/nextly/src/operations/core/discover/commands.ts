/**
 * `nextly commands [words...] [--search <words>]`: every command the project offers, as a person
 * reads it (grouped, one line each) or, with `--json`, as the commands document an agent reads
 * (`document.ts`). Words after it show that one command in full, its schemas included, or the
 * commands under a group; `--search` lists the commands whose words, summary or description match,
 * best first.
 *
 * Project work: it reads the project's configuration and Nextly's own declarations, never a
 * site's data, opens no database and writes nothing. Outside a project it lists core's commands
 * and says that content and plugin commands appear inside one.
 *
 * @module operations/core/discover/commands
 * @experimental
 */
import { z } from "zod";

import { nearestNames } from "../../../cli/render/nearest-names";
import type { GroupAlias } from "../../../cli/render/program-commands";
import { NextlyError } from "../../../errors/nextly-error";
import { defineOperation } from "../../definition";

import { commandGroups, projectCatalogue } from "./catalogue";
import {
  CommandsDocumentSchema,
  type CommandEntry,
  type CommandsDocument,
} from "./document";
import { searchCommands } from "./search";

/** Why the discovery commands need no permission. */
export const DISCOVERY_PERMISSION = {
  kind: "project",
  reason:
    "Reads only the project's configuration and Nextly's own declarations, never a site's data, and writes nothing.",
} as const;

/** Changes nothing, reaches nothing outside, spends no AI. */
export const READS_ONLY = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

const INPUT = z.object({
  words: z
    .array(z.string())
    .optional()
    .describe("The words of one command, or of a group, to show"),
  search: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Words to find commands by, in their words, summary or description"
    ),
});

/** Whether `entry` answers to exactly `words`, by its name or an old one. */
function answersTo(entry: CommandEntry, words: readonly string[]): boolean {
  const same = (other: readonly string[]) =>
    other.length === words.length &&
    other.every((word, index) => word === words[index]);
  if (same(entry.command)) return true;
  return entry.kind === "operation"
    ? entry.aliases.some(alias => same(alias.command))
    : entry.aliases.some(same);
}

/** Whether `entry`'s words start with `words`: it is in that group. */
function under(entry: CommandEntry, words: readonly string[]): boolean {
  return (
    entry.command.length > words.length &&
    words.every((word, index) => entry.command[index] === word)
  );
}

/**
 * The entries `words` names: the one command that answers to them, else every command under them
 * as a group. Refused, naming the nearest commands, where they name neither.
 */
function named(
  entries: readonly CommandEntry[],
  words: readonly string[]
): CommandEntry[] {
  const exact = entries.find(entry => answersTo(entry, words));
  if (exact !== undefined) return [exact];
  const group = entries.filter(entry => under(entry, words));
  if (group.length > 0) return group;
  const typed = words.join(" ");
  // Compared with the commands and groups of as many words as were typed, so `sitez` meets
  // `sites` rather than every command under it.
  const candidates = [
    ...new Set(
      entries
        .filter(entry => entry.command.length >= words.length)
        .map(entry => entry.command.slice(0, words.length).join(" "))
    ),
  ];
  const nearest = nearestNames(typed, candidates);
  throw NextlyError.invalidInput({
    message: `No command answers to "nextly ${typed}"${nearest.length > 0 ? `; the nearest: ${nearest.map(name => `"nextly ${name}"`).join(", ")}` : ""}. Its words are no command's, old name's or group's; \`nextly commands\` lists every command.`,
    logContext: { words: [...words] },
  });
}

/**
 * `words` with each word a group also answers to (`site`) put back as the group's own name
 * (`sites`), read from the program's declarations: the words the program would run.
 */
function ownWords(
  words: readonly string[],
  groupAliases: readonly GroupAlias[]
): string[] {
  const own: string[] = [];
  for (const word of words) {
    const named = groupAliases.find(
      ({ group, alias }) =>
        alias === word &&
        group.length === own.length + 1 &&
        own.every((each, index) => group[index] === each)
    );
    own.push(named?.group.at(-1) ?? word);
  }
  return own;
}

/**
 * The document narrowed to `input`'s words, then searched for `input`'s words. `groupAliases` are
 * the words groups also answer to, so the words that run a command find it too.
 */
export function narrowedDocument(
  document: CommandsDocument,
  input: z.output<typeof INPUT>,
  groupAliases: readonly GroupAlias[] = []
): CommandsDocument {
  const words = ownWords(input.words ?? [], groupAliases);
  // A list of every command carries no query.
  if (words.length === 0 && input.search === undefined) return document;
  const chosen =
    words.length > 0 ? named(document.commands, words) : document.commands;
  const found =
    input.search === undefined
      ? chosen
      : searchCommands(chosen, input.search, groupAliases);
  return {
    ...document,
    query: { words: [...words], search: input.search ?? null },
    commands: found,
  };
}

/** `left` padded to `width`, then `right`, the line's end trimmed. */
function columns(left: string, right: string, width: number): string {
  return `${left.padEnd(width)}  ${right}`.trimEnd();
}

/** Each entry as one line: its words, then its summary. */
function entryLines(
  entries: readonly CommandEntry[],
  indent: string
): string[] {
  const width = Math.max(
    ...entries.map(entry => entry.command.join(" ").length)
  );
  return entries.map(entry =>
    columns(
      `${indent}${entry.command.join(" ")}`,
      entry.summary,
      width + indent.length
    )
  );
}

/** The heading of a section of the listing. */
function sectionHeading(section: string, plugin: string | undefined): string {
  if (section === "plugin") return `Plugin ${plugin ?? ""}`.trimEnd();
  return section === "content" ? "Content" : "Core";
}

/** The listing: each section's heading, then its commands, one line each. */
function listingLines(document: CommandsDocument): string[] {
  const lines: string[] = [];
  let heading: string | undefined;
  const sections: { heading: string; entries: CommandEntry[] }[] = [];
  for (const group of commandGroups(document)) {
    const next = sectionHeading(group.section, group.plugin);
    if (next !== heading) {
      sections.push({ heading: next, entries: [] });
      heading = next;
    }
    const at = sections.at(-1);
    at?.entries.push(
      ...document.commands.filter(entry => entry.command[0] === group.word)
    );
  }
  for (const section of sections) {
    if (lines.length > 0) lines.push("");
    lines.push(section.heading, ...entryLines(section.entries, "  "));
  }
  return lines;
}

/** The usage of `entry`: `nextly`, its words, then the words it takes. */
function usageOf(entry: CommandEntry): string {
  if (entry.kind === "command") {
    return `nextly ${entry.command.join(" ")} ${entry.usage}`.trimEnd();
  }
  const properties = entry.input?.properties;
  const args = entry.arguments.map(name => {
    const field: unknown =
      typeof properties === "object" && properties !== null
        ? (properties as Record<string, unknown>)[name]
        : undefined;
    const list =
      typeof field === "object" &&
      field !== null &&
      (field as { type?: unknown }).type === "array";
    return list ? `[${name}...]` : `<${name}>`;
  });
  return ["nextly", ...entry.command, ...args, "[options]"].join(" ");
}

/** `value` as indented JSON, each line under `indent`. */
function jsonLines(value: unknown, indent: string): string[] {
  return JSON.stringify(value, null, 2)
    .split("\n")
    .map(line => `${indent}${line}`);
}

/** A command registered by hand in full: its usage, summary, other names and flags. */
function handLines(
  entry: Extract<CommandEntry, { kind: "command" }>
): string[] {
  const aliases =
    entry.aliases.length > 0
      ? [
          `Also: ${entry.aliases.map(alias => `nextly ${alias.join(" ")}`).join(", ")}`,
        ]
      : [];
  const flags =
    entry.flags.length > 0
      ? [
          "",
          "Flags:",
          ...entry.flags.map(flag =>
            columns(`  ${flag.flags}`, flag.description, 30)
          ),
        ]
      : [];
  return [
    usageOf(entry),
    entry.summary,
    "",
    "Not on the operation list yet: it declares no schemas, level or doors.",
    ...aliases,
    ...flags,
  ];
}

type OperationEntry = Extract<CommandEntry, { kind: "operation" }>;

/** The permission an operation needs, or why it needs none. */
function permissionText(entry: OperationEntry): string {
  // Made from the collection or Single a run names, so it is shown by its shape.
  if (entry.permission.action !== undefined) {
    return `${entry.permission.action}-<the collection or Single named>`;
  }
  return (
    entry.permission.name ??
    `none (${entry.permission.kind}): ${entry.permission.reason ?? ""}`
  );
}

/** What an operation declares, one fact a line: its level, effects, doors, and the rest. */
function factLines(entry: OperationEntry): string[] {
  const effects = Object.entries(entry.effects)
    .filter(([, on]) => on)
    .map(([effect]) => effect);
  const oldNames = entry.aliases.map(
    alias =>
      `nextly ${alias.command.join(" ")} (may stop working from ${alias.removableFrom})`
  );
  const rows: [string, string][] = [
    ["Level", entry.level],
    ...entry.raises.map((rule): [string, string] => [
      "",
      `raised to ${rule.level} ${rule.when}`,
    ]),
    ["Effects", effects.length > 0 ? effects.join(", ") : "none"],
    ["Doors", entry.doors.join(", ")],
    [
      "AI apps",
      entry.chatExposed
        ? "may see it"
        : entry.codingTools === true
          ? "may not see it; a coding tool may use it, through nextly mcp"
          : "may not see it",
    ],
    ["Permission", permissionText(entry)],
    ["Dry run", entry.dryRun ? "yes (--dry-run)" : "no"],
    ["Tool name", entry.toolName],
    ["Source", entry.source.kind === "core" ? "core" : entry.source.name],
    ["Stability", entry.stability],
    ...(oldNames.length > 0
      ? [["Old names", oldNames.join(", ")] as [string, string]]
      : []),
    ...(entry.docs === null ? [] : [["Docs", entry.docs] as [string, string]]),
  ];
  return rows.map(([name, value]) => columns(name, value, 10));
}

/** An operation in full: its usage, summary, description, facts, examples, codes and schemas. */
function operationLines(entry: OperationEntry): string[] {
  return [
    usageOf(entry),
    entry.summary,
    "",
    entry.description,
    "",
    ...factLines(entry),
    "",
    "Examples:",
    ...entry.examples.flatMap(example => [
      `  ${example.summary}`,
      `    ${JSON.stringify(example.input)}`,
    ]),
    "",
    "Exit codes:",
    ...entry.exitCodes.map(({ code, meaning }) => `  ${code} ${meaning}`),
    "",
    "Input (JSON Schema):",
    ...jsonLines(entry.input, "  "),
    "",
    "Output (JSON Schema):",
    ...jsonLines(entry.output, "  "),
  ];
}

/** The closing lines: the document's notes, then how to see more. */
function closingLines(document: CommandsDocument): string[] {
  return [
    "",
    ...document.notes,
    "Show one in full: nextly commands <words>. Find by words: nextly commands --search <words>. As JSON: add --json.",
  ];
}

/** The one command a run's words named, where they named one rather than a group. */
function namedCommand(document: CommandsDocument): CommandEntry | undefined {
  const words = document.query?.words ?? [];
  const [only] = document.commands;
  if (document.commands.length !== 1 || only === undefined) return undefined;
  return words.length > 0 && answersTo(only, words) ? only : undefined;
}

/** The commands a search found, best first, or that it found none. */
function searchLines(document: CommandsDocument, search: string): string[] {
  const count = document.commands.length;
  if (count === 0) return [`No command matches "${search}".`];
  return [
    `${count} ${count === 1 ? "command matches" : "commands match"} "${search}", best first:`,
    ...entryLines(document.commands, "  "),
  ];
}

/**
 * The text of a run: one command in full where the words named one; else the commands found by a
 * search, best first; else the listing, grouped.
 */
function commandsText(document: CommandsDocument): string[] {
  const one = namedCommand(document);
  if (one !== undefined) {
    return one.kind === "command" ? handLines(one) : operationLines(one);
  }
  const search = document.query?.search ?? null;
  return [
    ...(search === null
      ? listingLines(document)
      : searchLines(document, search)),
    ...closingLines(document),
  ];
}

export const commandsListOperation = defineOperation({
  id: "commands.list",
  version: 1,
  command: ["commands"],
  aliases: [],
  summary: "List every command, show one in full, or find commands by words",
  description:
    "Lists every command the project offers: core's, the project's content commands and its plugins', each with its summary; with --json, the commands document, in which each command carries its ID, words, old names, summary, description, input and output JSON Schemas, risk level, effects, doors, whether AI apps may see it, permission, examples, exit codes, docs link, source, stability and agent tool name. Words after it show that one command in full, or the commands of a group; --search finds commands by words. Reads the project's configuration and Nextly's own declarations; opens no database and changes nothing. Outside a project it lists core's commands. Call it first to learn what a project can do.",
  input: INPUT,
  output: CommandsDocumentSchema,
  level: "read",
  showsSiteData: false,
  effects: READS_ONLY,
  doors: ["local"],
  permission: DISCOVERY_PERMISSION,
  dryRun: false,
  long: false,
  positional: ["words"],
  examples: [
    { summary: "Every command, grouped", input: {} },
    { summary: "One command in full", input: { words: ["sites", "add"] } },
    { summary: "Commands about migrations", input: { search: "migration" } },
  ],
  exitCodes: [],
  source: { kind: "core" },
  stability: "experimental",
  run: async (context, input) => {
    // The project's commands, by the configuration file `--config` names where one is named.
    const { document, groupAliases } = await projectCatalogue(
      process.cwd(),
      context.configPath
    );
    return narrowedDocument(document, input, groupAliases);
  },
  text: document => commandsText(document),
});
