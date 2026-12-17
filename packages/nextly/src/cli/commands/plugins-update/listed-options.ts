/**
 * What `nextly plugins update` reads of the site's config without loading
 * it: the packages it imports, and the options a plugin's entry gives.
 *
 * The options it checks a newer version with are the
 * values the plugin's entry in the site's config gives, as written. An
 * update never edits that entry, so a newer version that asks for an option
 * the entry does not give as a plain value is refused before anything is
 * installed, with what to set.
 *
 * @module cli/commands/plugins-update/listed-options
 */
import { readFile } from "node:fs/promises";

import { projectPath } from "../../dry-run";
import { pluginUpdateOptionNotSet } from "../../errors/areas/plugins-update";
import { readProgram } from "../generate-widget/config-edit";
import { listedOptions } from "../plugins-add/config-registration";
import type { PackageManifest } from "../plugins-add/installed-package";
import { readDeclaration } from "../plugins-add/registration";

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
 * Each option `manifest` asks for, as `<name>=<value>` from the entry, for
 * the add's checks and its apply in a process of its own. One the entry
 * does not give as a plain value refuses the update, naming each.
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
  const asked = Object.keys(declared.registration.options);
  const { listed } = input;
  const missing = asked.filter(
    option =>
      listed === undefined ||
      listed.unread === "all" ||
      listed.values[option] === undefined
  );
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
  return asked.map(option => `${option}=${listed?.values[option] ?? ""}`);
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
