/**
 * A project's migrations are one line: each is written from the one before
 * it, and its snapshot says which (`parent`, `snapshot-io.ts`).
 *
 * A migration accounts for its parent and everything its parent accounts
 * for. Two migrations that do not account for each other were written
 * without each other: by two writers at once (one stopped past its hold on
 * the migration files while the other wrote), or on two branches merged
 * afterwards. Each was diffed against a snapshot that knows nothing of the
 * other, so the newest snapshot lacks one side's changes until a migration
 * records the merge: one written with both in the folder, whose snapshot
 * names the other branch's end beside its parent (`merges`). That is the
 * next `nextly migrate:create`. Until then the history is refused where the
 * migrations are used, with the files named.
 *
 * A snapshot that names no parent of its own (written before parents were
 * recorded, or copied by hand for a hand-written migration) is trusted in
 * its file order: it accounts for every migration named before it, so
 * nothing of an existing project is refused. So is one whose parent is no
 * longer in the folder, since an older migration may be removed on purpose.
 *
 * @module domains/schema/migrate/history-line
 */
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { MigrationGroup } from "../../../cli/utils/migration-discovery";
import { NextlyError } from "../../../errors/nextly-error";
import { LOCALIZATION_INTENT_HEADER } from "../../i18n/migration/migration-intent";
import { recordedSnapshotNames } from "../migrate-create/snapshot-io";

import { overlapOf } from "./branch-overlap";
import { BLANK_FILE_LINE } from "./history-line-names";
import { groupMigrationFiles } from "./migration-groups";
import { compareMigrationBaseNames } from "./migration-order";
import { readUnchanged } from "./read-unchanged";
import { isUpMarker } from "./sql-sections";

// In a module that imports nothing, so the CLI's error table reads them without this module's
// imports; re-exported here, where the history's readers find them.
export { BLANK_FILE_LINE };
export {
  HISTORY_FORKED_REASON,
  MIGRATION_PLACE_STATED_TWICE_REASON,
} from "./history-line-names";

/** Migrations written without each other, with no migration recording them together. */
export interface UnrecordedMerge {
  /**
   * What the branches were written from, by base name: null for the
   * project's start, and undefined where they do not share it.
   */
  parent: string | null | undefined;
  /** The first migration of each branch, by base name, in file order. */
  migrations: string[];
  /** Every migration of every branch, in file order. */
  members: string[];
  /**
   * Every file of each branch, by base name, in file order: its migrations, and the translation
   * files written in the same run as one of them, which have no snapshot.
   */
  branches: string[][];
  /**
   * The branch that holds the folder's newest snapshot, the one `nextly
   * migrate:create` writes from: what the others were written without.
   */
  newest: string[];
  /**
   * What more than one branch changes, as `table` or `table.column`: the
   * branches cannot be applied one after another where there is any, since
   * each was written against the same thing as it stood before the other.
   * Undefined where nothing says what one of them changes: the one a branch was written from is no
   * longer in the folder, or a blank migration is among them and nothing generated shows one, since
   * what the blank one makes is in no snapshot.
   */
  overlap: string[] | undefined;
  /**
   * The migration the branches were written from, where its snapshot records no tables, as a
   * project template's does not: nothing then says whether they change the same thing.
   */
  unread?: string;
  /** Whether a blank migration, written by hand, is among them. */
  blank: boolean;
}

/** A migration of the folder, as its snapshot places it in the line. */
interface Placed {
  base: string;
  /**
   * The parent its snapshot records: a name, null for a project's first
   * migration, or undefined where it records none of its own.
   */
  parent: string | null | undefined;
  /** The other branch ends its snapshot records a merge of. */
  merges: readonly string[];
  /**
   * The path of its snapshot file, read again for the tables it records only
   * where two branches are compared (`overlapOf`). Undefined for a blank
   * migration, which has none.
   */
  snapshot?: string;
  /** Set for a blank migration: a file with no snapshot, placed by its own header. */
  blank?: true;
}

/** The lines a blank migration's file states where it stands with, in its header. */
const BLANK_PARENT = /^-- Parent: (.+)$/m;
const BLANK_MERGES = /^-- Merges: (.+)$/m;

/**
 * The header lines a blank migration states its place with
 * (`formatBlankFile`): the migration it was written after, and the other
 * branch ends in the folder then. A blank migration has no snapshot to say
 * so, and is written by hand, so two written without each other are as much
 * a fork as two generated ones.
 */
export function blankLineHeader(line: {
  parent: string | null;
  merges: readonly string[];
}): string {
  return (
    `-- Parent: ${line.parent ?? "none"}\n` +
    (line.merges.length > 0
      ? `-- Merges: ${[...line.merges].sort().join(", ")}\n`
      : "")
  );
}

/**
 * The header of a migration file's `content`, as its lines: the lines above the one where
 * `nextly migrate` opens the UP section (`isUpMarker`, over each line trimmed as the runner trims
 * it), or every line where there is none. A blank migration states what it is here and only
 * here: a comment among the statements below that reads like a mark says nothing of the file.
 * The one reading of the header, for every reader of a blank migration's marks, and for the
 * dialect a file's header names (`cli/utils/project-dialect.ts`).
 */
export function headerLinesOf(content: string): string[] {
  const lines = content.split(/\r?\n/);
  const up = lines.findIndex(line => isUpMarker(line.trim()));
  return up === -1 ? lines : lines.slice(0, up);
}

/**
 * Where a blank migration's `content` places `base`, read in its header (`headerLinesOf`), or
 * undefined where the header says nothing.
 */
function placedByHeader(content: string, base: string): Placed | undefined {
  const header = headerLinesOf(content).join("\n");
  const parent = BLANK_PARENT.exec(header)?.[1].trim();
  if (parent === undefined) return undefined;
  return {
    base,
    parent: parent === "none" ? null : parent,
    merges: (BLANK_MERGES.exec(header)?.[1] ?? "")
      .split(",")
      .map(each => each.trim())
      .filter(each => each !== ""),
    blank: true,
  };
}

/** The migrations a stated place names: its parent, and the merges it records. */
function writtenFromPlace(placed: Placed): string[] {
  return [
    ...(typeof placed.parent === "string" ? [placed.parent] : []),
    ...placed.merges,
  ];
}

/** One file of a migration, as its header reads (`headerLinesOf`). */
interface FileStatement {
  file: string;
  /** Whether it marks its migration blank (`isBlankMigration`). */
  marked: boolean;
  /** Where it places its migration, undefined where it states no place. */
  placed: Placed | undefined;
}

/**
 * The folder's migrations whose names are not in `withSnapshot`, each read once with its
 * dialect variants as the runner groups them (`groupMigrationFiles`): every file's header, the
 * base file first. A migration states what it is once, in any of its files, so each reader of a
 * blank migration reads all of them, never one file as a migration of its own.
 */
async function unsnapshottedIn(
  migrationsDir: string,
  withSnapshot: ReadonlySet<string>
): Promise<{ base: string; files: FileStatement[] }[]> {
  const read: { base: string; files: FileStatement[] }[] = [];
  const groups = groupMigrationFiles(await sqlFilesIn(migrationsDir));
  for (const group of groups.values()) {
    if (withSnapshot.has(group.baseName)) continue;
    const files: FileStatement[] = [];
    for (const { file } of baseFileFirst(group)) {
      const content = await readIfPresent(resolve(migrationsDir, file));
      // Gone since the folder was listed (a writer taking its own files back): no file of it.
      if (content === undefined) continue;
      files.push({
        file,
        marked: isBlankMigration(content),
        placed: placedByHeader(content, group.baseName),
      });
    }
    read.push({ base: group.baseName, files });
  }
  return read;
}

/** The text of the file at `path`, or undefined where there is none. */
async function readIfPresent(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** The text of each file of the migrations `bases`, by migration: its own and its dialect variants. */
export async function textsOfMigrations(
  migrationsDir: string,
  bases: ReadonlySet<string>
): Promise<Map<string, string[]>> {
  const texts = new Map<string, string[]>();
  const groups = groupMigrationFiles(await sqlFilesIn(migrationsDir));
  for (const base of bases) {
    const read: string[] = [];
    for (const { file } of groups.get(base)?.variants ?? []) {
      const text = await readIfPresent(resolve(migrationsDir, file));
      if (text !== undefined) read.push(text);
    }
    texts.set(base, read);
  }
  return texts;
}

/** A migration group's files, its base file (`<base>.sql`) first and its variants after. */
function baseFileFirst(group: MigrationGroup): MigrationGroup["variants"] {
  return [
    ...group.variants.filter(variant => variant.dialect === undefined),
    ...group.variants.filter(variant => variant.dialect !== undefined),
  ];
}

/**
 * The one place a migration's files state: a file that states none follows the others, and
 * undefined where none does. Two files that state different places leave no one place to read,
 * and are refused (`placeStatedTwiceError`) rather than either followed.
 */
function agreedPlace(
  base: string,
  files: readonly FileStatement[]
): Placed | undefined {
  const stating = files.flatMap(({ file, placed }) =>
    placed === undefined ? [] : [{ file, placed }]
  );
  const [first] = stating;
  if (first === undefined) return undefined;
  const other = stating.find(
    each => placeLines(each.placed) !== placeLines(first.placed)
  );
  if (other !== undefined) throw placeStatedTwiceError(base, first, other);
  return first.placed;
}

/** What a header states of a migration's place: the migration it was written after, and merges. */
type StatedPlace = Pick<Placed, "parent" | "merges">;

/**
 * A stated place as the header lines that state it (`blankLineHeader`, its merges in name
 * order), each in backticks: two files state the same place where these are equal.
 */
function placeLines(placed: StatedPlace): string {
  return blankLineHeader({
    parent: placed.parent ?? null,
    merges: placed.merges,
  })
    .trim()
    .split("\n")
    .map(line => `\`${line}\``)
    .join(" ");
}

/**
 * The refusal of a migration two of whose files state different places: what each states, why a
 * migration has one place, and what to edit. Laid out as three sentences, kept in the log
 * context as its parts for the CLI's error shape.
 */
export function placeStatedTwiceError(
  base: string,
  first: { file: string; placed: StatedPlace },
  other: { file: string; placed: StatedPlace }
): NextlyError {
  const what = `The files of migration ${base} state different places in the history: \`${first.file}\` states ${placeLines(first.placed)}, and \`${other.file}\` states ${placeLines(other.placed)}.`;
  const why =
    "A dialect's variant runs in place of the base file on its dialect and is the same migration, so the migration has one place in the history.";
  const next = `Make the \`-- Parent:\` and \`-- Merges:\` lines the same in every file of ${base} that states them, or keep them in the base file alone.`;
  return NextlyError.conflict({
    reason: "state",
    message: `${what} ${why} ${next}`,
    logContext: {
      // Spelt out, as `MIGRATION_PLACE_STATED_TWICE_REASON` holds it, for the CLI's mapping.
      reason: "migration place stated twice",
      migration: base,
      files: [first.file, other.file],
      parts: { what, why, next },
    },
  });
}

/**
 * The folder's blank migrations whose names are not in `withSnapshot`, by name: those any of
 * whose files carries the blank mark (`isBlankMigration`), read once with their dialect variants.
 * For `migrate:check`, which pairs a blank migration's files with no snapshot.
 */
export async function blankMigrationNames(
  migrationsDir: string,
  withSnapshot: ReadonlySet<string>
): Promise<Set<string>> {
  const names = new Set<string>();
  for (const { base, files } of await unsnapshottedIn(
    migrationsDir,
    withSnapshot
  )) {
    if (files.some(each => each.marked)) names.add(base);
  }
  return names;
}

/**
 * Each blank migration of the folder whose name is not in `withSnapshot`, by name, with every
 * migration any of its files states it was written from (`blankLineHeader`). Files that state
 * different places are not refused here: every one's is counted. For a reader that must not take
 * a file away from under a migration written from it.
 */
export async function blankMigrationsWrittenFrom(
  migrationsDir: string,
  withSnapshot: ReadonlySet<string>
): Promise<Map<string, string[]>> {
  const writtenFrom = new Map<string, string[]>();
  for (const { base, files } of await unsnapshottedIn(
    migrationsDir,
    withSnapshot
  )) {
    const from = new Set(
      files.flatMap(({ placed }) =>
        placed === undefined ? [] : writtenFromPlace(placed)
      )
    );
    if (from.size > 0) writtenFrom.set(base, [...from]);
  }
  return writtenFrom;
}

/**
 * Whether `content` is a blank migration's: a file for SQL its author writes, which
 * `migrate:create --blank` pairs with no snapshot. It says so in one of two ways: the header
 * that states its place (`blankLineHeader`), or the template's own line (`BLANK_FILE_LINE`),
 * which a file written before blank files stated a place also carries. Both are read in the
 * header (`headerLinesOf`), as the history reads a blank migration's place. A generated
 * migration carries neither.
 */
export function isBlankMigration(content: string): boolean {
  return (
    placedByHeader(content, "") !== undefined ||
    headerLinesOf(content).some(line => line.trim() === BLANK_FILE_LINE)
  );
}

/**
 * Where `content`, the text of `base`'s snapshot, places it: no parent
 * where it records none (written before parents were), where it was written
 * for another migration (copied by hand), or where it cannot be read as a
 * snapshot, which the checks of snapshots themselves name.
 */
function placedBy(content: string, base: string): Placed {
  const unread: Placed = { base, parent: undefined, merges: [] };
  try {
    const { parent, migration, merges } = JSON.parse(content) as {
      parent?: unknown;
      migration?: unknown;
      merges?: unknown;
    };
    if (migration !== base) return unread;
    if (parent !== null && typeof parent !== "string") return unread;
    return {
      ...unread,
      parent,
      merges: Array.isArray(merges)
        ? merges.filter((each): each is string => typeof each === "string")
        : [],
    };
  } catch {
    return unread;
  }
}

/** Where the snapshot at `path` places `base` (`placedBy`), read only when it changed (`readUnchanged`). */
async function placedBySnapshotAt(path: string, base: string): Promise<Placed> {
  const placed = await readUnchanged("history-line placement", path, text =>
    placedBy(text, base)
  );
  return { ...placed, snapshot: path };
}

/**
 * The folder's migrations in file order, each as its snapshot places it.
 * Read from the snapshots that record a written migration
 * (`recordedSnapshotNames`), so one whose migration file is not there is
 * part of no line.
 */
async function placedIn(migrationsDir: string): Promise<Placed[]> {
  const metaDir = resolve(migrationsDir, "meta");
  const placed: Placed[] = [];
  for (const file of await recordedSnapshotNames(metaDir)) {
    const base = file.slice(0, -".snapshot.json".length);
    placed.push(await placedBySnapshotAt(resolve(metaDir, file), base));
  }
  // And each blank migration that states its own place: a migration with no
  // snapshot, read once with its dialect variants (`<base>.mysql.sql`) as the
  // runner groups them, so a variant is no migration of its own, and placed
  // where any of its files says (`agreedPlace`).
  const withSnapshot = new Set(placed.map(each => each.base));
  for (const { base, files } of await unsnapshottedIn(
    migrationsDir,
    withSnapshot
  )) {
    const blank = agreedPlace(base, files);
    if (blank !== undefined) placed.push(blank);
  }
  return placed.sort((a, b) => compareMigrationBaseNames(a.base, b.base));
}

/** The `.sql` files of a folder, or none where there is no such folder. */
async function sqlFilesIn(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter(file => file.endsWith(".sql"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** The line as read: each migration, and what each accounts for. */
interface Line {
  placed: readonly Placed[];
  /** Every migration `base` accounts for, itself left out. */
  known(base: string): ReadonlySet<string>;
}

/** The folder's line, for a reader of the schema its migrations make (`line-states.ts`). */
export interface HistoryLine {
  /** Each migration in file order, with where it says it stands. */
  placed: readonly Pick<Placed, "base" | "parent" | "merges">[];
  known(base: string): ReadonlySet<string>;
  /** The ends of the line's branches: one, or none, where it is one line. */
  heads(): string[];
}

/** Reads the line of the migrations in `migrationsDir`. */
export async function readHistoryLine(
  migrationsDir: string
): Promise<HistoryLine> {
  const line = lineOf(await placedIn(migrationsDir));
  return { ...line, heads: () => headsOf(line) };
}

/**
 * What each migration accounts for: its parent and the branch ends it
 * merges, and all they account for in turn. One that names no parent of its
 * own accounts for every migration named before it.
 */
function lineOf(placed: readonly Placed[]): Line {
  const byBase = new Map(placed.map(each => [each.base, each]));
  /** Every migration that runs before `base`: what one trusted in file order accounts for. */
  const before = (base: string) =>
    placed
      .filter(other => compareMigrationBaseNames(other.base, base) < 0)
      .map(other => other.base);
  const steps = (each: Placed): readonly string[] => {
    if (each.parent === undefined) return before(each.base);
    if (each.parent === null) return each.merges;
    // A parent that is no longer in the folder (removed on purpose) stands
    // for everything that ran before it: the migration accounts for those,
    // and not for one written from the same parent beside it.
    return byBase.has(each.parent)
      ? [each.parent, ...each.merges]
      : [...before(each.parent), ...each.merges];
  };
  const memo = new Map<string, ReadonlySet<string>>();
  const known = (base: string): ReadonlySet<string> => {
    const done = memo.get(base);
    if (done !== undefined) return done;
    const all = new Set<string>();
    const queue = [base];
    for (let at = queue.pop(); at !== undefined; at = queue.pop()) {
      const each = byBase.get(at);
      if (each === undefined) continue;
      for (const next of steps(each)) {
        if (all.has(next) || next === base) continue;
        all.add(next);
        queue.push(next);
      }
    }
    memo.set(base, all);
    return all;
  };
  return { placed, known };
}

/**
 * The ends of the line's branches: each migration that records a parent and
 * that no other migration accounts for. One where the history is one line.
 */
function headsOf(line: Line): string[] {
  return line.placed
    .filter(
      each =>
        each.parent !== undefined &&
        !line.placed.some(
          other => other !== each && line.known(other.base).has(each.base)
        )
    )
    .map(each => each.base);
}

/**
 * The branch ending at `head`: `head` and each migration it accounts for
 * that no other branch end does, in file order.
 */
function branchOf(line: Line, head: string, heads: readonly string[]) {
  const shared = new Set(
    heads.filter(other => other !== head).flatMap(o => [...line.known(o)])
  );
  return [...line.known(head), head]
    .filter(
      base =>
        !shared.has(base) &&
        line.placed.find(each => each.base === base)?.parent !== undefined
    )
    .sort();
}

/** The moment a migration is named for, in milliseconds, or undefined where its name holds none. */
function momentOf(base: string): number | undefined {
  const parts = /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)_(\d{3})_/.exec(base);
  if (parts === null) return undefined;
  const [year, month, day, hour, minute, second, ms] = parts
    .slice(1)
    .map(Number);
  return Date.UTC(year, month - 1, day, hour, minute, second, ms);
}

/**
 * The translation files written in the same run as each of `members`, by it. They have no snapshot
 * to say so: a run names its files one millisecond apart, around the migration itself.
 */
async function translationFilesBeside(
  migrationsDir: string,
  members: readonly string[]
): Promise<Map<string, string[]>> {
  const at = new Map<number, string>();
  for (const base of groupMigrationFiles(
    await sqlFilesIn(migrationsDir)
  ).keys()) {
    const moment = momentOf(base);
    if (moment !== undefined && !members.includes(base)) at.set(moment, base);
  }
  const beside = new Map<string, string[]>();
  for (const member of members) {
    const moment = momentOf(member);
    if (moment === undefined) continue;
    const files: string[] = [];
    for (const step of [-1, 1]) {
      for (let next = moment + step; at.has(next); next += step) {
        const base = at.get(next) ?? "";
        const texts = await textsOfMigrations(migrationsDir, new Set([base]));
        const says = (texts.get(base) ?? []).some(text =>
          headerLinesOf(text).some(line =>
            line.startsWith(LOCALIZATION_INTENT_HEADER)
          )
        );
        if (!says) break;
        files.push(base);
      }
    }
    beside.set(member, files);
  }
  return beside;
}

/**
 * The merge the folder's history does not record, or none: the branches
 * written without each other, where more than one migration is accounted
 * for by no other.
 */
export async function unrecordedMerges(
  migrationsDir: string
): Promise<UnrecordedMerge[]> {
  const line = lineOf(await placedIn(migrationsDir));
  const heads = headsOf(line);
  if (heads.length < 2) return [];
  const branches = heads.map(head => branchOf(line, head, heads));
  const parentOf = (base: string) =>
    line.placed.find(each => each.base === base)?.parent;
  const starts = branches.map(branch => branch[0]);
  const parents = new Set(starts.map(parentOf));
  const parent = parents.size === 1 ? [...parents][0] : undefined;
  const members = branches.flat().sort();
  // The folder's newest snapshot by name is the one a migration is written
  // from, whichever branch end sorts last.
  const inMerge = line.placed.filter(each => members.includes(each.base));
  const blank = inMerge.some(each => each.blank === true);
  const besides = await translationFilesBeside(migrationsDir, members);
  const latest =
    inMerge.findLast(each => each.blank !== true) ?? inMerge.at(-1);
  return [
    {
      parent,
      migrations: [...starts].sort(),
      members,
      branches: branches
        .map(branch =>
          branch.flatMap(base => [base, ...(besides.get(base) ?? [])]).sort()
        )
        .sort(([a], [b]) => compareMigrationBaseNames(a, b)),
      newest:
        branches.find(branch => branch.includes(latest?.base ?? "")) ?? [],
      ...(await comparedOverlap({
        line,
        branches,
        heads,
        members,
        blank,
        textsOf: bases => textsOfMigrations(migrationsDir, bases),
      })),
      blank,
    },
  ];
}

/**
/**
 * What the branches change in common, as their snapshots tell it (`overlapOf`). Where a blank
 * migration is among them, what the generated ones show in common stands whatever it makes, and
 * where they show nothing it is undefined: what the blank one makes is in no snapshot.
 */
async function comparedOverlap(
  args: Omit<Parameters<typeof overlapOf>[0], "line"> & {
    line: Line;
    branches: readonly (readonly string[])[];
    blank: boolean;
  }
): Promise<Pick<UnrecordedMerge, "overlap" | "unread">> {
  const { line, branches, blank, ...compared } = args;
  if (!blank) return overlapOf({ line, ...compared });
  const generated = new Set(
    line.placed.filter(each => each.blank !== true).map(each => each.base)
  );
  // Each branch's last generated migration; a branch of blank ones alone shows no change.
  const heads = branches.flatMap(branch => {
    const own = branch.filter(base => generated.has(base));
    const end = own.findLast(
      base => !own.some(other => line.known(other).has(base))
    );
    return end === undefined ? [] : [end];
  });
  if (heads.length < 2) return { overlap: undefined };
  const { overlap } = await overlapOf({
    line,
    heads,
    members: compared.members.filter(base => generated.has(base)),
    textsOf: compared.textsOf,
  });
  return { overlap: overlap?.length ? overlap : undefined };
}

/**
 * The branch ends a migration written now from `parent` records a merge of:
 * each end of the folder's line that is not `parent`. None in a history
 * that is one line, where the only end is the parent itself.
 */
export async function mergedBy(
  migrationsDir: string,
  parent: string | null
): Promise<string[]> {
  const line = lineOf(await placedIn(migrationsDir));
  return headsOf(line).filter(head => head !== parent);
}

/**
 * Where a blank migration written now stands: after the folder's newest
 * migration, and recording a merge of every other branch end
 * (`blankLineHeader`).
 */
export async function blankLineIn(
  migrationsDir: string
): Promise<{ parent: string | null; merges: string[] }> {
  const line = lineOf(await placedIn(migrationsDir));
  const parent = line.placed.at(-1)?.base ?? null;
  return {
    parent,
    merges: headsOf(line).filter(head => head !== parent),
  };
}

/** `names` as a sentence lists them: "a and b", "a, b and c". */
function listed(names: readonly string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

const COUNTS = ["", "", "Two", "Three", "Four", "Five"];

const file = (base: string) => `${base}.sql`;

/** What happened, for an unrecorded merge. */
function whatOf(merge: UnrecordedMerge): string {
  const names = merge.migrations.map(file);
  if (merge.parent === undefined) {
    return `${listed(names)} were written without each other.`;
  }
  const from =
    merge.parent === null
      ? "each as this project's first"
      : `from ${file(merge.parent)}`;
  const count = COUNTS[names.length] ?? String(names.length);
  return `${count} migrations were written ${from}: ${listed(names)}.`;
}

/** An unrecorded merge as its refusal says it, or undefined where it is not refused. */
function mergeLines(
  merge: UnrecordedMerge,
  applied: ReadonlySet<string> | undefined
): { what: string; why: string; next: string } | undefined {
  const done = merge.members.filter(base => applied?.has(base) === true);
  const pending = merge.members.filter(base => !done.includes(base));
  // Each already applied here: the history is what it is, and nothing is
  // left to refuse.
  if (pending.length === 0) return undefined;
  const one = pending.length === 1;
  const why =
    done.length > 0
      ? `${listed(done.map(file))} ${done.length === 1 ? "is" : "are"} applied on this database, and ` +
        `${listed(pending.map(file))} ${one ? "was" : "were"} written without ` +
        `${done.length === 1 ? "its" : "their"} changes, so ${one ? "it was" : "they were"} not applied.`
      : "Each was written without the others' changes, so none of them was applied: " +
        "nothing yet records them together.";
  return { what: whatOf(merge), why, next: nextFor(merge, applied) };
}

/** The files to delete so that one branch is left: each of them, where a branch has several. */
function whichToDelete(
  merge: UnrecordedMerge,
  applied: ReadonlySet<string> | undefined
): string {
  const { branches, members } = merge;
  const two = branches.length === 2;
  if (members.some(base => applied?.has(base) === true)) {
    const left = branches.flat().filter(base => applied?.has(base) !== true);
    return `${listed(left.sort().map(file))}, with ${left.length === 1 ? "its snapshot" : "their snapshots"}`;
  }
  if (branches.every(branch => branch.length === 1)) {
    return two
      ? "one of them, with its snapshot"
      : "all but one of them, with their snapshots";
  }
  const each = branches.map(branch => listed(branch.map(file))).join("; or ");
  return two
    ? `every file of one branch, with its snapshots (${each})`
    : `every file of all branches but one, with their snapshots (${each})`;
}

/**
 * What to do about an unrecorded merge. Branches that change different
 * things apply one after another, and a migration recording the merge is all
 * that is missing. Branches that change the same thing do not: each was
 * written against it as it stood before the other, so one of them is
 * deleted and its change written again after the other.
 */
function nextFor(
  merge: UnrecordedMerge,
  applied: ReadonlySet<string> | undefined
): string {
  const record = merge.blank
    ? "Run `nextly migrate:create --blank --name record_merge` to record that they apply in this order"
    : "Run `nextly migrate:create --name record_merge` to record the merge";
  const again =
    "then run `nextly migrate:create` again so its change is written after the other";
  const two = merge.migrations.length === 2;
  const which = whichToDelete(merge, applied);
  if (merge.unread !== undefined) {
    return (
      `The snapshot of ${file(merge.unread)} records no tables, as a project template's does not, ` +
      `so nothing says whether they change the same thing: delete ${which}, ${again}.`
    );
  }
  if (merge.overlap === undefined) {
    return `${record}; if they change the same thing, delete ${which}, instead, ${again}.`;
  }
  if (merge.overlap.length === 0) return `${record}.`;
  const same = listed(merge.overlap.slice(0, 3));
  const more = merge.overlap.length > 3 ? " and more" : "";
  return (
    `They both change ${same}${more}, so they cannot ${two ? "both" : "all"} stay: ` +
    `delete ${which}, ${again}.`
  );
}

/**
 * The refusal of a history with a merge nothing records, or undefined where
 * there is none to refuse. `applied` is the migrations a database records
 * applied, by base name, where the command reads one: a merge with one side
 * applied there names the other as the one not applied, and one applied
 * whole is passed. The message is three sentences a terminal prints as what
 * happened, why, and what to do; the merges are in the log context.
 */
export function forkedHistoryError(
  merges: readonly UnrecordedMerge[],
  applied?: ReadonlySet<string>
): NextlyError | undefined {
  const refused = merges.flatMap(merge => {
    const lines = mergeLines(merge, applied);
    return lines === undefined ? [] : [{ merge, lines }];
  });
  if (refused.length === 0) return undefined;
  return new NextlyError({
    code: "CONFLICT",
    publicMessage: refused
      .map(({ lines }) => `${lines.what} ${lines.why} ${lines.next}`)
      .join("\n"),
    logContext: {
      // Spelt out, as `HISTORY_FORKED_REASON` holds it: the check that every
      // refusal a command prints has a code of its own reads it here.
      reason: "migration history forked",
      merges: refused.map(({ merge }) => merge),
      lines: refused.map(({ lines }) => lines),
    },
  });
}

/**
 * Refuses where the folder's history holds a merge nothing records
 * (`forkedHistoryError`): asked before a command applies the migrations or
 * checks them, and before a Schema Builder save writes another after them.
 * `nextly migrate:create` asks `refuseUnrecordableMerge` instead: it is what
 * records a merge.
 */
export async function refuseForkedHistory(
  migrationsDir: string,
  applied?: ReadonlySet<string>
): Promise<void> {
  const refusal = forkedHistoryError(
    await unrecordedMerges(migrationsDir),
    applied
  );
  if (refusal !== undefined) throw refusal;
}

/**
 * Refuses, for `nextly migrate:create`, a merge it cannot record: branches
 * that change the same thing, where a migration written after both would
 * stand on two that cannot be applied one after the other. Branches that
 * change different things are not refused: the run records them. Those of
 * which nothing says what they change, since what they were written from
 * records no tables, are.
 */
export async function refuseUnrecordableMerge(
  migrationsDir: string
): Promise<void> {
  const merges = await unrecordedMerges(migrationsDir);
  const refusal = forkedHistoryError(
    merges.filter(
      merge => (merge.overlap ?? []).length > 0 || merge.unread !== undefined
    )
  );
  if (refusal !== undefined) throw refusal;
}

/**
 * What `nextly migrate:create` says where it found nothing to write and the
 * history holds a merge with a blank migration that nothing records. A blank
 * migration has no snapshot, so nothing says what it changes: the migrations
 * written without the newest may repeat its change, and the merge is recorded
 * by another blank one. Undefined where the history is one line, and where
 * every migration of the merge has a snapshot, since the run records that.
 */
export async function nothingToRecordNotice(
  migrationsDir: string
): Promise<string | undefined> {
  const [merge] = await unrecordedMerges(migrationsDir);
  if (merge?.blank !== true) return undefined;
  const others = merge.members.filter(base => !merge.newest.includes(base));
  const one = others.length === 1;
  return (
    `${whatOf(merge)} The configuration is what ${file(merge.newest.at(-1) ?? "")} records, ` +
    `so there is no merge to write. ${listed(others.map(file))} ${one ? "was" : "were"} written ` +
    `without it: if ${one ? "its change is" : "their changes are"} the same, or no longer wanted, ` +
    `delete ${one ? "it and its snapshot" : "them and their snapshots"}; if ${one ? "it is" : "they are"} ` +
    "wanted, make the change in the configuration and run `nextly migrate:create` again." +
    " To record that the blank migrations among them apply in this order, run `nextly migrate:create --blank --name record_merge`."
  );
}
