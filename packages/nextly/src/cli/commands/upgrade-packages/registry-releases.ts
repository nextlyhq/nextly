/**
 * What the registry holds for a package: its dist-tags and its versions.
 *
 * Asked through the project's own package manager, so the registry, the
 * scopes and the credentials the project is configured with are the ones
 * used. Where the manager cannot answer (one with no such command), the
 * registry the project's `.npmrc` names is asked directly.
 *
 * @module cli/commands/upgrade-packages/registry-releases
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { registryAddressFault, shownRegistry } from "../registry-address";

import {
  manifestArgs,
  runManager,
  viewArgs,
  type PackageManager,
  type YarnKind,
} from "./package-manager";
import type { RegistryReleases } from "./release-choice";

export type RegistryAnswer =
  | { kind: "found"; releases: RegistryReleases }
  /** The registry was reached and has no such package. */
  | { kind: "missing" }
  /** The registry could not be asked; `why` is what was said. */
  | { kind: "unreadable"; why: string };

const DEFAULT_REGISTRY = "https://registry.npmjs.org";

/**
 * A package document as a registry or a manager's view gives one: the tags,
 * each naming a version, and the versions as a list (a view), one name (a
 * view of a package with one version) or a map by version (the registry's
 * own document).
 */
const documentSchema = z.object({
  "dist-tags": z.record(z.string(), z.string()),
  versions: z.union([
    z.array(z.string()),
    z.string().transform(version => [version]),
    z
      .record(z.string(), z.unknown())
      .transform(byVersion => Object.keys(byVersion)),
  ]),
});

/** The document itself, or wrapped as Yarn 1 prints it: `{ type, data }`. */
const answerSchema = z.union([
  documentSchema,
  z.object({ data: documentSchema }).transform(wrapped => wrapped.data),
]);

/**
 * The tags and versions in a registry's answer, or undefined where it is not
 * one: a document naming no version says nothing of what is published.
 */
export function parseReleases(answer: unknown): RegistryReleases | undefined {
  const read = answerSchema.safeParse(answer);
  if (!read.success || read.data.versions.length === 0) return undefined;
  return { tags: read.data["dist-tags"], versions: read.data.versions };
}

/** `text` parsed as JSON, or undefined where it is not. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The settings an `.npmrc` in `dir` gives, by key; none where it has no such file. */
function npmrcIn(dir: string): Map<string, string> {
  const file = join(dir, ".npmrc");
  if (!existsSync(file)) return new Map();
  return new Map(
    readFileSync(file, "utf8")
      .split(/\r?\n/)
      .map(line => line.split("=").map(part => part.trim()))
      .filter(([key, value]) => Boolean(key) && Boolean(value))
      .map(([key = "", value = ""]) => [key, value])
  );
}

/** `dir` and every folder above it, nearest first. */
function foldersUp(dir: string): string[] {
  const parent = dirname(dir);
  return parent === dir ? [dir] : [dir, ...foldersUp(parent)];
}

/**
 * The registry the project's `.npmrc` names for `name`, from the project
 * folder upwards: its scope's own registry first, then the default one, each
 * from the nearest file that sets it.
 */
export function registryFor(projectDir: string, name: string): string {
  const settings = foldersUp(projectDir).map(npmrcIn);
  const nearest = (key: string) =>
    settings.find(file => file.has(key))?.get(key);
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  const scoped = scope === undefined ? undefined : nearest(`${scope}:registry`);
  return scoped ?? nearest("registry") ?? DEFAULT_REGISTRY;
}

/** What the registry itself answered for a package's document. */
type DocumentAnswer =
  | { kind: "found"; document: unknown }
  | { kind: "missing" }
  | { kind: "unreadable"; why: string };

/** The package's whole document, asked of the registry the project's `.npmrc` names. */
async function fetchDocument(
  projectDir: string,
  name: string
): Promise<DocumentAnswer> {
  const registry = registryFor(projectDir, name).replace(/\/+$/, "");
  const shown = shownRegistry(registry);
  const fault = registryAddressFault(registry);
  if (fault !== undefined) {
    return {
      kind: "unreadable",
      why: `${shown} could not be reached: ${fault}`,
    };
  }
  try {
    const response = await fetch(`${registry}/${name.replace("/", "%2f")}`, {
      headers: { accept: "application/json" },
    });
    if (response.status === 404) return { kind: "missing" };
    if (!response.ok) {
      return {
        kind: "unreadable",
        why: `${shown} answered ${String(response.status)} for ${name}`,
      };
    }
    return { kind: "found", document: await response.json() };
  } catch (error) {
    return {
      kind: "unreadable",
      why: `${shown} could not be reached: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** The package's document, asked of the registry itself. */
async function askRegistry(
  projectDir: string,
  name: string
): Promise<RegistryAnswer> {
  const answer = await fetchDocument(projectDir, name);
  if (answer.kind !== "found") return answer;
  const releases = parseReleases(answer.document);
  return releases === undefined
    ? {
        kind: "unreadable",
        why: `${shownRegistry(registryFor(projectDir, name))} gave no versions for ${name}`,
      }
    : { kind: "found", releases };
}

/** What the registry holds for `name`, as the project's manager reads it. */
export async function releasesOf(
  manager: PackageManager,
  projectDir: string,
  name: string,
  yarn: YarnKind = {}
): Promise<RegistryAnswer> {
  const run = await runManager(
    manager,
    viewArgs(manager, name, yarn),
    projectDir
  );
  const releases =
    run.status === 0 ? parseReleases(parsed(run.stdout)) : undefined;
  if (releases !== undefined) return { kind: "found", releases };
  // The manager's own answer could not be read: asked directly, which also
  // tells a package the registry lacks from a registry that is not there.
  return askRegistry(projectDir, name);
}

/** One release's peer ranges, or why they could not be read. */
export type PeersAnswer =
  | { kind: "found"; peers: Readonly<Record<string, string>> }
  | { kind: "unreadable"; why: string };

/**
 * One release's manifest as a manager prints it (`manifestArgs`), or Yarn 1's wrapped one: its
 * version, and its peer ranges where it declares any.
 */
const manifestSchema = z.object({
  version: z.string(),
  peerDependencies: z.record(z.string(), z.string()).optional(),
});
const manifestAnswerSchema = z.union([
  manifestSchema,
  z.object({ data: manifestSchema }).transform(wrapped => wrapped.data),
]);

/** A registry's own document of a package: each release's manifest, by version. */
const versionsSchema = z.object({
  versions: z.record(z.string(), z.unknown()),
});

/**
 * The peer ranges `version`'s manifest declares (none where it declares none), or undefined where
 * the answer is not that release's manifest: one naming another version answers nothing, so a
 * range is never read off the wrong release.
 */
export function parsePeers(
  answer: unknown,
  version: string
): Readonly<Record<string, string>> | undefined {
  const read = manifestAnswerSchema.safeParse(answer);
  if (!read.success || read.data.version !== version) return undefined;
  return read.data.peerDependencies ?? {};
}

/**
 * The peer ranges release `version` of `name` declares, as the project's manager reads them, or,
 * where its answer can't be read, from the registry's document of the package. Unreadable where
 * neither answers: the caller says so rather than guess.
 */
export async function releasePeersOf(
  manager: PackageManager,
  projectDir: string,
  name: string,
  version: string,
  yarn: YarnKind = {}
): Promise<PeersAnswer> {
  const run = await runManager(
    manager,
    manifestArgs(manager, name, version, yarn),
    projectDir
  );
  const peers =
    run.status === 0 ? parsePeers(parsed(run.stdout), version) : undefined;
  if (peers !== undefined) return { kind: "found", peers };
  const answer = await fetchDocument(projectDir, name);
  if (answer.kind === "unreadable") return answer;
  const byVersion =
    answer.kind === "found"
      ? versionsSchema.safeParse(answer.document)
      : undefined;
  const fromDocument = byVersion?.success
    ? parsePeers(byVersion.data.versions[version], version)
    : undefined;
  return fromDocument === undefined
    ? {
        kind: "unreadable",
        why: `${shownRegistry(registryFor(projectDir, name))} gave no manifest for ${name}@${version}`,
      }
    : { kind: "found", peers: fromDocument };
}
