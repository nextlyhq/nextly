/**
 * What `nextly plugins update` does for a Labs plugin that graduated: the
 * config's import moved from the Labs package to the Official one, binding
 * the Official export to the same local name, and the Labs package taken
 * out once the Official one is in.
 *
 * @module cli/commands/plugins-update/graduation
 */
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { NextlyError } from "../../../errors/nextly-error";
import { projectPath } from "../../dry-run";
import { pluginConfigNotEditable } from "../../errors/areas/plugins";
import { pluginUpdateNextConfigImportsLabs } from "../../errors/areas/plugins-update";
import { findNextlyConfig } from "../../utils/config-loader";
import type { ResolvedAddOptions } from "../add";
import { nameOf } from "../generate-widget/bindings";
import { readProgram } from "../generate-widget/config-edit";
import { ApplyStopped, type StepDone } from "../plugins-add/apply";
import type { PackageManifest } from "../plugins-add/installed-package";
import { lineDiff, type PluginUpdatePlan } from "../plugins-add/plan";
import { NEXT_CONFIG_NAMES } from "../plugins-add/project-files";
import { readDeclaration } from "../plugins-add/registration";
import { runInstall } from "../plugins-add/run-install";
import {
  detectPackageManager,
  type PackageManager,
} from "../upgrade-packages/package-manager";

import { packageOf, sourcesIn } from "./listed-options";

/** The export a manifest's registration names, or nothing where it declares none. */
export function exportNameOf(manifest: PackageManifest): string | undefined {
  const declared = readDeclaration(manifest);
  return declared.kind === "declared"
    ? declared.registration.exportName
    : undefined;
}

/** One replacement in a text: the range it takes the place of, and what goes there. */
interface TextEdit {
  start: number;
  end: number;
  text: string;
}

/** What moving an import names: the two packages, and the export each gives the plugin as. */
export interface ImportMove {
  from: string;
  to: string;
  fromExport: string | undefined;
  toExport: string | undefined;
}

type ProgramImport = Extract<
  Exclude<ReturnType<typeof readProgram>, { unread: string }>["body"][number],
  { type: "ImportDeclaration" }
>;

/** Whether the move binds another export: both are known and differ. */
function renamesExport(move: ImportMove): move is ImportMove & {
  fromExport: string;
  toExport: string;
} {
  return (
    move.fromExport !== undefined &&
    move.toExport !== undefined &&
    move.fromExport !== move.toExport
  );
}

/** Whether `binding` is the plugin's: the default import, or the named one, as the Labs package gives it. */
function isPluginBinding(
  binding: ProgramImport["specifiers"][number],
  fromExport: string
): boolean {
  return binding.type === "ImportDefaultSpecifier"
    ? fromExport === "default"
    : binding.type === "ImportSpecifier" &&
        nameOf(binding.imported) === fromExport;
}

/**
 * The import clause with the plugin bound from the other export under the
 * same local name: a default import becomes `{ toExport as local }`, a named
 * one `toExport as local`, or the default import where the Official package
 * gives the plugin as its default. Nothing for a clause it can't rewrite: a
 * namespace import, or a default the file already imports beside it.
 */
function movedClause(
  node: ProgramImport,
  text: string,
  move: ImportMove & { fromExport: string; toExport: string }
): string | undefined {
  if (node.specifiers.some(each => each.type === "ImportNamespaceSpecifier")) {
    return undefined;
  }
  const isPlugin = (each: ProgramImport["specifiers"][number]) =>
    isPluginBinding(each, move.fromExport);
  const local = node.specifiers.find(isPlugin)?.local.name;
  const others = node.specifiers.filter(each => !isPlugin(each));
  const otherDefault = others.find(
    each => each.type === "ImportDefaultSpecifier"
  )?.local.name;
  const named = others
    .filter(each => each.type === "ImportSpecifier")
    .map(each => text.slice(each.start ?? 0, each.end ?? 0));
  if (local === undefined) return clauseOf(otherDefault, named);
  if (move.toExport !== "default") {
    return clauseOf(otherDefault, [`${move.toExport} as ${local}`, ...named]);
  }
  return otherDefault === undefined ? clauseOf(local, named) : undefined;
}

/** An import clause from its default binding and its named ones. */
function clauseOf(defaultName: string | undefined, named: string[]): string {
  return [
    ...(defaultName === undefined ? [] : [defaultName]),
    ...(named.length === 0 ? [] : [`{ ${named.join(", ")} }`]),
  ].join(", ");
}

/** Where a node starts and ends in the text, 0 where the parser gave none. */
function spanOf(node: { start?: number | null; end?: number | null }): {
  start: number;
  end: number;
} {
  return { start: node.start ?? 0, end: node.end ?? 0 };
}

/**
 * The edits that move one import: its source, and, where the two packages
 * give the plugin as different exports, its clause, so it binds the Official
 * export to the same local name and the `plugins` entry stays as it is.
 */
function importEdits(
  node: ProgramImport,
  text: string,
  move: ImportMove
): TextEdit[] {
  const source = spanOf(node.source);
  const quote = text[source.start] === "'" ? "'" : '"';
  const to = `${quote}${move.to}${quote}`;
  // A type import moves by its source: the Labs package is taken out, and
  // which types the Official one names is its own.
  const clause =
    renamesExport(move) && node.importKind !== "type"
      ? movedClause(node, text, move)
      : undefined;
  // A side-effect import (`import "pkg"`) binds nothing: its source alone moves.
  if (clause === undefined || clause === "") return [{ ...source, text: to }];
  return [
    {
      start: spanOf(node).start,
      end: source.end,
      text: `import ${clause} from ${to}`,
    },
  ];
}

/**
 * The config with every import from `from` moved to `to`, type imports
 * included, the export renamed where the two packages name it differently
 * and the local name kept, so the `plugins` entry stays as it is. Nothing where the file
 * imports nothing from `from`, or can't be read.
 */
export function movedImport(
  input: ImportMove & {
    text: string;
    parser: Parameters<typeof readProgram>[1];
  }
): string | undefined {
  const program = readProgram(input.text, input.parser);
  if ("unread" in program) return undefined;
  const imports = program.body.filter(
    (node): node is ProgramImport =>
      node.type === "ImportDeclaration" && node.source.value === input.from
  );
  if (imports.length === 0) return undefined;
  const edits = imports
    .flatMap(node => importEdits(node, input.text, input))
    .sort((a, b) => b.start - a.start);
  return edits.reduce(
    (text, edit) =>
      `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`,
    input.text
  );
}

/** The config file the run edits: the one `--config` names, or the project's. */
export function configFileOf(cwd: string, options: ResolvedAddOptions) {
  return options.config === undefined
    ? findNextlyConfig(cwd)
    : resolve(cwd, options.config);
}

/** The import line a person writes in place of the Labs one, for a config the edit can't read. */
function movedImportLines(to: string, toExport: string | undefined): string[] {
  const binding =
    toExport === undefined || toExport === "default"
      ? "plugin"
      : `{ ${toExport} }`;
  return [`import ${binding} from "${to}";`];
}

/** What the run knows of a graduation: the Labs and Official packages and their exports. */
export type Graduation = ImportMove;

/** The project's config as it is, and as the graduation's import move leaves it. */
async function movedConfig(
  graduation: Graduation,
  cwd: string,
  options: ResolvedAddOptions
): Promise<{
  file: string | undefined;
  text: string | undefined;
  after: string | undefined;
}> {
  const file = configFileOf(cwd, options);
  const text =
    file === undefined
      ? undefined
      : await readFile(file, "utf8").catch(() => undefined);
  const { parse } = await import("@babel/parser");
  const after =
    text === undefined
      ? undefined
      : movedImport({ text, parser: parse, ...graduation });
  return { file, text, after };
}

/** The config section of a graduation's plan: the import moving, as a diff, or the lines by hand. */
export async function graduationConfig(
  graduation: Graduation,
  cwd: string,
  options: ResolvedAddOptions
): Promise<PluginUpdatePlan["config"]> {
  const { file, text, after } = await movedConfig(graduation, cwd, options);
  const shown = file === undefined ? null : projectPath(cwd, file);
  if (text === undefined || after === undefined) {
    return {
      file: shown,
      change: "by-hand",
      entry: null,
      diff: [],
      byHand: movedImportLines(graduation.to, graduation.toExport),
      reason: `${shown ?? "nextly.config.ts"} has no import from ${graduation.from} the edit can read`,
    };
  }
  return {
    file: shown,
    change: "move",
    entry: null,
    diff: lineDiff(text, after),
    byHand: [],
    reason: null,
  };
}

/** The arguments that take `name` out of the project with `pm`. */
function removeArgs(pm: PackageManager, name: string): string[] {
  return [pm === "npm" ? "uninstall" : "remove", name];
}

/** Takes the Labs package out of the project, once the Official one is in. */
export async function takeOut(
  name: string,
  cwd: string,
  ran: { install: boolean }
): Promise<void> {
  const pm = detectPackageManager(cwd).manager;
  ran.install = true;
  const run = await runInstall(pm, removeArgs(pm, name), cwd);
  if (run.stopped) throw new ApplyStopped();
  if (run.code !== 0) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${pm} could not take ${name} out (exit code ${run.code}).`,
    });
  }
}

/** A graduation's config step: the plugin's import moved to the Official package. */
export async function moveImport(
  graduation: Graduation,
  cwd: string,
  options: ResolvedAddOptions
): Promise<StepDone> {
  const { file, after } = await movedConfig(graduation, cwd, options);
  if (file === undefined || after === undefined) {
    throw pluginConfigNotEditable(
      `No import from ${graduation.from} could be read`,
      movedImportLines(graduation.to, graduation.toExport),
      graduation.to
    );
  }
  await writeFile(file, after);
  return {
    outcome: "done",
    detail: `${projectPath(cwd, file)} imports the plugin from ${graduation.to}`,
  };
}

/** The module names a call loads by a plain string: `require("x")`, `import("x")`. */
function calledSources(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(calledSources);
  if (typeof node !== "object" || node === null) return [];
  const each = node as {
    type?: unknown;
    callee?: { type?: unknown; name?: unknown };
    arguments?: { type?: unknown; value?: unknown }[];
  };
  const loads =
    each.type === "CallExpression" &&
    (each.callee?.type === "Import" ||
      (each.callee?.type === "Identifier" && each.callee.name === "require"));
  const [first] = each.arguments ?? [];
  const own =
    loads && first?.type === "StringLiteral" && typeof first.value === "string"
      ? [first.value]
      : [];
  return [
    ...own,
    ...Object.entries(node).flatMap(([key, value]) =>
      key.endsWith("Comments") ? [] : calledSources(value)
    ),
  ];
}

/**
 * Whether a `next.config` file's text loads anything from `from`: an
 * import, a re-export or a require of the package or one of its subpaths.
 * A file that can't be parsed is read by its text, naming the package in
 * quotes, so a doubt refuses rather than breaks the build.
 */
function loadsPackage(
  text: string,
  from: string,
  parser: Parameters<typeof readProgram>[1]
): boolean {
  const program = readProgram(text, parser);
  if ("unread" in program) {
    return [`"${from}`, `'${from}`, `\`${from}`].some(quoted =>
      text.includes(quoted)
    );
  }
  return [...sourcesIn(program), ...calledSources(program.body)].some(
    source => packageOf(source) === from
  );
}

/**
 * Refuses a graduation before anything changes where a `next.config` file
 * of the project loads the Labs package, such as a wrapper it declared: the
 * update moves only the config's import, takes the Labs package out, and
 * the Next.js build would then fail to find it.
 *
 * @throws CliError PLUGIN_UPDATE_NEXT_CONFIG_IMPORTS_LABS
 */
export async function refuseLabsInNextConfig(
  cwd: string,
  graduation: Pick<Graduation, "from" | "to">
): Promise<void> {
  const { parse } = await import("@babel/parser");
  for (const name of NEXT_CONFIG_NAMES) {
    const text = await readFile(join(cwd, name), "utf8").catch(() => undefined);
    if (text !== undefined && loadsPackage(text, graduation.from, parse)) {
      throw pluginUpdateNextConfigImportsLabs({ file: name, ...graduation });
    }
  }
}
