/**
 * Field-level write access: which fields of a write the caller may set,
 * each rule reading the entry as the write leaves it.
 *
 * Part of {@link module:shared/lib/field-level-registry}, which re-exports it.
 *
 * @module shared/lib/field-level-registry/write-access
 */

import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import { immutableSystemColumnNames } from "../../../lib/system-columns";
import { detachData } from "../detach";
import { pairRowsById, storedIndexOf } from "../row-pairing";
import { ruleEntryAfterWrite } from "../rule-documents";
import { sameStoredValue } from "../same-stored-value";

import {
  type CallerGrants,
  type VisitorGrantsLoader,
  grantsResolver,
} from "./caller-grants";
import {
  type FieldRuleCaller,
  fieldRuleAllows,
  fieldRuleTarget,
} from "./field-rules";
import {
  type EntityKind,
  type FieldFunctions,
  getFieldFunctions,
  isNestedRow,
  levelHasAccessCallback,
  nestedRows,
  openNestedContainer,
} from "./registry";

/**
 * Recursive worker for write access. Every rule at one level is evaluated
 * against the SAME immutable snapshot of that level's data, so a rule that
 * reads a sibling field's value can't flip from deny to allow purely
 * because an earlier-registered field was already deleted (registration
 * order must not change the outcome). Denied fields are removed only after
 * all rules at the level have run.
 *
 * Each rule reads the level as the write leaves it (`levelAsWritten`). At the
 * top level, written field by field over the stored entry where the caller
 * gives it (`ruleEntryAfterWrite`). A nested row is written whole, so it is
 * read as sent, a refused child at the value the stored row holds (the row the
 * container holds at its place) or absent where none is held.
 *
 * Nested rows are judged first, each on its own row, and the level's rules read
 * each row as it leaves them (`applyNestedWriteAccess`): a child refused there
 * is at the value its stored row holds, so no field here is allowed by a value
 * the write does not keep. A nested rule reads only its row, so nothing refused
 * here changes what a row's rules decided.
 *
 * A refused field is not written, so the rules are asked again with every
 * refused field as the write leaves it, and each further field they refuse is
 * refused too, until a pass refuses nothing more (`refusedUntilSettled`).
 * Refusals only grow, so it ends, and every field the write keeps is allowed
 * on the document as written; where rules turn on each other's verdicts, the
 * answer errs on refusing.
 *
 * Answers the level as the write leaves it, for the level holding it, or
 * undefined where the write leaves it as sent.
 */
async function applyWriteAccessRec(
  data: Record<string, unknown>,
  fns: Record<string, FieldFunctions>,
  level: WriteLevel
): Promise<Record<string, unknown> | undefined> {
  const rows: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(fns)) {
    if (!entry.fields || !(name in data)) continue;
    const left = await applyNestedWriteAccess(
      data[name],
      entry.fields,
      level,
      name
    );
    if (left !== undefined) rows[name] = left;
  }
  const rowsChanged = Object.keys(rows).length > 0;
  if (!levelHasAccessCallback(fns, level.operation)) {
    return rowsChanged ? { ...data, ...rows } : undefined;
  }
  // Taken AFTER the rows are judged, with each as the write leaves it in place of the row the
  // recursion redacted in place, and detached, so nothing a rule does reaches the write.
  const sent = detachData({ ...data, ...rows });
  const judged = (name: string) => name in data || removesStored(level, name);
  const denied = await refusedUntilSettled(fns, level, { sent, judged });
  for (const name of denied) {
    await tellRefused(level, name);
    delete data[name];
  }
  return denied.size > 0 || rowsChanged
    ? levelAsWritten({ ...level, asStored: undefined }, sent, denied)
    : undefined;
}

/** How one level of a write is written, which its rules read it as. */
interface WriteLevel {
  operation: "create" | "update";
  ctx: FieldRuleCaller;
  asStored?: (snapshot: Record<string, unknown>) => Record<string, unknown>;
  /** What the stored entry, or the stored row, holds at this level. */
  stored?: Record<string, unknown>;
  /** Whether the level is written field by field over `stored`, as an entry is; a nested row is written whole. */
  fieldByField: boolean;
  /** Who is told what the rules refuse of it; nobody where only the refusing matters. */
  told?: RefusedWrites;
}

/** Where a field stands in a write: the names that lead to it, and the place of a row in its list. */
export type FieldPlace = readonly (string | number)[];

/** What a caller that asks which fields are refused is told, level by level. */
interface RefusedWrites {
  /** Whether sending a field at this level names it to be written, whatever its value. */
  byName: boolean;
  /** The level as sent, which the pass takes nothing out of. */
  sent: Readonly<Record<string, unknown>>;
  /** A field refused, by its place from this level. */
  refused: (place: FieldPlace) => void;
  /** What the writer is shown at this level. */
  shown: () => Promise<ShownLevel>;
}

/**
 * One level as its writer is shown it: its fields, `"none"` where what they are shown holds no such
 * level (a row the write adds, a group nothing is in), and undefined where they aren't shown it.
 */
type ShownLevel = Readonly<Record<string, unknown>> | "none" | undefined;

/**
 * Tells of a refused field the write sends. An entry's own field is named to be written. A row, or
 * an instance of a field group, is sent whole, so it names each field in it: one sent as its writer
 * is shown it changes nothing, nor does an empty one in a row or an instance the write adds.
 */
async function tellRefused(level: WriteLevel, name: string): Promise<void> {
  const { told } = level;
  if (!told || !(name in told.sent)) return;
  if (!told.byName) {
    const value = told.sent[name];
    const shown = await told.shown();
    const changesNothing =
      shown === "none"
        ? value === null || value === undefined
        : shown !== undefined &&
          Object.hasOwn(shown, name) &&
          sentAsShown(value, shown[name]);
    if (changesNothing) return;
  }
  told.refused([name]);
}

/** Whether a value sent holds nothing but what is shown at its place, at every depth. */
function sentAsShown(sent: unknown, shown: unknown): boolean {
  if (Array.isArray(sent) && Array.isArray(shown)) {
    return (
      sent.length === shown.length &&
      sent.every((row, at) => sentAsShown(row, shown[at]))
    );
  }
  if (isNestedRow(sent) && isNestedRow(shown)) {
    return Object.entries(sent).every(
      ([name, value]) =>
        Object.hasOwn(shown, name) && sentAsShown(value, shown[name])
    );
  }
  return sameStoredValue(shown, sent, "json");
}

/**
 * What is told of each row of the container `name` (`nestedRows`), by places from the container's
 * level: a list's row by where it stands in the list, a group's one row by the group's name. The
 * rows are paired with those shown once for them all, where the first is asked for, and as they
 * were sent: the rows being judged lose what is refused, an id among it.
 */
function toldOfRows(told: RefusedWrites, name: string): RefusedWrites[] {
  const value = told.sent[name];
  const pair = async (): Promise<(at: number) => ShownLevel> => {
    const shown = await told.shown();
    if (shown === undefined || shown === "none") return () => shown;
    if (!Object.hasOwn(shown, name)) return () => undefined;
    const rows = storedRowsFor(value, shown[name]);
    return at => rows[at] ?? "none";
  };
  let paired: ReturnType<typeof pair> | undefined;
  // An entry of a list that is no row is judged by no rule, and keeps its place.
  const places: FieldPlace[] = Array.isArray(value)
    ? value.flatMap((row, at) => (isNestedRow(row) ? [[name, at]] : []))
    : [[name]];
  return nestedRows(value).map((sent, at) => ({
    byName: false,
    sent,
    refused: place => told.refused([...(places[at] ?? [name]), ...place]),
    shown: async () => (await (paired ??= pair()))(at),
  }));
}

/**
 * Whether a level written whole removes the stored value of `name` by leaving
 * it out: its rule is asked of that too, and a value it may not remove stays
 * as the row holds it.
 */
function removesStored(level: WriteLevel, name: string): boolean {
  return (
    !level.fieldByField &&
    level.stored !== undefined &&
    Object.hasOwn(level.stored, name)
  );
}

/** The level as the write leaves it, with each refused field as it stays. */
function levelAsWritten(
  level: WriteLevel,
  from: Record<string, unknown>,
  refused: ReadonlySet<string>
): Record<string, unknown> {
  const { stored } = level;
  const change = Object.fromEntries(
    Object.entries(from).filter(([name]) => !refused.has(name))
  );
  const after =
    stored === undefined || level.fieldByField
      ? ruleEntryAfterWrite({ stored, change })
      : detachData({
          ...change,
          ...Object.fromEntries(
            [...refused]
              .filter(name => Object.hasOwn(stored, name))
              .map(name => [name, stored[name]])
          ),
        });
  return level.asStored ? level.asStored(after) : after;
}

/**
 * Each row of a nested container judged as written whole, over the row the
 * stored container holds at its place (`storedRowsFor`). Answers the container
 * as the write leaves it, each row as its rules leave it, or undefined where
 * every row is left as sent.
 */
async function applyNestedWriteAccess(
  value: unknown,
  fields: Record<string, FieldFunctions>,
  level: WriteLevel,
  name: string
): Promise<unknown> {
  const rows = nestedRows(value);
  const storedRows = storedRowsFor(value, level.stored?.[name]);
  const told = level.told && toldOfRows(level.told, name);
  const left: (Record<string, unknown> | undefined)[] = [];
  for (const [at, row] of rows.entries()) {
    left.push(
      await applyWriteAccessRec(row, fields, {
        operation: level.operation,
        ctx: level.ctx,
        stored: storedRows[at],
        fieldByField: false,
        told: told?.[at],
      })
    );
  }
  if (left.every(row => row === undefined)) return undefined;
  if (!Array.isArray(value)) return left[0];
  let at = 0;
  return value.map(row => (isNestedRow(row) ? (left[at++] ?? row) : row));
}

/**
 * The fields the level's rules refuse: asked on the level as the write leaves
 * it, then again with every refused field as the write leaves it, while a pass
 * refuses a further field. Refusals only grow, so it ends.
 */
async function refusedUntilSettled(
  fns: Record<string, FieldFunctions>,
  level: WriteLevel,
  pass: {
    sent: Record<string, unknown>;
    judged: (name: string) => boolean;
  }
): Promise<Set<string>> {
  const { operation, ctx } = level;
  const denied = new Set<string>();
  for (let refusedLastPass = -1; refusedLastPass !== 0; ) {
    const asWritten = levelAsWritten(level, pass.sent, denied);
    refusedLastPass = 0;
    for (const [name, entry] of Object.entries(fns)) {
      const fn = entry.access?.[operation];
      if (!fn || !pass.judged(name) || denied.has(name)) continue;
      if (!(await fieldRuleAllows(fn, operation, ctx, asWritten, name))) {
        denied.add(name);
        refusedLastPass += 1;
      }
    }
  }
  return denied;
}

/**
 * The row a stored container holds for each row of `value` (`nestedRows`), as
 * the write pairs them: over both lists as they are, every entry counted
 * (`pairRowsById`), as the save restores refused values by; a group's one row
 * is its stored value. Undefined where it holds none.
 */
function storedRowsFor(
  value: unknown,
  storedValue: unknown
): (Record<string, unknown> | undefined)[] {
  const rows = nestedRows(value);
  const stored = parsedContainer(storedValue);
  if (!Array.isArray(value) || !Array.isArray(stored)) {
    const first = openNestedContainer(storedValue)?.rows[0];
    return rows.map((_, at) => (at === 0 ? first : undefined));
  }
  const storedAt = storedIndexOf(pairRowsById(stored, value));
  return value.flatMap((entry, at) => {
    if (!isNestedRow(entry)) return [];
    const index = storedAt(at);
    const row: unknown = index === undefined ? undefined : stored[index];
    return [isNestedRow(row) ? row : undefined];
  });
}

/** A container's value, a JSON string opened. */
function parsedContainer(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** What a write is judged by its field rules with. */
interface FieldWriteAccessInput {
  kind: EntityKind;
  slug: string;
  data: Record<string, unknown>;
  operation: "create" | "update";
  user?: Record<string, unknown>;
  /** The caller's own grants when they arrived on an API key; see {@link grantsResolver}. */
  authenticatedScope?: AuthenticatedScope;
  overrideAccess?: boolean;
  /**
   * The id the entry is stored under, which a rule is told as `id` and finds
   * as `data.id`: the stored row's on an update, never the one the request
   * named, which a database matching ids loosely may have found it by.
   */
  id?: string;
  /**
   * A resolver shared with another pass over the same write, so the caller's
   * roles and permissions are read once and both passes judge with one
   * authority. Build it with {@link callerAccessGrants}. Omitted, this pass
   * builds its own, which is right for a write judged only once.
   */
  grants?: () => Promise<CallerGrants>;
  /**
   * Where a visitor's Public grants are read when this pass builds its own
   * resolver; see {@link VisitorGrantsLoader}.
   */
  visitor?: VisitorGrantsLoader;
  /**
   * The entry as it is stored, in the language the write writes and in the
   * representation `data` is in. A rule reads `data` as this entry with
   * `data` laid over it (`ruleEntryAfterWrite`): the entry as the write
   * leaves it, so a rule reading a field the write does not send reads that
   * field's stored value. Absent for a create, which has no stored entry, and
   * where `data` is already the whole entry.
   */
  entry?: Record<string, unknown>;
  /**
   * Whether `data` is written whole in place of `entry`, as an instance held
   * inline in a container is: a field it leaves out is not read from `entry`,
   * and only a refused field keeps `entry`'s value. Otherwise it is written
   * field by field over `entry`, as an entry is.
   */
  entryWrittenWhole?: boolean;
}

/**
 * Enforce field-level write access: fields the caller may not create or
 * update are stripped from the payload (silent, Payload-parity), never an
 * error. Applies at every depth (group/repeater nesting). `overrideAccess`
 * (trusted server context) bypasses entirely.
 */
export async function applyFieldWriteAccess(
  opts: FieldWriteAccessInput
): Promise<void> {
  await judgeFieldWrites(opts);
}

/**
 * {@link applyFieldWriteAccess}, answering what it refused: each field the
 * write sends that it may not set, at any depth, by its place (`["items", 2,
 * "price"]` for one in a list's third row). A field inside a group or a list,
 * or of a field group's instance where `kind` names one, is none where it is
 * sent as the writer is shown it, or left out. `shown` is what is written as
 * the writer reads it, null where they may not and `"none"` where the write
 * makes it; asked at most once, and only where such a field is sent.
 */
export async function fieldWritesRefused(
  opts: FieldWriteAccessInput,
  shown: () => Promise<Record<string, unknown> | "none" | null>
): Promise<readonly FieldPlace[]> {
  const refused: FieldPlace[] = [];
  let read: Promise<ShownLevel> | undefined;
  await judgeFieldWrites(opts, {
    byName: opts.kind !== "fieldGroup",
    sent: detachData(opts.data),
    refused: place => refused.push(place),
    shown: () => (read ??= shown().then(document => document ?? undefined)),
  });
  return refused;
}

/** The pass both make, telling `told` what it refuses. */
async function judgeFieldWrites(
  opts: FieldWriteAccessInput,
  told?: RefusedWrites
): Promise<void> {
  // Bypass for a caller that has SAID it is trusted, and only that. The read
  // side gates on the same single condition, and the two must agree: a rule
  // that strips a field from an authenticated writer but not from an
  // unauthenticated one would make less authentication buy more authority.
  //
  // Absence of a user is not trust. `collection-access-service` does read
  // `overrideAccess || !user`, but only where it resolves a stored OWNER
  // predicate — with nobody to compare against, that predicate is unanswerable
  // rather than failing. A field rule is a different question: it asks whether
  // THIS writer may set this field, and "nobody" is a perfectly good answer.
  // Its main gate uses `overrideAccess` alone, which is the one this matches.
  //
  // An internal writer that needs to set a protected field says so with
  // `overrideAccess: true`; that is a deliberate line in the caller rather
  // than a property of having no session.
  if (opts.overrideAccess) return;
  const fns = getFieldFunctions(opts.kind, opts.slug);
  if (!fns) return;
  await applyWriteAccessRec(opts.data, fns, {
    operation: opts.operation,
    ctx: {
      user: opts.user,
      id: opts.id,
      target: fieldRuleTarget(opts.kind, opts.slug),
      // An anonymous writer holds what the Public role grants, and no role
      // (see `grantsResolver`), so a rule written as
      // `({ permissions }) => permissions.includes(...)` answers it as the
      // collection rule does, and refuses it what Public does not grant.
      grants:
        opts.grants ??
        grantsResolver(
          typeof opts.user?.id === "string" ? opts.user.id : undefined,
          opts.authenticatedScope,
          undefined,
          opts.visitor
        ),
    },
    asStored: asStoredFor(opts.kind, opts.id),
    stored: opts.entry,
    fieldByField: opts.entryWrittenWhole !== true,
    told,
  });
}

/**
 * The entry a write rule reads as `data`, made the stored one's where the
 * caller could make it differ: the system columns only the service decides
 * are not there, and `id` is the id the entry is stored under. A body may
 * carry any of them, and none of them is what is stored. A field group's
 * instances are told their own stored id by the write that saves them.
 */
function asStoredFor(
  kind: EntityKind,
  id: string | undefined
):
  | ((snapshot: Record<string, unknown>) => Record<string, unknown>)
  | undefined {
  if (kind === "fieldGroup") return undefined;
  const closed = immutableSystemColumnNames(kind);
  return snapshot => {
    for (const name of closed) delete snapshot[name];
    if (id !== undefined) snapshot.id = id;
    return snapshot;
  };
}
