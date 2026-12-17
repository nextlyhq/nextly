/**
 * What `nextly plugins update` reads of the site's config without loading
 * it: the packages it imports, and the options a plugin's entry gives.
 *
 * An update never edits the plugin's entry in the config. The newer version
 * is checked with the options the entry sets, a plain value as written; a
 * newer version that asks for an option the entry does not set at all is
 * refused before anything is installed, with what to add.
 *
 * @module cli/commands/plugins-update/listed-options
 */
import { readFile } from "node:fs/promises";

import { projectPath } from "../../dry-run";
import { pluginUpdateOptionNotSet } from "../../errors/areas/plugins-update";
import { readProgram } from "../generate-widget/config-edit";
import { listedOptions } from "../plugins-add/config-registration";
import type { PackageManifest } from "../plugins-add/installed-package";
import {
  readDeclaration,
  type InstallOption,
} from "../plugins-add/registration";

/** The plugin's entry in the config, and the options it gives as plain values. */
export type ListedOptions = ReturnType<typeof listedOptions>;

/**
 * The entry of `packageName`'s plugin in `file`, read without loading it;
 * nothing where the file is missing, can't be read or does not list it.
 */
export async function listedOptionsIn(input: {
  file: string | undefined;
  packageName: string;
  exportName: string | undefined;
}): Promise<ListedOptions> {
  if (input.file === undefined) return undefined;
  const text = await readFile(input.file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { parse } = await import("@babel/parser");
  return listedOptions({ ...input, text, parser: parse });
}

/**
 * The value an option set by an expression is checked with: a stand-in of
 * its format. The add's declaration check calls the plugin with its
 * options to read its definition; the config keeps the expression, which
 * the add's load and health checks then run the newer version with.
 */
function standIn(name: string, option: InstallOption): string {
  return option.format === "url" ? "https://example.com" : `<${name}>`;
}

/**
 * Each option `manifest` asks for, as `<name>=<value>`, for the add's checks
 * and its apply in a process of its own: a plain value as the entry writes
 * it, so it is checked as given, and a stand-in for one the entry sets in
 * any other way (an expression, a variable, an object built elsewhere). An
 * option the entry does not set at all refuses the update, naming each. An
 * entry the update can't find (one listed through a file of the project's
 * own) is taken to set every option, as the load and health checks then
 * show.
 */
export function optionsToCheckWith(input: {
  listed: ListedOptions;
  manifest: PackageManifest;
  cwd: string;
  file: string | undefined;
  name: string;
}): string[] {
  const declared = readDeclaration(input.manifest);
  if (declared.kind !== "declared") return [];
  const options = declared.registration.options;
  const { listed } = input;
  const sets = (option: string) =>
    listed === undefined ||
    listed.unread === "all" ||
    listed.values[option] !== undefined ||
    listed.unread.includes(option);
  const missing = Object.keys(options).filter(option => !sets(option));
  if (missing.length > 0) {
    throw pluginUpdateOptionNotSet({
      name: input.name,
      version:
        typeof input.manifest.version === "string"
          ? input.manifest.version
          : "",
      file:
        input.file === undefined
          ? "nextly.config.ts"
          : projectPath(input.cwd, input.file),
      local: listed?.local ?? declared.registration.localName,
      options: missing,
    });
  }
  return Object.entries(options).map(
    ([option, asked]) =>
      `${option}=${listed?.values[option] ?? standIn(option, asked)}`
  );
}

/**
 * The packages `file` imports a value from, read without loading it: the
 * plugins a site registers come from these. Nothing where the file is
 * missing or can't be read.
 */
export async function importedPackages(
  file: string | undefined
): Promise<ReadonlySet<string> | undefined> {
  if (file === undefined) return undefined;
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return undefined;
  const { parse } = await import("@babel/parser");
  const program = readProgram(text, parse);
  if ("unread" in program) return undefined;
  return new Set(
    program.body.flatMap(node =>
      node.type === "ImportDeclaration" && node.importKind !== "type"
        ? [node.source.value]
        : []
    )
  );
}
