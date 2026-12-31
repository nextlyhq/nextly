/**
 * What a bare `nextly` shows: the project and the database it would use on one line, then the
 * command groups (content from the schema first, then core's, then each plugin's), then how to get
 * help and JSON. `nextly info` is the fuller status; `nextly commands` lists every command.
 *
 * The groups are read from the same catalogue `nextly commands` lists, so the two never differ.
 * Inside a project its configuration is loaded, for the plugins' groups; no database is opened.
 *
 * @module cli/render/overview
 * @experimental
 */
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import type { CommandGroup } from "../../operations/core/discover/catalogue";
import { databaseText } from "../database-target";
import { runDatabaseTarget } from "../environment";

/** How a bare `nextly` ends: where to go next. */
const OVERVIEW_HINT =
  "Help for one: nextly <command> --help · Every command: nextly commands · As JSON: nextly commands --json · Versions and target: nextly info";

/** Whether `argv` (node, the script, then the words) runs `nextly` with nothing after it. */
export function isBareRun(argv: readonly string[]): boolean {
  return argv.length <= 2;
}

/** The project's name: its `package.json` name, or its folder's. */
function projectName(folder: string): string {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8")
    );
    const name =
      typeof manifest === "object" && manifest !== null
        ? (manifest as { name?: unknown }).name
        : undefined;
    if (typeof name === "string" && name.length > 0) return name;
  } catch {
    // No readable manifest: the folder's name stands for the project.
  }
  return basename(folder);
}

/** The database the run would use, in the words its line uses, and where it is. */
function targetText(): string {
  const database = runDatabaseTarget();
  if (database === undefined || database.kind === "none") {
    return "no database set (DATABASE_URL)";
  }
  return `${databaseText(database)} (${database.place === "local" ? "on this machine" : "LIVE"})`;
}

/** The heading of a section. */
function sectionHeading(section: CommandGroup["section"]): string {
  if (section === "content") return "Content";
  return section === "core" ? "Core" : "Plugins";
}

/** A group's line: its word, then its help line, or the words under it where it has none. */
function groupLine(group: CommandGroup, width: number): string {
  const under = group.commands
    .filter(words => words.length > 1)
    .map(words => words.slice(1).join(" "));
  const text = group.summary ?? (under.length > 0 ? under.join(" | ") : "");
  const from = group.plugin === undefined ? "" : ` (${group.plugin})`;
  return `  ${group.word.padEnd(width)}  ${text}${from}`.trimEnd();
}

/** The overview's lines for the folder `folder`, given whether it holds a project and its groups. */
function overviewLines(args: {
  folder: string;
  project: boolean;
  groups: readonly CommandGroup[];
}): string[] {
  const first = args.project
    ? `${projectName(args.folder)} · ${targetText()}`
    : `No Nextly project in ${args.folder}: core's commands only. Content and plugin commands appear inside a project.`;
  const lines = [first];
  const width = Math.max(0, ...args.groups.map(group => group.word.length));
  let heading: string | undefined;
  for (const group of args.groups) {
    const next = sectionHeading(group.section);
    if (next !== heading) {
      lines.push("", next);
      heading = next;
    }
    lines.push(groupLine(group, width));
  }
  return [...lines, "", OVERVIEW_HINT];
}

/**
 * Writes the overview of the folder this run is in to standard output.
 *
 * @experimental
 */
export async function showOverview(folder: string): Promise<void> {
  const { commandGroups, projectCatalogue } = await import(
    "../../operations/core/discover/catalogue"
  );
  const catalogue = await projectCatalogue(folder);
  const lines = overviewLines({
    folder,
    project: catalogue.document.scope.kind === "project",
    groups: commandGroups(catalogue.document, catalogue.topLevel),
  });
  process.stdout.write(`${lines.join("\n")}\n`);
}
