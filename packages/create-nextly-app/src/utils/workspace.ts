import path from "path";

import fs from "fs-extra";
import picomatch from "picomatch";
import { parse } from "yaml";

import { PACKAGE_MANAGERS } from "../lib/choices";
import type { PackageManager } from "../types";

import { launchingManager } from "./detect-pm-from-user-agent";

/**
 * Lockfiles, and the manager each one belongs to. Bun writes the text
 * `bun.lock` by default since 1.2; `bun.lockb` is the older binary form.
 */
const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

/** The manager whose lockfile is in `dir`, if one is. */
export async function lockfileManager(
  dir: string
): Promise<PackageManager | undefined> {
  return (await lockfileManagers(dir))[0];
}

/**
 * Every manager a lockfile in `dir` names, in the order above: more than one
 * when a stale lockfile was left beside the one in use.
 */
export async function lockfileManagers(dir: string): Promise<PackageManager[]> {
  const found: PackageManager[] = [];
  for (const [lockfile, manager] of LOCKFILES) {
    if (
      !found.includes(manager) &&
      (await fs.pathExists(path.join(dir, lockfile)))
    ) {
      found.push(manager);
    }
  }
  return found;
}

export interface WorkspaceRoot {
  dir: string;
  /** From the root's lockfile, or pnpm for a pnpm workspace not installed yet. */
  manager: PackageManager | undefined;
}

/**
 * The workspace `appDir` is a member of: the nearest directory above it whose
 * `pnpm-workspace.yaml` `packages`, or `package.json` `workspaces`, lists it.
 *
 * Membership is what makes a directory the app's workspace root. A lockfile
 * or workspace file above an app that no workspace lists says nothing about
 * the app: it may sit inside an unrelated project, and taking that project's
 * manager installs it with the wrong one. A `pnpm-workspace.yaml` with no
 * `packages` (the build allowlist a scaffold writes, say) lists nothing.
 *
 * The walk stops at the repository's root (the directory holding `.git`), so
 * a workspace somewhere above the repository is never taken for the app's.
 * `runManager` is the manager the app is installed with, where a folder
 * above names none ({@link workspaceManifest}).
 */
export async function findWorkspaceRoot(
  appDir: string,
  runManager?: PackageManager
): Promise<WorkspaceRoot | undefined> {
  const app = path.resolve(appDir);
  let dir = app;
  while (!(await fs.pathExists(path.join(dir, ".git")))) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    const relative = path.relative(dir, app).split(path.sep).join("/");
    const listed = await workspaceListing(dir, runManager);
    if (listed && listsMember(listed.globs, relative)) {
      return {
        dir,
        manager:
          (await lockfileManager(dir)) ?? (listed.pnpm ? "pnpm" : undefined),
      };
    }
  }
  return undefined;
}

/** The member globs `dir` declares, and whether pnpm's file declares them. */
async function workspaceListing(
  dir: string,
  runManager: PackageManager | undefined
): Promise<{ globs: string[]; pnpm: boolean } | undefined> {
  const manifest = await workspaceManifest(dir, runManager);
  return manifest?.globs
    ? { globs: manifest.globs, pnpm: manifest.file === "pnpm-workspace.yaml" }
    : undefined;
}

/**
 * The workspace `dir` declares to the manager that installs it, and the
 * member globs it lists. That manager is one `dir` names (its lockfiles, then
 * its `packageManager` field); else pnpm, where its `pnpm-workspace.yaml` has
 * a `packages` list, which is pnpm's whatever started the run; else
 * `runManager`, the one this run installs with (`--package-manager`, else the
 * command that launched it).
 *
 * Where `dir` names more than one, the first, in that order, whose list it
 * has decides: a project under that list is inside the workspace, and the run,
 * finding the managers mixed, refuses rather than add another. Reading only
 * the first named would miss the list a `packageManager` field Corepack
 * enforces makes, and scaffold under a workspace that then refuses the
 * install.
 *
 * pnpm reads members from `pnpm-workspace.yaml`'s `packages` alone, and npm,
 * Bun and Yarn from `package.json`'s `workspaces` alone (an array, or Yarn 1's
 * `{ packages: [...] }`). A declaration that manager never reads (a
 * `pnpm-workspace.yaml` with no `packages`, such as the build allowlist this
 * CLI writes, or `workspaces` under pnpm) makes no workspace: joined there, a
 * project is listed where its install never looks. The one answer every
 * lookup below takes, so the list edited is the list the install reads.
 */
async function workspaceManifest(
  dir: string,
  runManager: PackageManager | undefined
): Promise<WorkspaceManifest | undefined> {
  const lists = await declaredLists(dir);
  if (lists === undefined) return undefined;
  const managers = await installingManagers(
    dir,
    lists.yaml !== undefined,
    runManager
  );
  for (const manager of managers) {
    const list = listReadBy(manager, lists);
    if (list !== undefined) return list;
  }
  return undefined;
}

/** A member list a workspace declares, and the file it is declared in. */
interface WorkspaceManifest {
  file: EnclosingWorkspace["file"];
  globs: string[] | undefined;
}

/** The member lists one directory declares, pnpm's and package.json's. */
interface DeclaredLists {
  yaml: string[] | undefined;
  json: { globs: string[] | undefined } | undefined;
}

/**
 * The member lists `dir` declares, each read on its own: its
 * `pnpm-workspace.yaml`'s `packages`, and its `package.json`'s `workspaces`
 * (any value declares one; whether it lists a folder is read later).
 * Undefined where it declares neither.
 */
async function declaredLists(dir: string): Promise<DeclaredLists | undefined> {
  const yamlFile = path.join(dir, "pnpm-workspace.yaml");
  const yaml = (await fs.pathExists(yamlFile))
    ? globsIn(await fs.readFile(yamlFile, "utf-8"), "pnpm-workspace.yaml")
    : undefined;
  const pkgFile = path.join(dir, "package.json");
  // A package.json that cannot be read declares nothing this can rely on.
  const pkg: unknown = (await fs.pathExists(pkgFile))
    ? await fs.readJson(pkgFile).catch(() => undefined)
    : undefined;
  const json =
    isObject(pkg) && pkg.workspaces !== undefined
      ? { globs: workspacesGlobs(pkg) }
      : undefined;
  return yaml === undefined && json === undefined ? undefined : { yaml, json };
}

/**
 * The managers that may install `dir`, in the order they decide: each
 * lockfile in it, then its `packageManager` field. Where it names none: pnpm
 * for a `pnpm-workspace.yaml` with a `packages` list, else `runManager`, else
 * the command that launched this one.
 */
async function installingManagers(
  dir: string,
  pnpmList: boolean,
  runManager: PackageManager | undefined
): Promise<PackageManager[]> {
  const declared = await declaredAppPackageManager(dir);
  const named = [
    ...(await lockfileManagers(dir)),
    ...(declared === undefined ? [] : [declared]),
  ];
  if (named.length > 0) return named;
  return [pnpmList ? "pnpm" : (runManager ?? launchingManager())];
}

/**
 * The list `manager` reads among those a directory declares: pnpm its
 * `pnpm-workspace.yaml`'s alone, npm, Bun and Yarn its `package.json`'s alone.
 */
function listReadBy(
  manager: PackageManager,
  lists: DeclaredLists
): WorkspaceManifest | undefined {
  if (manager === "pnpm") {
    return lists.yaml === undefined
      ? undefined
      : { file: "pnpm-workspace.yaml", globs: lists.yaml };
  }
  return lists.json === undefined
    ? undefined
    : { file: "package.json", globs: lists.json.globs };
}

/**
 * The manager a folder's `package.json` names in `packageManager` (or in
 * `devEngines.packageManager`), which Corepack enforces; undefined where it
 * names none it supports.
 */
export async function declaredAppPackageManager(
  cwd: string
): Promise<PackageManager | undefined> {
  let manifest: {
    packageManager?: unknown;
    devEngines?: { packageManager?: unknown };
  };
  try {
    manifest = await fs.readJson(path.join(cwd, "package.json"));
  } catch {
    return undefined;
  }
  const declared = manifest.devEngines?.packageManager;
  const name =
    typeof manifest.packageManager === "string"
      ? manifest.packageManager.split("@")[0]
      : (
          (Array.isArray(declared) ? declared[0] : declared) as
            | { name?: unknown }
            | undefined
        )?.name;
  return PACKAGE_MANAGERS.find(manager => manager === name);
}

function readYaml(text: string): unknown {
  try {
    return parse(text);
  } catch {
    // A file pnpm itself could not read declares nothing this can rely on.
    return undefined;
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (value: unknown[]): string[] =>
  value.filter((item): item is string => typeof item === "string");

function stringsAt(value: unknown, key: string): string[] | undefined {
  const list = isObject(value) ? value[key] : undefined;
  return Array.isArray(list) ? strings(list) : undefined;
}

/**
 * Whether the member globs include `relative`: one positive glob matches it
 * and no `!` glob does, as pnpm reads them whatever their order.
 *
 * Matched with picomatch, the matcher under the globbing pnpm and Yarn use,
 * so braces, character classes and extglobs list an app as the package
 * manager reads them; a hand-written subset took those for literals.
 */
function listsMember(globs: readonly string[], relative: string): boolean {
  return (
    globs.some(glob => !glob.startsWith("!") && globMatches(glob, relative)) &&
    excludingGlob(globs, relative) === undefined
  );
}

/** Whether one member glob, `./` and trailing slashes aside, matches `relative`. */
function globMatches(glob: string, relative: string): boolean {
  return picomatch(glob.replace(/^\.\//, "").replace(/\/+$/, ""))(relative);
}

/** A workspace that a folder sits inside, and the file that declares it. */
export interface EnclosingWorkspace {
  dir: string;
  file: "pnpm-workspace.yaml" | "package.json";
  /** Whether its list already names the folder, by a path or a glob. */
  listed: boolean;
}

/**
 * The nearest workspace above `targetDir`, listed or not: a
 * `pnpm-workspace.yaml` in a parent folder, or a `package.json` there with
 * `workspaces`, whichever the manager installing it reads (`runManager` where
 * the folder names none: {@link workspaceManifest}). The walk stops at the repository that holds the folder (the
 * folder with `.git`, which is read too), so a workspace above the repository
 * is never taken for the folder's; outside any repository it reads every
 * parent, as pnpm does. The one answer every step asks: which manager runs
 * the project, whether it joins, where it installs.
 *
 * A new project inside one belongs in it: a workspace file of its own there
 * would make it a second, separate workspace, so the scaffold writes none,
 * and offers to add the folder to this one's list.
 */
export async function findEnclosingWorkspace(
  targetDir: string,
  runManager?: PackageManager
): Promise<EnclosingWorkspace | undefined> {
  const target = path.resolve(targetDir);
  // A folder that holds its own repository is that repository's root.
  if (await fs.pathExists(path.join(target, ".git"))) return undefined;
  let dir = target;
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    const found = await enclosingAt(dir, target, runManager);
    if (found) return found;
    // The repository's own folder is the last one read.
    if (await fs.pathExists(path.join(dir, ".git"))) return undefined;
  }
}

/** The workspace `dir` declares, if any, and whether it lists `target`. */
async function enclosingAt(
  dir: string,
  target: string,
  runManager: PackageManager | undefined
): Promise<EnclosingWorkspace | undefined> {
  const manifest = await workspaceManifest(dir, runManager);
  if (manifest === undefined) return undefined;
  const relative = path.relative(dir, target).split(path.sep).join("/");
  return {
    dir,
    file: manifest.file,
    listed: Boolean(manifest.globs && listsMember(manifest.globs, relative)),
  };
}

/** The folder's path in the workspace's list: relative to its root, with `/`. */
export function workspaceEntry(
  targetDir: string,
  workspace: EnclosingWorkspace
): string {
  return path
    .relative(workspace.dir, path.resolve(targetDir))
    .split(path.sep)
    .join("/");
}

/**
 * Why a folder could not be added to a workspace's list. The join is not
 * made, and the person is given the steps to make it by hand.
 */
export class WorkspaceJoinRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceJoinRefused";
  }
}

/**
 * Add the folder's exact path to the workspace's list, editing the file's
 * text at one place so every other byte, its comments and formatting with
 * them, stays as it was. A glob is never widened, and a folder already listed
 * is left alone. Says whether the list changed.
 *
 * Refused, with nothing written, when the entry would not make the folder a
 * member (a `!` pattern still leaves it out), and when the edited file does
 * not read back as the list before it plus the one entry: a layout the edit
 * does not know is left for the person rather than corrupted.
 */
export async function addToWorkspace(
  targetDir: string,
  workspace: EnclosingWorkspace
): Promise<boolean> {
  if (workspace.listed) return false;
  const file = path.join(workspace.dir, workspace.file);
  const text = await fs.readFile(file, "utf-8");
  const folder = workspaceEntry(targetDir, workspace);
  // The folder's path as a pattern that matches it alone: a folder named with
  // a glob character (`[`, `*`, `{`, a leading `!`) would otherwise be read as
  // a pattern for other folders, or none.
  const entry = literalGlob(folder);
  const before = globsIn(text, workspace.file) ?? [];
  const excluding = excludingGlob([...before, entry], folder);
  if (excluding !== undefined) {
    throw new WorkspaceJoinRefused(
      `"${folder}" would stay out of the workspace: the pattern "${excluding}" in ${workspace.file} leaves it out, so adding it to the list would not make it a member.`
    );
  }
  const edited = editedList(text, workspace.file, entry);
  const after =
    edited === undefined ? undefined : globsIn(edited, workspace.file);
  if (
    edited === undefined ||
    after === undefined ||
    JSON.stringify(after) !== JSON.stringify([...before, entry]) ||
    !listsMember(after, folder)
  ) {
    throw new WorkspaceJoinRefused(
      `${workspace.file} could not be edited to add "${folder}" without changing anything else in it, so it was left as it was.`
    );
  }
  await fs.writeFile(file, edited, "utf-8");
  return true;
}

/** The text with `entry` added to its list, or undefined where the edit cannot be made. */
function editedList(
  text: string,
  file: EnclosingWorkspace["file"],
  entry: string
): string | undefined {
  try {
    return file === "pnpm-workspace.yaml"
      ? withYamlPackage(text, entry)
      : withJsonWorkspace(text, entry);
  } catch {
    return undefined;
  }
}

/**
 * The member globs a workspace file's text declares, read as its package
 * manager reads them; undefined where the text declares no list (or reads as
 * no YAML or JSON at all).
 */
function globsIn(
  text: string,
  file: EnclosingWorkspace["file"]
): string[] | undefined {
  if (file === "pnpm-workspace.yaml")
    return stringsAt(readYaml(text), "packages");
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return undefined;
  }
  return workspacesGlobs(pkg);
}

/** A parsed package.json's `workspaces` globs: the array, or Yarn 1's `{ packages: [...] }`. */
function workspacesGlobs(pkg: unknown): string[] | undefined {
  const workspaces = isObject(pkg) ? pkg.workspaces : undefined;
  return Array.isArray(workspaces)
    ? strings(workspaces)
    : stringsAt(workspaces, "packages");
}

/**
 * A path as a glob that matches it alone: each glob character escaped with a
 * backslash. `@` and `+` are left as they are, since they are special only
 * before a `(`, which is escaped; a scoped folder (`@acme`) keeps reading as one.
 */
function literalGlob(relative: string): string {
  return relative.replace(/[\\*?[\]{}()!]/g, char => `\\${char}`);
}

/** The `!` glob that leaves `relative` out of `globs`, if one does. */
function excludingGlob(
  globs: readonly string[],
  relative: string
): string | undefined {
  return globs.find(
    glob => glob.startsWith("!") && globMatches(glob.slice(1), relative)
  );
}

/**
 * `pnpm-workspace.yaml` with `entry` added to `packages`: after the block
 * list's last item, with its indent (none included); into a flow list, on one
 * line or several, before its `]`; or, with no `packages` key, as a new block
 * at the end. A layout none of these fits is left for {@link addToWorkspace}'s
 * read-back to refuse.
 */
export function withYamlPackage(text: string, entry: string): string {
  const quoted = JSON.stringify(entry);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  // The key as YAML lets it be written: plain, or in single or double quotes.
  const key = /^(?:packages|"packages"|'packages')\s*:[ \t]*/m.exec(text);
  if (key === null) {
    const separator = text === "" || /\r?\n$/.test(text) ? "" : newline;
    return `${text}${separator}packages:${newline}  - ${quoted}${newline}`;
  }
  const valueAt = key.index + key[0].length;
  if (text[valueAt] === "[") {
    return withinFlowList(text, valueAt, quoted, newline);
  }
  const lines = text.split(/\r?\n/);
  const keyAt = text.slice(0, key.index).split(/\r?\n/).length - 1;
  // The block list: the lines after the key that are items, or comments or
  // blank lines between them. The new item goes after the last item, with
  // its indent, which YAML allows to be none.
  let last = keyAt;
  let indent = "  ";
  for (let i = keyAt + 1; i < lines.length; i++) {
    const item = /^([ \t]*)-(\s|$)/.exec(lines[i]);
    if (item) {
      last = i;
      indent = item[1];
      continue;
    }
    if (/^\s*(#.*)?$/.test(lines[i])) continue;
    break;
  }
  lines.splice(last + 1, 0, `${indent}- ${quoted}`);
  return lines.join(newline);
}

/**
 * The text with `quoted` added to the flow list opening at `open`: after its
 * last item, with a comma unless one is already there, on a line of its own
 * with the last item's indent where the list spans lines.
 */
function withinFlowList(
  text: string,
  open: number,
  quoted: string,
  newline: string
): string {
  const close = flowListClose(text, open);
  const inside = text.slice(open + 1, close);
  if (inside.trim() === "") {
    return `${text.slice(0, open + 1)}${quoted}${text.slice(close)}`;
  }
  const lastEnd = open + 1 + inside.replace(/\s*$/, "").length;
  const comma = text[lastEnd - 1] === "," ? "" : ",";
  if (!inside.includes("\n")) {
    return `${text.slice(0, lastEnd)}${comma} ${quoted}${text.slice(lastEnd)}`;
  }
  const lineStart = text.lastIndexOf("\n", lastEnd - 1) + 1;
  const indent = /^[ \t]*/.exec(text.slice(lineStart))?.[0] ?? "  ";
  return `${text.slice(0, lastEnd)}${comma}${newline}${indent}${quoted}${text.slice(lastEnd)}`;
}

/** The offset of the `]` closing the flow list at `open`, quoted strings and nesting read. */
function flowListClose(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (char === '"' || char === "'") {
      const end = text.indexOf(char, i + 1);
      if (end === -1) break;
      i = end;
    } else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new WorkspaceJoinRefused("An unclosed list in pnpm-workspace.yaml.");
}

/**
 * `package.json` with `entry` added to `workspaces` (the array, or the
 * `packages` array of Yarn 1's object form), written into the text where the
 * list ends, in the list's own layout: on its own line with the last item's
 * indent where the list is one item a line, inline otherwise.
 */
export function withJsonWorkspace(text: string, entry: string): string {
  const pkg: unknown = JSON.parse(text);
  const workspaces = isObject(pkg) ? pkg.workspaces : undefined;
  const keys = Array.isArray(workspaces)
    ? ["workspaces"]
    : ["workspaces", "packages"];
  const span = arraySpan(text, keys);
  if (!span) {
    throw new Error(
      "The workspace's package.json has no `workspaces` list to add to."
    );
  }
  const quoted = JSON.stringify(entry);
  const inside = text.slice(span.open + 1, span.close);
  if (inside.trim() === "") {
    return `${text.slice(0, span.open + 1)}${quoted}${text.slice(span.close)}`;
  }
  // After the last item, before the whitespace that closes the list.
  const lastItemEnd = span.open + 1 + inside.replace(/\s*$/, "").length;
  const lineStart = text.lastIndexOf("\n", lastItemEnd - 1) + 1;
  const multiLine = text.slice(span.open, lastItemEnd).includes("\n");
  const indent = /^\s*/.exec(text.slice(lineStart))?.[0] ?? "";
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const addition = multiLine ? `,${newline}${indent}${quoted}` : `, ${quoted}`;
  return `${text.slice(0, lastItemEnd)}${addition}${text.slice(lastItemEnd)}`;
}

/**
 * Where the array at `keys` (a top-level key, then a key inside its object)
 * opens and closes in JSON `text`: the offsets of its `[` and `]`. Read from
 * the text's own keys, strings and nesting tracked, so the edit lands on the
 * list itself; a nested key is looked for only inside the object the key
 * before it names. Where a key is written twice, the last is the one
 * `JSON.parse` keeps, so it is the one edited.
 */
function arraySpan(
  text: string,
  keys: readonly string[],
  from = 0,
  to = text.length,
  depth = 1
): { open: number; close: number } | undefined {
  const [first, ...rest] = keys;
  let last: number | undefined;
  for (const found of objectKeys(text)) {
    if (found.valueAt <= from || found.valueAt > to) continue;
    if (found.depth === depth && found.key === first) last = found.valueAt;
  }
  if (last === undefined) return undefined;
  if (rest.length === 0) {
    return text[last] === "["
      ? { open: last, close: matchingClose(text, last) }
      : undefined;
  }
  if (text[last] !== "{") return undefined;
  return arraySpan(text, rest, last, matchingClose(text, last), depth + 1);
}

/** Each object key in JSON `text`, in order: its depth, and where its value starts. */
function* objectKeys(
  text: string
): Generator<{ key: string; depth: number; valueAt: number }> {
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"') {
      const end = stringEnd(text, i);
      const colon = /^\s*:\s*/.exec(text.slice(end + 1));
      if (colon) {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        yield { key, depth, valueAt: end + 1 + colon[0].length };
      }
      i = end;
    } else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") depth--;
  }
}

/** The offset of the quote that closes the string opening at `start`. */
function stringEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i;
  }
  throw new Error("An unterminated string in the workspace's package.json.");
}

/** The offset of the bracket closing the one at `open`. */
function matchingClose(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const char = text[i];
    if (char === '"') i = stringEnd(text, i);
    else if (char === "[" || char === "{") depth++;
    else if (char === "]" || char === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error("An unclosed list in the workspace's package.json.");
}

/** The managers whose workspaces a project joins; Yarn's is not verified yet. */
export const JOINABLE_MANAGERS: readonly PackageManager[] = [
  "pnpm",
  "npm",
  "bun",
];

/**
 * What to do to make `targetDir` part of `workspace` by hand: add the folder
 * to the workspace's list and install from its root, with the native builds
 * allowed there where the workspace's manager asks for that. Said when the
 * person did not join, or for Yarn, whose workspaces are not joined for them.
 */
export function workspaceJoinMessage(
  targetDir: string,
  workspace: EnclosingWorkspace,
  manager: PackageManager | undefined,
  nativeBuilds: readonly string[]
): string {
  const declared = path.join(workspace.dir, workspace.file);
  const folder = workspaceEntry(targetDir, workspace);
  const list =
    workspace.file === "pnpm-workspace.yaml" ? "`packages`" : "`workspaces`";
  const opening =
    `This folder is inside the workspace declared in ${declared}, so no pnpm-workspace.yaml was written for it, ` +
    `and nothing was installed. `;
  const yarn =
    manager === "yarn"
      ? "Joining a Yarn workspace is not done for you yet. "
      : "";
  const approvals =
    manager === "pnpm"
      ? `allow the native builds there under \`allowBuilds\` (${nativeBuilds.join(", ")}), `
      : manager === "bun"
        ? `list the native builds there under \`trustedDependencies\` (${nativeBuilds.join(", ")}), `
        : "";
  return (
    `${opening}${yarn}To make it part of that workspace, add "${folder}" to ${list} there, ` +
    `${approvals}and run ${manager ?? "the"} install from ${workspace.dir}.`
  );
}

/**
 * What a Turborepo pipeline needs for this project, when the workspace has a
 * `turbo.json`: the project's `build` migrates the database, and a cached
 * build can skip that, since a database recreated at the same address gives
 * the same cache key. So the migration runs as its own uncached task before
 * the build, or the combined task is not cached. Nothing in `turbo.json` is
 * changed: the pipeline is the team's.
 */
export async function turboNote(
  workspace: EnclosingWorkspace,
  targetDir: string
): Promise<string | undefined> {
  if (!(await fs.pathExists(path.join(workspace.dir, "turbo.json"))))
    return undefined;
  const folder = workspaceEntry(targetDir, workspace);
  return (
    `This workspace builds with Turborepo; turbo.json was left as it is. ` +
    `The build in ${folder} migrates the database first (\`nextly migrate\`), and a cached build skips that: ` +
    `a database recreated at the same address gives the same cache key. ` +
    `Run the migration as its own task with \`"cache": false\` that \`build\` depends on, ` +
    `or set \`"cache": false\` on the build. Its output is \`.next/**\` (without \`.next/cache/**\`).`
  );
}
