/**
 * The project files a plugin declares: each copied from the plugin's own
 * package to the path it names inside the project, an existing file (such
 * as `next.config.ts`) wrapped where that is safe, and the person's own files
 * that stop the plugin working named, never deleted.
 *
 * A file is only ever added new. Where a file is already at the path, it is
 * the person's, and it is left as it is: the plan says what to add to it by
 * hand, and the rest of the run goes on. While a conflicting file of the
 * person's is there, no file is copied, since the two would clash: the plan
 * says to copy them once it is moved or removed. Nothing is written outside the
 * project folder: a path whose real location, links followed, leads out of
 * it is left to the person too, and so is a path inside `.git` or
 * `node_modules`, which are not the project's own files.
 *
 * Each file added is recorded, with a hash of what was written, in
 * `nextly.plugins.json` beside the config, so removing the plugin later can
 * tell whether a file is still as it was added.
 *
 * @module cli/commands/plugins-add/project-files
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { z } from "zod";

import { NextlyError } from "../../../errors/nextly-error";
import type { PluginPackageDeclaration } from "../../../plugins/declaration/format";
import type { ConfigParser } from "../generate-widget/config-edit";

import { manualWrapLines, nextConfigWrapEdit } from "./next-config-edit";

/** The record of the files each plugin added, beside the config. */
const PLUGIN_RECORD_FILE = "nextly.plugins.json";

/** The record's format; a change an older Nextly would misread is a new number. */
const RECORD_FORMAT = 1;

/** A file the declaration names: copied from the package, or an existing one wrapped. */
type DeclaredFile = NonNullable<PluginPackageDeclaration["files"]>[number];

/**
 * One file in the plan:
 *
 * - `add`: copied from the package (`from`) to `path`;
 * - `kept`: a file is at `path` already, and is left as it is; `byHand` says
 *   what to add to it;
 * - `wrap`: `path`'s export is wrapped in `wrapper`;
 * - `wrapped`: it is wrapped in `wrapper` already;
 * - `by-hand`: it can't be added or wrapped safely, as `reason` says, so
 *   `byHand` gives what to do;
 * - `conflict`: a file of the person's own that stops the plugin working, as
 *   `reason` says; it is named, and never deleted.
 */
export interface PlannedFile {
  path: string;
  change: "add" | "kept" | "wrap" | "wrapped" | "by-hand" | "conflict";
  from: string | null;
  wrapper: string | null;
  byHand: string[];
  reason: string | null;
}

/** Whether `error` says the path is not there. */
function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Whether something, a link included, is at `path`. */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** Whether `path` is `root` or inside it. */
const within = (root: string, path: string): boolean =>
  path === root || path.startsWith(root + sep);

/**
 * Where writing `file` in the project would really write, links followed, as
 * a path from the project's real folder; null where that is outside it. The
 * real place of what is there now is taken, or of the nearest folder above it
 * that is there, with the rest of the path under it. A link that leads
 * nowhere counts as outside, since where it would lead can't be shown.
 */
async function realDestination(
  cwd: string,
  file: string
): Promise<string | null> {
  const project = resolve(cwd);
  const path = resolve(project, file);
  if (!within(project, path)) return null;
  const root = await realpath(project);
  for (let at = path; within(project, at); at = dirname(at)) {
    if (!(await exists(at))) continue;
    let real: string;
    try {
      real = await realpath(at);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    const destination = join(real, path.slice(at.length));
    return within(root, destination) ? relative(root, destination) : null;
  }
  return relative(project, path);
}

/** Whether writing `file` in the project would write outside it, links followed. */
export async function outsideProject(
  cwd: string,
  file: string
): Promise<boolean> {
  return (await realDestination(cwd, file)) === null;
}

/** The folders a plugin's file never goes into: they are not the project's own files. */
const NOT_THE_PROJECTS = new Set([".git", "node_modules"]);

/**
 * Why Nextly won't write `file`, or null where it may: outside the project,
 * or inside `.git` or `node_modules`, as named or where a link leads.
 */
async function whyNotWritten(
  cwd: string,
  file: string
): Promise<string | null> {
  const destination = await realDestination(cwd, file);
  if (destination === null) {
    return `${file} leads outside the project, through a link, and Nextly never writes outside it`;
  }
  const parts = [...file.split("/"), ...destination.split(sep)];
  return parts.some(part => NOT_THE_PROJECTS.has(part))
    ? `${file} is inside .git or node_modules, as named or through a link, which Nextly never writes to`
    : null;
}

/** The `next.config` file names Next.js reads, in the order it looks for them. */
export const NEXT_CONFIG_NAMES = [
  "next.config.ts",
  "next.config.mjs",
  "next.config.js",
  "next.config.mts",
  "next.config.cjs",
] as const;

/**
 * The file a wrap goes to: for a `next.config` file, whichever the project
 * has beside the declared path, since a project writes it in one of several
 * languages; any other file as declared.
 */
async function wrapTarget(cwd: string, to: string): Promise<string> {
  const name = to.split("/").at(-1) ?? to;
  if (!(NEXT_CONFIG_NAMES as readonly string[]).includes(name)) return to;
  const folder = to.slice(0, to.length - name.length);
  for (const candidate of [name, ...NEXT_CONFIG_NAMES]) {
    if (await exists(join(cwd, folder, candidate))) {
      return `${folder}${candidate}`;
    }
  }
  return to;
}

/** A wrap's plan, and the file's text after it where it can be made. */
async function plannedWrap(
  cwd: string,
  file: Extract<DeclaredFile, { edit: "wrap" }>,
  parser: ConfigParser
): Promise<{ planned: PlannedFile; after?: string }> {
  const path = await wrapTarget(cwd, file.to);
  const wrapper = file.wrapper.export;
  const byHand = (reason: string, lines: string[]) => ({
    planned: {
      path,
      change: "by-hand" as const,
      from: null,
      wrapper,
      byHand: lines,
      reason,
    },
  });
  const blocked = await whyNotWritten(cwd, path);
  const lines = manualWrapLines(file.wrapper.import, wrapper);
  if (blocked !== null) return byHand(blocked, lines);
  const text = await readFile(join(cwd, path), "utf8").catch(() => undefined);
  if (text === undefined) return byHand(`${path} is not there`, lines);
  const edit = nextConfigWrapEdit({
    file: path,
    text,
    parser,
    from: file.wrapper.import,
    wrapper,
  });
  if (edit.kind === "manual") return byHand(edit.reason, edit.lines);
  const planned: PlannedFile = {
    path,
    change: edit.kind === "edit" ? "wrap" : "wrapped",
    from: null,
    wrapper,
    byHand: [],
    reason: null,
  };
  return edit.kind === "edit" ? { planned, after: edit.after } : { planned };
}

/** A copied file left as it is, since a file is there already and is the person's. */
function keptCopy(
  packageName: string,
  file: Extract<DeclaredFile, { from: string }>
): PlannedFile {
  return {
    path: file.to,
    change: "kept",
    from: file.from,
    wrapper: null,
    byHand: [`Add what ${packageName}/${file.from} holds to your ${file.to}.`],
    reason: `${file.to} is there already and is yours, so it is left as it is`,
  };
}

/**
 * A copied file's plan: added, or left to the person where a file is there,
 * it can't be written, or a conflicting file of theirs is there.
 *
 * A conflicting file stops the plugin working beside its own files: a page of
 * the person's for `/` beside a plugin's catch-all route for `/`, or a
 * `middleware.ts` beside a `proxy.ts`, stops `next build` outright. So while
 * one is there nothing is copied, and the plan says to copy the file once the
 * person has moved or removed theirs.
 */
async function plannedCopy(
  cwd: string,
  packageName: string,
  file: Extract<DeclaredFile, { from: string }>,
  conflicts: readonly { path: string }[]
): Promise<PlannedFile> {
  const planned = { path: file.to, from: file.from, wrapper: null };
  if (conflicts.length > 0) {
    const theirs = conflicts.map(conflict => conflict.path).join(" and ");
    return {
      ...planned,
      change: "by-hand",
      byHand: [
        `Copy ${packageName}/${file.from} to ${file.to} once ${theirs} is moved or removed.`,
      ],
      reason: `${theirs} is there, and ${file.to} would clash with it`,
    };
  }
  const blocked = await whyNotWritten(cwd, file.to);
  if (blocked !== null) {
    return {
      ...planned,
      change: "by-hand",
      byHand: [`Copy ${packageName}/${file.from} to ${file.to} yourself.`],
      reason: blocked,
    };
  }
  if (await exists(join(cwd, file.to))) return keptCopy(packageName, file);
  return { ...planned, change: "add", byHand: [], reason: null };
}

/** The files the declaration names, each as adding the plugin would treat it now. */
export async function plannedFiles(
  cwd: string,
  packageName: string,
  declaration: Pick<PluginPackageDeclaration, "files" | "conflictingFiles">,
  parser: ConfigParser
): Promise<PlannedFile[]> {
  const planned: PlannedFile[] = [];
  const conflicts = await presentConflicts(cwd, declaration);
  for (const file of declaration.files ?? []) {
    planned.push(
      "from" in file
        ? await plannedCopy(cwd, packageName, file, conflicts)
        : (await plannedWrap(cwd, file, parser)).planned
    );
  }
  planned.push(...(await conflictsIn(cwd, declaration)));
  return planned;
}

/** The conflicting files the declaration names that the project has. */
export async function presentConflicts(
  cwd: string,
  declaration: Pick<PluginPackageDeclaration, "conflictingFiles">
): Promise<{ path: string; reason: string }[]> {
  const present: { path: string; reason: string }[] = [];
  for (const conflict of declaration.conflictingFiles ?? []) {
    if (await exists(join(cwd, conflict.path))) present.push(conflict);
  }
  return present;
}

/** The conflicting files the project has, as the plan names them. */
async function conflictsIn(
  cwd: string,
  declaration: Pick<PluginPackageDeclaration, "conflictingFiles">
): Promise<PlannedFile[]> {
  return (await presentConflicts(cwd, declaration)).map(conflict => ({
    path: conflict.path,
    change: "conflict",
    from: null,
    wrapper: null,
    byHand: [],
    reason: conflict.reason,
  }));
}

const RECORD = z.looseObject({
  format: z.literal(RECORD_FORMAT),
  plugins: z.record(
    z.string(),
    z.looseObject({
      files: z.array(z.object({ path: z.string(), sha256: z.string() })),
    })
  ),
});

/** The record's shape: each plugin's added files, by package. */
type PluginRecord = z.infer<typeof RECORD>;

/** The record file of a project, beside its config, or at its root where it has none or it is outside. */
export function pluginRecordFile(
  cwd: string,
  configFile: string | undefined
): string {
  const project = resolve(cwd);
  // A config named outside the project (`--config ../x`) keeps no record
  // beside it: nothing is written outside the project folder.
  const beside =
    configFile === undefined ? project : dirname(resolve(configFile));
  return join(within(project, beside) ? beside : project, PLUGIN_RECORD_FILE);
}

/** The record as the file holds it, or a new one where there is none. */
async function readRecord(file: string): Promise<PluginRecord> {
  const text = await readFile(file, "utf8").catch(() => undefined);
  if (text === undefined) return { format: RECORD_FORMAT, plugins: {} };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  const record = RECORD.safeParse(parsed);
  if (!record.success) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${PLUGIN_RECORD_FILE} can't be read as a record of format ${RECORD_FORMAT}: fix it, or remove it if no plugin's files are recorded there.`,
    });
  }
  return record.data;
}

/** A hash of a file's content, as the record keeps it. */
const sha256 = (bytes: Buffer): string =>
  createHash("sha256").update(bytes).digest("hex");

/** Records the files added for `packageName`, beside what the record holds already. */
async function record(
  file: string,
  packageName: string,
  added: readonly { path: string; sha256: string }[]
): Promise<void> {
  if (added.length === 0) return;
  const current = await readRecord(file);
  const entry = current.plugins[packageName] ?? { files: [] };
  const paths = new Set(added.map(each => each.path));
  current.plugins[packageName] = {
    ...entry,
    files: [
      ...entry.files.filter(each => !paths.has(each.path)),
      ...added,
    ].sort((a, b) => a.path.localeCompare(b.path)),
  };
  await writeFile(file, `${JSON.stringify(current, null, 2)}\n`);
}

/** The bytes of a file in the plugin's package, refused where its real place leaves the package. */
async function packageFile(packageDir: string, from: string): Promise<Buffer> {
  const root = await realpath(packageDir);
  let source: string;
  try {
    source = await realpath(join(packageDir, from));
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw NextlyError.conflict({
      reason: "state",
      message: `The plugin's package has no ${from}, which its declaration names.`,
    });
  }
  if (!within(root, source)) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${from} in the plugin's package is a link that leads outside the package.`,
    });
  }
  return readFile(source);
}

/** What adding the files did, each list as paths from the project. */
export interface ProjectFilesAdded {
  added: string[];
  wrapped: string[];
  /** Files the person adds to or wraps by hand, and their own files that conflict. */
  left: PlannedFile[];
}

export interface AddProjectFilesInput {
  cwd: string;
  packageName: string;
  /** The installed package's folder, the files are copied from. */
  packageDir: string;
  declaration: Pick<PluginPackageDeclaration, "files" | "conflictingFiles">;
  parser: ConfigParser;
  /** The record file, from `pluginRecordFile`. */
  recordFile: string;
}

/** Refuses a record that leads out of the project, or into .git or node_modules, before any file is written. */
async function checkRecordWritable(cwd: string, recordFile: string) {
  const blocked = await whyNotWritten(cwd, relative(resolve(cwd), recordFile));
  if (blocked !== null) {
    throw NextlyError.conflict({
      reason: "state",
      message: `${PLUGIN_RECORD_FILE} can't be written: ${blocked}.`,
    });
  }
}

/** What adding one file did: added with its hash, wrapped, or left to the person. */
type OneFile =
  | { kind: "added"; path: string; sha256: string }
  | { kind: "wrapped"; path: string }
  | { kind: "left"; planned: PlannedFile }
  | { kind: "none" };

/** Wraps one file where it can be done safely. */
async function wrapOne(
  input: AddProjectFilesInput,
  file: Extract<DeclaredFile, { edit: "wrap" }>
): Promise<OneFile> {
  const { planned, after } = await plannedWrap(input.cwd, file, input.parser);
  if (after !== undefined) {
    await writeFile(join(input.cwd, planned.path), after);
    return { kind: "wrapped", path: planned.path };
  }
  return planned.change === "wrapped"
    ? { kind: "none" }
    : { kind: "left", planned };
}

/** Copies one file from the package, never over a file that is there. */
async function copyOne(
  input: AddProjectFilesInput,
  file: Extract<DeclaredFile, { from: string }>,
  conflicts: readonly { path: string }[]
): Promise<OneFile> {
  const planned = await plannedCopy(
    input.cwd,
    input.packageName,
    file,
    conflicts
  );
  if (planned.change !== "add") return { kind: "left", planned };
  const bytes = await packageFile(input.packageDir, file.from);
  const target = join(input.cwd, file.to);
  await mkdir(dirname(target), { recursive: true });
  try {
    // `wx`: a file made at the path since the plan is the person's too.
    await writeFile(target, bytes, { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return { kind: "left", planned: keptCopy(input.packageName, file) };
  }
  return { kind: "added", path: file.to, sha256: sha256(bytes) };
}

/**
 * Adds the declared files as they stand now: copies each new one from the
 * package (never over a file, even one made since the plan), wraps where it
 * can, records each file added, and answers what it left to the person.
 */
export async function addProjectFiles(
  input: AddProjectFilesInput
): Promise<ProjectFilesAdded> {
  await checkRecordWritable(input.cwd, input.recordFile);
  const result: ProjectFilesAdded = { added: [], wrapped: [], left: [] };
  const recorded: { path: string; sha256: string }[] = [];
  const conflicts = await presentConflicts(input.cwd, input.declaration);
  for (const file of input.declaration.files ?? []) {
    const done =
      "edit" in file
        ? await wrapOne(input, file)
        : await copyOne(input, file, conflicts);
    if (done.kind === "added") {
      result.added.push(done.path);
      recorded.push({ path: done.path, sha256: done.sha256 });
    } else if (done.kind === "wrapped") {
      result.wrapped.push(done.path);
    } else if (done.kind === "left") {
      result.left.push(done.planned);
    }
  }
  result.left.push(...(await conflictsIn(input.cwd, input.declaration)));
  await record(input.recordFile, input.packageName, recorded);
  return result;
}
