import path from "path";

import fs from "fs-extra";
import picomatch from "picomatch";
import { parse } from "yaml";

import type { PackageManager } from "../types";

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
 */
export async function findWorkspaceRoot(
  appDir: string
): Promise<WorkspaceRoot | undefined> {
  const app = path.resolve(appDir);
  let dir = app;
  while (!(await fs.pathExists(path.join(dir, ".git")))) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    const relative = path.relative(dir, app).split(path.sep).join("/");
    const listed = await workspaceListing(dir);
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
  dir: string
): Promise<{ globs: string[]; pnpm: boolean } | undefined> {
  const pnpmFile = path.join(dir, "pnpm-workspace.yaml");
  if (await fs.pathExists(pnpmFile)) {
    const globs = stringsAt(
      readYaml(await fs.readFile(pnpmFile, "utf-8")),
      "packages"
    );
    if (globs) return { globs, pnpm: true };
  }
  const pkgFile = path.join(dir, "package.json");
  if (await fs.pathExists(pkgFile)) {
    const pkg: unknown = await fs.readJson(pkgFile).catch(() => undefined);
    const workspaces = isObject(pkg) ? pkg.workspaces : undefined;
    // npm, Bun and Yarn take an array; Yarn 1 also takes `{ packages: [...] }`.
    const globs = Array.isArray(workspaces)
      ? strings(workspaces)
      : stringsAt(workspaces, "packages");
    if (globs) return { globs, pnpm: false };
  }
  return undefined;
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
  const matches = (glob: string) =>
    picomatch(glob.replace(/^\.\//, "").replace(/\/+$/, ""))(relative);
  return (
    globs.some(glob => !glob.startsWith("!") && matches(glob)) &&
    !globs.some(glob => glob.startsWith("!") && matches(glob.slice(1)))
  );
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
 * `workspaces`. The walk stops at the repository that holds the folder (the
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
  targetDir: string
): Promise<EnclosingWorkspace | undefined> {
  const target = path.resolve(targetDir);
  // A folder that holds its own repository is that repository's root.
  if (await fs.pathExists(path.join(target, ".git"))) return undefined;
  let dir = target;
  for (;;) {
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
    const found = await enclosingAt(dir, target);
    if (found) return found;
    // The repository's own folder is the last one read.
    if (await fs.pathExists(path.join(dir, ".git"))) return undefined;
  }
}

/** The workspace `dir` declares, if any, and whether it lists `target`. */
async function enclosingAt(
  dir: string,
  target: string
): Promise<EnclosingWorkspace | undefined> {
  const relative = path.relative(dir, target).split(path.sep).join("/");
  const listed = await workspaceListing(dir);
  const isMember = Boolean(listed && listsMember(listed.globs, relative));
  if (await fs.pathExists(path.join(dir, "pnpm-workspace.yaml"))) {
    return { dir, file: "pnpm-workspace.yaml", listed: isMember };
  }
  const pkgFile = path.join(dir, "package.json");
  if (await fs.pathExists(pkgFile)) {
    const pkg: unknown = await fs.readJson(pkgFile).catch(() => undefined);
    // Any `workspaces` value declares one; whether it lists this folder
    // is what the person decides next.
    if (isObject(pkg) && pkg.workspaces !== undefined) {
      return { dir, file: "package.json", listed: isMember };
    }
  }
  return undefined;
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
 * Add the folder's exact path to the workspace's list, editing the file's
 * text at one place so every other byte, its comments and formatting with
 * them, stays as it was. A glob is never widened, and a folder already listed
 * is left alone. Says whether the list changed.
 */
export async function addToWorkspace(
  targetDir: string,
  workspace: EnclosingWorkspace
): Promise<boolean> {
  if (workspace.listed) return false;
  const file = path.join(workspace.dir, workspace.file);
  const text = await fs.readFile(file, "utf-8");
  const entry = workspaceEntry(targetDir, workspace);
  const edited =
    workspace.file === "pnpm-workspace.yaml"
      ? withYamlPackage(text, entry)
      : withJsonWorkspace(text, entry);
  await fs.writeFile(file, edited, "utf-8");
  return true;
}

/**
 * `pnpm-workspace.yaml` with `entry` added to `packages`: after the block
 * list's last item, with its indent; into a flow list before its `]`; or, with
 * no `packages` key, as a new block at the end.
 */
export function withYamlPackage(text: string, entry: string): string {
  const quoted = JSON.stringify(entry);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const keyAt = lines.findIndex(line => /^packages\s*:/.test(line));
  if (keyAt === -1) {
    const separator = text === "" || /\r?\n$/.test(text) ? "" : newline;
    return `${text}${separator}packages:${newline}  - ${quoted}${newline}`;
  }
  const flow = /^(packages\s*:\s*\[)(.*)\](.*)$/.exec(lines[keyAt]);
  if (flow) {
    const inside = flow[2].trim();
    lines[keyAt] =
      `${flow[1]}${inside === "" ? quoted : `${flow[2].replace(/\s*$/, "")}, ${quoted}`}]${flow[3]}`;
    return lines.join(newline);
  }
  // The block list: the lines after the key that are items, or comments or
  // blank lines between them. The new item goes after the last item.
  let last = keyAt;
  let indent = "  ";
  for (let i = keyAt + 1; i < lines.length; i++) {
    const item = /^(\s+)-(\s|$)/.exec(lines[i]);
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
 * before it names.
 */
function arraySpan(
  text: string,
  keys: readonly string[]
): { open: number; close: number } | undefined {
  let wanted = 0;
  let within = text.length;
  for (const { key, depth, valueAt } of objectKeys(text)) {
    if (valueAt > within) return undefined;
    if (depth !== wanted + 1 || key !== keys[wanted]) continue;
    if (wanted === keys.length - 1) {
      return text[valueAt] === "["
        ? { open: valueAt, close: matchingClose(text, valueAt) }
        : undefined;
    }
    if (text[valueAt] !== "{") return undefined;
    within = matchingClose(text, valueAt);
    wanted++;
  }
  return undefined;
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
