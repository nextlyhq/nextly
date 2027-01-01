/**
 * The schema a set of a project's migrations makes together, where branches wrote some of them
 * without each other (`history-line.ts`).
 *
 * A snapshot records everything its own migration accounts for, and nothing a branch beside it
 * changed. So the schema two branches make together is in neither snapshot: it is what they share
 * with each branch's own change to that, one after the other. `migrate:create` plans from it, and
 * `nextly migrate` judges each file by it, so both read the merged history the same way.
 *
 * Where no migration was written without another, every answer is a snapshot as its file holds it.
 *
 * @module domains/schema/migrate/line-states
 */
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  loadRecordedSnapshot,
  newestSnapshotName,
  recordedSnapshotNames,
  type LatestSnapshot,
  type SnapshotFile,
  type TemplateStart,
} from "../migrate-create/snapshot-io";

import {
  headerLinesOf,
  readHistoryLine,
  textsOfMigrations,
  type HistoryLine,
} from "./history-line";
import { RECORDS_MERGE_LINE } from "./history-line-names";
import { compareMigrationBaseNames } from "./migration-order";

const SNAPSHOT_SUFFIX = ".snapshot.json";

/** The migration the snapshot file `name` is beside. */
const migrationOf = (name: string) => name.slice(0, -SNAPSHOT_SUFFIX.length);

/** A migration's snapshot by the migration's name, or null where it has none. */
type SnapshotOf = (name: string) => Promise<SnapshotFile | null>;

/** What a snapshot records of the schema, apart from what it says of its own file. */
const RECORDED_PARTS = [
  "snapshot",
  "contributions",
  "owners",
  "entities",
  "permissions",
] as const;

type Plain = Record<string, unknown>;

function isPlain(value: unknown): value is Plain {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** What tells an entry of a list from the others: itself where it is a word, else its name. */
function entryKey(entry: unknown): string | undefined {
  if (typeof entry === "string") return entry;
  if (!isPlain(entry)) return undefined;
  for (const key of ["name", "slug", "column", "value"]) {
    if (typeof entry[key] === "string") return entry[key];
  }
  return undefined;
}

/** `list` by each entry's key, or undefined where one has none or two share one. */
function byEntryKey(
  list: readonly unknown[]
): Map<string, unknown> | undefined {
  const keyed = new Map<string, unknown>();
  for (const entry of list) {
    const key = entryKey(entry);
    if (key === undefined || keyed.has(key)) return undefined;
    keyed.set(key, entry);
  }
  return keyed;
}

/** The change `from` to `to` made to `onto`, entry by entry: what it leaves alone stays. */
function changedEntries(
  onto: ReadonlyMap<string, unknown>,
  from: ReadonlyMap<string, unknown>,
  to: ReadonlyMap<string, unknown>
): Map<string, unknown> {
  const result = new Map(onto);
  for (const key of from.keys()) if (!to.has(key)) result.delete(key);
  for (const [key, value] of to) {
    const changed = withChange(onto.get(key), from.get(key), value);
    if (changed !== undefined) result.set(key, changed);
  }
  return result;
}

/**
 * `onto` with the change from `from` to `to` made to it. An object is changed key by key and a
 * list of named entries entry by entry, so two changes to different columns of one table both
 * stand; any other value both sides changed is the later change's.
 *
 * So a table comes out the same whichever change is made last: branches that change one thing of a
 * table, or one of which drops it, are never recorded as merged (`refuseUnrecordableMerge`).
 */
export function withChange(onto: unknown, from: unknown, to: unknown): unknown {
  if (isDeepStrictEqual(from, to) || isDeepStrictEqual(onto, to)) return onto;
  if (isDeepStrictEqual(onto, from)) return to;
  if (isPlain(onto) && isPlain(to)) {
    return Object.fromEntries(
      changedEntries(
        new Map(Object.entries(onto)),
        new Map(Object.entries(isPlain(from) ? from : {})),
        new Map(Object.entries(to))
      )
    );
  }
  if (Array.isArray(onto) && Array.isArray(to)) {
    const lists = [onto, Array.isArray(from) ? from : [], to].map(byEntryKey);
    const [a, b, c] = lists;
    if (a !== undefined && b !== undefined && c !== undefined) {
      return [...changedEntries(a, b, c).values()];
    }
  }
  return to;
}

/** The migrations among `names` that no other of them accounts for: the ends they lead to. */
function endsAmong(line: HistoryLine, names: readonly string[]): string[] {
  const parents = new Map(line.placed.map(each => [each.base, each.parent]));
  const ends = names.filter(
    name =>
      // One that records no parent is trusted in its file order, and is no branch's end.
      parents.get(name) !== undefined &&
      !names.some(other => other !== name && line.known(other).has(name))
  );
  return ends.length > 0 ? ends : names.slice(-1);
}

/**
 * The schema migrations make together, by name. `order` is every migration with a snapshot, in
 * the order they run, and `snapshotOf` reads one.
 */
function statesOf(
  line: HistoryLine,
  order: readonly string[],
  snapshotOf: SnapshotOf
): (names: ReadonlySet<string>) => Promise<SnapshotFile | null> {
  const states = new Map<string, Promise<SnapshotFile | null>>();
  const upTo = (name: string) => new Set([...line.known(name), name]);

  const together = async (
    ends: readonly string[]
  ): Promise<SnapshotFile | null> => {
    const [first, ...others] = ends;
    if (first === undefined) return null;
    let state = await snapshotOf(first);
    let covered = upTo(first);
    for (const end of others) {
      const own = upTo(end);
      const shared = await stateOf(
        new Set([...own].filter(name => covered.has(name)))
      );
      const next = await snapshotOf(end);
      covered = new Set([...covered, ...own]);
      if (next === null) continue;
      state = state === null ? next : withBranch(state, shared, next);
    }
    return state;
  };

  const stateOf = (
    names: ReadonlySet<string>
  ): Promise<SnapshotFile | null> => {
    const ends = endsAmong(
      line,
      order.filter(name => names.has(name))
    );
    const key = ends.join("\n");
    let state = states.get(key);
    if (state === undefined) {
      state = together(ends);
      states.set(key, state);
    }
    return state;
  };
  return stateOf;
}

/** `state` with what a branch changed: from `shared`, which both have, to `end`, its snapshot. */
function withBranch(
  state: SnapshotFile,
  shared: SnapshotFile | null,
  end: SnapshotFile
): SnapshotFile {
  // What the later file says of itself is its own; what it records of the schema is both's.
  const merged: Plain = { ...end };
  for (const part of RECORDED_PARTS) {
    const value = withChange(state[part], shared?.[part], end[part]);
    if (value === undefined) delete merged[part];
    else merged[part] = value;
  }
  // Said of every translated table in the snapshot, so only where both sides say it.
  if (state.translatedFieldsRecorded !== true) {
    delete merged.translatedFieldsRecorded;
  }
  // A branch that moved the history to the current field-group names moved it for both.
  if (state.fieldGroupStorage === "current") {
    merged.version = state.version;
    merged.fieldGroupStorage = "current";
  }
  return merged as unknown as SnapshotFile;
}

/** Whether any migration of the line was written without another, recorded as merged or not. */
export function hasBranches(line: HistoryLine): boolean {
  const parents = new Set<string | null>();
  for (const { parent, merges } of line.placed) {
    if (merges.length > 0) return true;
    if (parent === undefined) continue;
    if (parents.has(parent)) return true;
    parents.add(parent);
  }
  return line.heads().length > 1;
}

/**
 * The schema the folder's migrations make, which the next one is written from: the newest
 * snapshot, or, where that knows nothing of another branch's end, the branches together
 * (`merged`). It keeps the newest file's name, the one the next migration names its parent.
 */
export async function loadHistoryEnd(
  metaDir: string,
  templateStart?: TemplateStart
): Promise<LatestSnapshot | null> {
  const newest = await newestSnapshotName(metaDir);
  if (newest === undefined) return null;
  const read = (file: string) =>
    loadRecordedSnapshot(metaDir, file, templateStart);
  const latest = await read(newest);
  const line = await readHistoryLine(dirname(metaDir));
  if (!hasBranches(line)) return latest;
  const order = (await recordedSnapshotNames(metaDir)).map(migrationOf);
  if (endsAmong(line, order).length < 2) return latest;
  const state = await statesOf(
    line,
    order,
    async name => (await read(`${name}${SNAPSHOT_SUFFIX}`)).data
  )(new Set(order));
  return state === null
    ? latest
    : { filename: newest, data: state, merged: true };
}

/** The schema on either side of a migration file: null where no snapshot says. */
export interface FileSides {
  before: SnapshotFile | null;
  /** Null for a file with no snapshot of its own, which runs as it is written. */
  target: SnapshotFile | null;
}

/** The sides of a migration of the run, by its name. */
export type SidesOf = (name: string) => Promise<FileSides>;

/**
 * The schema each of `files` finds and leaves, `files` in the order they run and `applied` those
 * the database already has.
 *
 * On a history with no branches that is the newest snapshot named before the file, and its own.
 * Beside a branch it is what every migration the database has by then makes together, a branch
 * named after the file but applied before it included.
 *
 * A record of a merge that does not say it is one (`RECORDS_MERGE_LINE`) was compared with the
 * newest snapshot alone when an earlier release wrote it, and repeats the other branch's change,
 * so it is judged from that snapshot still.
 */
export async function sidesOfFiles(args: {
  files: readonly { name: string; content: string }[];
  applied: ReadonlySet<string>;
  metaDir: string;
  snapshotOf: SnapshotOf;
}): Promise<SidesOf> {
  const { files, applied } = args;
  const at = new Map(files.map((file, index) => [file.name, index]));
  const snapshotOf = readLately(args.snapshotOf);
  const { newestBefore, asFiled } = filedSides(
    files.map(file => file.name),
    snapshotOf
  );

  const line = await readHistoryLine(dirname(args.metaDir));
  if (!hasBranches(line)) return asFiled;

  const recorded = new Set(
    (await recordedSnapshotNames(args.metaDir)).map(migrationOf)
  );
  const order = files.map(file => file.name).filter(name => recorded.has(name));
  const stateOf = statesOf(line, order, args.snapshotOf);
  return async name => {
    const index = at.get(name) ?? 0;
    const target = await snapshotOf(name);
    // A snapshot whose migration file is not in the folder is part of no line.
    if (target !== null && !recorded.has(name)) return asFiled(name);
    const there = order.filter(
      other =>
        other !== name &&
        ((at.get(other) ?? 0) < index || applied.has(other)) &&
        !line.known(other).has(name)
    );
    const comparedWithNewest =
      target !== null &&
      followsBranches(line, order, name) &&
      !saysItRecordsMerge(files[index].content);
    return {
      before: comparedWithNewest
        ? await newestBefore(name)
        : await stateOf(new Set(there)),
      target:
        target === null
          ? null
          : ofFile(target, await stateOf(new Set([...there, name]))),
    };
  };
}

/** What `nextly migrate:down` goes back to: file by file, and once it is done. */
export interface RollbackSides {
  /** The schema a rolled-back file's DOWN starts from, its `target`, and the one it leaves, its `before`. */
  sidesOf: SidesOf;
  /**
   * What the migrations that stay applied make together, where branches wrote some of them without
   * each other; undefined where the newest one's snapshot says it whole.
   */
  left: () => Promise<SnapshotFile | undefined>;
}

/**
 * The schema each of `rolledBack` goes from and leaves, in the order their DOWNs run, and what is
 * left after the last. `applied` is every migration the database has before the first.
 *
 * On a history with no branches that is each file's own snapshot and the newest one named before
 * it. Beside a branch it is what the migrations still applied by then make together, by the same
 * reading `sidesOfFiles` gives the runner. Entities and permissions are said only where every
 * branch's snapshot says them: an earlier release's records none, which is not to have dropped them.
 *
 * A record of a merge an earlier release wrote repeats the other branches' changes, so its DOWN
 * undoes those with it: once it is rolled back, what it merged beside its parent counts as undone,
 * though the database records those migrations applied.
 *
 * What branches make together is listed in the order the file rolled back had it, so undoing a
 * record that holds nothing leaves each entity as it was.
 */
export async function sidesOfRollback(args: {
  applied: ReadonlySet<string>;
  rolledBack: readonly string[];
  metaDir: string;
  snapshotOf: SnapshotOf;
}): Promise<RollbackSides> {
  const { rolledBack, metaDir } = args;
  const applied = [...args.applied].sort(compareMigrationBaseNames);
  const snapshotOf = readLately(args.snapshotOf);
  const { asFiled } = filedSides(applied, snapshotOf);
  const filed: RollbackSides = {
    sidesOf: asFiled,
    left: () => Promise.resolve(undefined),
  };
  const line = await readHistoryLine(dirname(metaDir));
  if (!hasBranches(line)) return filed;

  const recorded = new Set(
    (await recordedSnapshotNames(metaDir)).map(migrationOf)
  );
  const order = applied.filter(name => recorded.has(name));
  const earlierRecords = await recordsOfEarlierReleases({
    line,
    order,
    metaDir,
    names: rolledBack.filter(name => recorded.has(name)),
  });
  /** The migrations applied once the DOWNs up to `last` have run, whose changes still stand. */
  const standingAfter = (last: number): string[] => {
    const undone = new Set(rolledBack.slice(0, last + 1));
    for (const name of [...undone]) {
      if (!earlierRecords.has(name)) continue;
      const parent = line.placed.find(each => each.base === name)?.parent;
      const kept =
        typeof parent === "string"
          ? new Set([...line.known(parent), parent])
          : new Set<string>();
      for (const other of line.known(name)) {
        if (!kept.has(other)) undone.add(other);
      }
    }
    return order.filter(name => !undone.has(name));
  };

  const stateOf = statesOf(line, order, args.snapshotOf);
  const said = async (names: readonly string[], like: SnapshotFile | null) => {
    const state = await stateOf(new Set(names));
    const ends = await Promise.all(endsAmong(line, names).map(snapshotOf));
    if (state === null || ends.length < 2) return state;
    const joined: Plain = { ...state };
    for (const part of RECORDED_PARTS) {
      // Entities and permissions are said only where every branch says them.
      const unsaid =
        (part === "entities" || part === "permissions") &&
        ends.some(end => end !== null && end[part] === undefined);
      if (unsaid || state[part] === undefined) delete joined[part];
      else joined[part] = inOrderOf(state[part], like?.[part]);
    }
    return joined as unknown as SnapshotFile;
  };
  return {
    sidesOf: async name => {
      const target = await snapshotOf(name);
      // A snapshot whose migration file is not in the folder is part of no line.
      if (target !== null && !recorded.has(name)) return asFiled(name);
      const at = rolledBack.indexOf(name);
      const still = (last: number) =>
        standingAfter(last).filter(other => !line.known(other).has(name));
      return {
        before: await said(still(at), target),
        target:
          target === null
            ? null
            : ofFile(target, await said(still(at - 1), target)),
      };
    },
    left: async () => {
      const names = standingAfter(rolledBack.length - 1);
      const ends = endsAmong(line, names);
      const newest = order.findLast(name => !rolledBack.includes(name));
      if (ends.length < 2 && ends[0] === newest) return undefined;
      let like: SnapshotFile | null = null;
      for (const name of rolledBack) like ??= await snapshotOf(name);
      return (await said(names, like)) ?? undefined;
    },
  };
}

/**
 * Those of `names` that record a merge and do not say so: an earlier release wrote them, and each
 * repeats what the branches beside its parent changed.
 */
async function recordsOfEarlierReleases(args: {
  line: HistoryLine;
  /** Every migration with a snapshot, in the order they run. */
  order: readonly string[];
  metaDir: string;
  names: readonly string[];
}): Promise<Set<string>> {
  const records = new Set(
    args.names.filter(name => followsBranches(args.line, args.order, name))
  );
  const texts = await textsOfMigrations(dirname(args.metaDir), records);
  return new Set(
    [...records].filter(
      name => !(texts.get(name) ?? []).some(saysItRecordsMerge)
    )
  );
}

/** Whether any of `names`, migrations of the folder, is a merge record an earlier release wrote. */
export async function anyRecordOfEarlierRelease(
  metaDir: string,
  names: readonly string[]
): Promise<boolean> {
  const line = await readHistoryLine(dirname(metaDir));
  if (names.length === 0 || !hasBranches(line)) return false;
  const order = (await recordedSnapshotNames(metaDir)).map(migrationOf);
  const records = await recordsOfEarlierReleases({
    line,
    order,
    metaDir,
    names: names.filter(name => order.includes(name)),
  });
  return records.size > 0;
}

/** `value` with the entries of its named lists in the order `like` has them, any others after. */
function inOrderOf(value: unknown, like: unknown): unknown {
  if (isPlain(value) && isPlain(like)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, each]) => [
        key,
        inOrderOf(each, Object.hasOwn(like, key) ? like[key] : undefined),
      ])
    );
  }
  if (!Array.isArray(value) || !Array.isArray(like)) return value;
  const [entries, liked] = [byEntryKey(value), byEntryKey(like)];
  if (entries === undefined || liked === undefined) return value;
  const ordered = [...liked.keys()].filter(key => entries.has(key));
  const others = [...entries.keys()].filter(key => !liked.has(key));
  return [...ordered, ...others].map(key =>
    inOrderOf(entries.get(key), liked.get(key))
  );
}

/** Each file's sides where one follows the other: the newest snapshot of `names` before it, and its own. */
function filedSides(names: readonly string[], snapshotOf: SnapshotOf) {
  const at = new Map(names.map((name, index) => [name, index]));
  const newestBefore = async (name: string): Promise<SnapshotFile | null> => {
    for (let i = (at.get(name) ?? 0) - 1; i >= 0; i -= 1) {
      const snapshot = await snapshotOf(names[i]);
      if (snapshot !== null) return snapshot;
    }
    return null;
  };
  const asFiled: SidesOf = async name => ({
    before: await newestBefore(name),
    target: await snapshotOf(name),
  });
  return { newestBefore, asFiled };
}

/** Whether `name` was written after more than one branch of `order`: where it records their merge. */
function followsBranches(
  line: HistoryLine,
  order: readonly string[],
  name: string
): boolean {
  const known = line.known(name);
  return (
    endsAmong(
      line,
      order.filter(other => known.has(other))
    ).length > 1
  );
}

/** Whether a migration file says it records a merge, as this release writes one. */
function saysItRecordsMerge(content: string): boolean {
  return headerLinesOf(content).includes(RECORDS_MERGE_LINE);
}

/** `target` with the schema `state` records, still saying what it says of its own file. */
function ofFile(
  target: SnapshotFile,
  state: SnapshotFile | null
): SnapshotFile {
  if (state === null || state === target) return target;
  const merged: Plain = { ...target };
  for (const part of RECORDED_PARTS) {
    if (state[part] === undefined) delete merged[part];
    else merged[part] = state[part];
  }
  return merged as unknown as SnapshotFile;
}

/** `snapshotOf`, keeping the last few read: a file's snapshot is the next file's side before. */
function readLately(snapshotOf: SnapshotOf): SnapshotOf {
  const kept = new Map<string, Promise<SnapshotFile | null>>();
  return name => {
    const found = kept.get(name) ?? snapshotOf(name);
    kept.delete(name);
    kept.set(name, found);
    const [oldest] = kept.keys();
    if (kept.size > 4 && oldest !== undefined) kept.delete(oldest);
    return found;
  };
}

/**
 * Whether `migration`'s snapshot, which does not hold `table`, says that it was dropped. A branch
 * beside the one that made the table does not hold it either, and never knew it: there the table
 * is dropped only where the snapshot the migration was written from held it.
 */
export function dropsTable(args: {
  line: HistoryLine;
  migration: string;
  /** Every migration whose snapshot holds the table. */
  holders: ReadonlySet<string>;
  /** Every migration with a snapshot, in the order they run. */
  order: readonly string[];
}): boolean {
  const { line, migration, holders } = args;
  const known = line.known(migration);
  const beside = [...holders].some(
    holder => !known.has(holder) && !line.known(holder).has(migration)
  );
  if (!beside) return true;
  const from = endsAmong(
    line,
    args.order.filter(name => known.has(name))
  );
  return from.some(name => holders.has(name));
}
