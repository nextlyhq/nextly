import { readFile } from "node:fs/promises";
import path from "path";

import { parse } from "@babel/parser";
import type { Node, ObjectMember, SpreadElement } from "@babel/types";
import fs from "fs-extra";

import type { ProjectInfo } from "../types";
import { walkNodes } from "../utils/template/plugin-lists";

import type { GeneratedFiles } from "./generated-files";
import {
  ADMIN_COMPONENT_MAP_FILES,
  type MediaRouteTemplates,
} from "./media-routes";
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
 * The path a config's `typescript.outputFile` names: null where no
 * `typescript` settings name one; undefined where one is written other than
 * as a string in place, where two settings disagree, or where the config does
 * not parse.
 */
function namedTypesFile(configText: string): string | null | undefined {
  let program: Node;
  try {
    program = parse(configText, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
    }).program;
  } catch {
    return undefined;
  }
  const answers = new Set<string | null | undefined>();
  walkNodes(program, node => {
    if (node.type === "ObjectProperty" && keyNamed(node, "typescript")) {
      answers.add(outputFileIn(node.value));
    }
  });
  if (answers.size > 1) return undefined;
  return answers.size === 0 ? null : [...answers][0];
}

/**
 * The `outputFile` one `typescript` settings object names: null where it
 * names none, undefined where the settings or the path are written any other
 * way than in place (a spread or computed key could set it unseen).
 */
function outputFileIn(settings: Node): string | null | undefined {
  if (settings.type !== "ObjectExpression") return undefined;
  let named: string | null = null;
  for (const property of settings.properties) {
    if (!readInPlace(property)) return undefined;
    if (!keyNamed(property, "outputFile")) continue;
    const literal =
      property.type === "ObjectProperty"
        ? stringInPlace(property.value)
        : undefined;
    if (literal === undefined) return undefined;
    named = literal;
  }
  return named;
}

/**
 * Whether a settings property can be read where it is written: not a spread,
 * and not a computed key, which could name `outputFile` unseen.
 */
function readInPlace(
  property: ObjectMember | SpreadElement
): property is ObjectMember {
  return (
    property.type !== "SpreadElement" &&
    (!property.computed || property.key.type === "StringLiteral")
  );
}

/** A string written in place: a string, or a template with no placeholder in it. */
function stringInPlace(value: Node): string | undefined {
  if (value.type === "StringLiteral") return value.value;
  if (value.type === "TemplateLiteral" && value.expressions.length === 0) {
    return value.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

/** Whether a property's key is `name`, written as a name or a string. */
function keyNamed(property: ObjectMember, name: string): boolean {
  const key = property.key;
  return (
    (!property.computed && key.type === "Identifier" && key.name === name) ||
    (key.type === "StringLiteral" && key.value === name)
  );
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
