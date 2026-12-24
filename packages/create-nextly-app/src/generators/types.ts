import { readFile } from "node:fs/promises";
import path from "path";

import type { Expression, Node, ObjectExpression } from "@babel/types";
import fs from "fs-extra";

import type { ProjectInfo } from "../types";

import type { GeneratedFiles } from "./generated-files";
import {
  ADMIN_COMPONENT_MAP_FILES,
  type MediaRouteTemplates,
} from "./media-routes";
import {
  configObject,
  exportedValue,
  mayHide,
  parseBody,
  propertyValue,
} from "./next-config";
import { nothingYet, writeNew } from "./write-new";

/**
 * Where the generated types file goes, relative to the project root: under
 * src/ when the app keeps its code there, at the root when it does not. The
 * config names this path and the types step creates it, so both read it here.
 */
export function typesOutputFile(projectInfo: ProjectInfo): string {
  const baseDir = projectInfo.srcDir ? "./src" : ".";
  return `${baseDir}/types/generated/nextly-types.ts`;
}

/** The generator's own `typescript.outputFile` default, before it fits it to the app's layout. */
const GENERATOR_DEFAULT_TYPES_FILE = "./src/types/generated/nextly-types.ts";

/**
 * The file `nextly generate:types` writes the project's types to, resolved as
 * the generator resolves it: the `typescript.outputFile` that
 * `nextly.config.ts` names, or the generator's default where it names none,
 * and that default without its `src/` in an app that keeps its code at the
 * root (as Next.js decides it: a root `app/` or `pages/` wins over `src/`).
 * Relative to the project, or absolute where the config names an absolute
 * path. A config the person wrote before adding Nextly may name another
 * place, and that place is the one the types step reads and generation
 * writes.
 *
 * Read from the config's syntax, so a comment naming an earlier path is no
 * answer. Undefined where the config sets the path any other way than a
 * string written in place (a variable, a call, a spread), or does not parse:
 * the file generation would write cannot be told, so no file is checked in
 * its place and none is written over.
 */
export async function configuredTypesFile(
  cwd: string
): Promise<string | undefined> {
  let text = "";
  try {
    text = await readFile(path.join(cwd, "nextly.config.ts"), "utf-8");
  } catch (error) {
    // No config: the generator runs on its defaults. A config there that
    // cannot be read says nothing this can rely on.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
  }
  const named = namedTypesFile(text);
  if (named === undefined) return undefined;
  const configured = named ?? GENERATOR_DEFAULT_TYPES_FILE;
  const fitted =
    configured === GENERATOR_DEFAULT_TYPES_FILE && !(await usesSrcLayout(cwd))
      ? configured.replace(/^(\.\/)?src\//, "$1")
      : configured;
  return path.posix.normalize(fitted);
}

/** Whether the app keeps its code under `src/`, as Next.js and the generator decide it. */
async function usesSrcLayout(cwd: string): Promise<boolean> {
  const rootApp =
    (await fs.pathExists(path.join(cwd, "app"))) ||
    (await fs.pathExists(path.join(cwd, "pages")));
  return !rootApp && (await fs.pathExists(path.join(cwd, "src")));
}

/**
 * The path a config's `typescript.outputFile` names: null where the config
 * names none, so the generator's default applies; undefined where the config
 * does not parse, its object cannot be read where it is written, or the
 * setting, or the settings holding it, could be set where they cannot be
 * seen (a spread, a computed key, an accessor). Read with the readers the
 * Next config step uses, so both configs are read one way.
 *
 * Only `defineConfig`'s call is read through: any other call may set the
 * path itself, and the file it writes could then not be told.
 */
function namedTypesFile(configText: string): string | null | undefined {
  const body = parseBody(configText, "nextly.config.ts");
  if (body === null) return undefined;
  const exported = exportedValue(body);
  if (typeof exported === "string") return undefined;
  const value = definedConfig(exported);
  const config = value ? configObject(value, body, 0, false) : undefined;
  if (config === undefined || typeof config === "string") return undefined;
  const settings = settingOf(config, "typescript");
  if (settings === null || settings === undefined) return settings;
  if (settings.type !== "ObjectExpression") return undefined;
  const outputFile = settingOf(settings, "outputFile");
  if (outputFile === null || outputFile === undefined) return outputFile;
  return stringInPlace(outputFile);
}

/**
 * The value a config exports with `defineConfig`'s call read through: the
 * one argument `defineConfig({ ... })` is handed, or the exported value as it
 * is when it is no call to `defineConfig`. Undefined for a `defineConfig`
 * call handed anything else.
 */
function definedConfig(exported: Expression): Expression | undefined {
  if (
    exported.type !== "CallExpression" ||
    exported.callee.type !== "Identifier" ||
    exported.callee.name !== "defineConfig"
  ) {
    return exported;
  }
  const [only, ...rest] = exported.arguments;
  return rest.length === 0 &&
    only !== undefined &&
    only.type !== "SpreadElement" &&
    only.type !== "ArgumentPlaceholder"
    ? only
    : undefined;
}

/**
 * The value `name` has in an object written in place: null where it has
 * none; undefined where a property could set it unseen.
 */
function settingOf(
  object: ObjectExpression,
  name: string
): Node | null | undefined {
  if (object.properties.some(property => mayHide(property, [name]))) {
    return undefined;
  }
  return propertyValue(object, name) ?? null;
}

/** A string written in place: a string, or a template with no placeholder in it. */
function stringInPlace(value: Node): string | undefined {
  if (value.type === "StringLiteral") return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/**
 * The folder the generated files go in, relative to the project root, as
 * {@link typesOutputFile} names it: the admin layout and page import the
 * component map from here.
 */
export function typesOutputFolder(projectInfo: ProjectInfo): string {
  return path.posix.dirname(path.posix.normalize(typesOutputFile(projectInfo)));
}

/**
 * Create the types directory structure for generated TypeScript types.
 * This mirrors what `nextly init` does - creates the directory and a placeholder file.
 * The actual types are generated when running `next dev` (which boots Nextly
 * and emits types lazily) or `npx nextly generate:types`.
 */
export async function generateTypesDirectory(
  cwd: string,
  projectInfo: ProjectInfo,
  templates: MediaRouteTemplates
): Promise<GeneratedFiles> {
  const files = nothingYet();
  const typesFile = path.posix.normalize(typesOutputFile(projectInfo));
  const typesDir = typesOutputFolder(projectInfo);
  // A .gitkeep so the directory is tracked, and a placeholder until the first
  // `next dev` or `nextly generate:types` writes the real types. Either one
  // already there is kept.
  await writeNew(cwd, `${typesDir}/.gitkeep`, "", files, {
    why: "it is already there",
  });
  const placeholderContent = `/**
 * Nextly Generated Types
 *
 * This file will be auto-generated when you run:
 *   next dev          (Nextly emits types on first boot)
 *   npx nextly generate:types
 *
 * Do not edit this file manually - it will be overwritten.
 */

// Types will be generated here after running next dev
export {};
`;
  await writeNew(cwd, typesFile, placeholderContent, files, {
    why: "it is already there; Nextly writes the types into it when they are generated",
  });
  // The admin component map, empty, as the base template commits it: the admin
  // layout and page import it, so without it the admin does not build, and
  // `next dev` rewrites it as plugins are added.
  for (const file of ADMIN_COMPONENT_MAP_FILES) {
    const text = templates.get(file);
    if (text === undefined) {
      throw new Error(
        `The templates read for this app hold no ${file}, so Nextly's admin component map cannot be written.`
      );
    }
    await writeNew(
      cwd,
      `${typesDir}/${path.posix.basename(file)}`,
      text,
      files,
      {
        why: "it is already there; `next dev` and `nextly generate:types` keep it current",
      }
    );
  }
  return files;
}
