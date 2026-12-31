/**
 * The held text of a waiting change: one language's texts, kept apart from the shared part they
 * are laid on, keyed by the row or instance each was written for.
 *
 * @module domains/i18n/held-text
 */

import { isDeepStrictEqual } from "node:util";

import { blocksEngine } from "../../shared/lib/blocks-engine-on-demand";
import { namesGuardedInOtherFieldGroups } from "../../shared/lib/field-level-registry/registry";
import { idForKind } from "../../shared/lib/id-for-kind";
import { isPlainObject as isPlainRecord } from "../../shared/lib/plain-copy";
import { isUuid } from "../collections/services/collection-id";
import { instanceHeld } from "../field-groups/one-instance";
import {
  clearFieldGroupType,
  readFieldGroupType,
  writeFieldGroupType,
} from "../field-groups/storage/field-group-type-key";

import { isBlank } from "./blank-value";
import {
  asLevel,
  holdsInstances,
  keyedRowsOf,
  type OverlayLevel,
  rowKeyOf,
  shapeOfRow,
  type SharedStructureShape,
  splitSharedStructure,
  UNPLACED,
  valueOf,
  withoutBlanks,
} from "./shared-structure";

/**
 * Held drafts only. A language's held text for a container, with each one-instance group's text
 * keyed by the id of the instance it was written for, as a list's rows already are: `{ [id]: { …texts } }`.
 *
 * Kept by part, a held change's structure is the shared part's and a language's text its own. A list
 * row's text is keyed by the row's id, so it can only ever be laid on that row; a group's was kept
 * by field name alone, so a publish laid it on whatever instance the shared part held, the one a
 * language never wrote for included (an instance put in place of the stored one). Keyed by its
 * instance here, it is laid only on that instance (`heldOverlayOn`).
 *
 * Live storage keeps a group's text by field name ({@link splitSharedStructure}): only the held
 * drafts take this form. A held text written before it (by field name: every key a field's name,
 * which a key here never is) is read as it was, laid on the instance the structure holds.
 *
 * Each row's text names the field group the row is of, as the structure it is split off holds it:
 * a row of another field group under the same id takes none of it. One instance of a field offering
 * several, held with no id of its own, keeps its text under a key made of its field group.
 *
 * @param overlay The container's text as {@link splitSharedStructure} splits it off `structure`.
 */
export function heldOverlayOf(
  overlay: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  if (!isPlainRecord(overlay)) return overlay;
  const parsed = valueOf(structure);
  if (shape.kind === "group") {
    const instance = instanceHeld(parsed);
    if (!isPlainRecord(instance)) return overlay;
    const level = innerByStep(
      overlay,
      instance,
      shapeOfRow(instance, shape),
      heldOverlayOf
    );
    const key = heldKeyOf(instance, shape);
    return key === undefined
      ? level
      : { [key]: ofKind(level, kindOf(instance, shape)) };
  }
  return rowsByStep(overlay, parsed, (entry, row) => {
    const level = innerByStep(
      entry,
      row,
      shapeOfRow(row, shape),
      heldOverlayOf
    );
    return shape.fieldGroup === true
      ? ofKind(level, kindOf(row, shape))
      : level;
  });
}

/**
 * The field group a row (or an instance) is of: the one its field offers, whatever the row says, or
 * the one it names where its field offers several.
 */
function kindOf(
  row: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  return shape.offers?.length === 1
    ? shape.offers[0]
    : readFieldGroupType(row) || undefined;
}

/** A row's held text, naming the field group `kind` it is of. */
function ofKind(level: OverlayLevel, kind: string | undefined): OverlayLevel {
  if (kind === undefined) return level;
  const out = { ...level };
  writeFieldGroupType(out, kind);
  return out;
}

/** A row's held text alone: without the field group it names, or what is laid on nothing. */
function textAlone(entry: OverlayLevel): OverlayLevel {
  const out = { ...entry };
  clearFieldGroupType(out);
  delete out[UNPLACED];
  return out;
}

/** The key the text of an instance of `kind` with no id of its own is held under: never a field's name. */
const keyOfKind = (kind: string) => idForKind("", kind);

/** The key a language's held text of `instance` is kept under; none where it is kept by field name. */
function heldKeyOf(
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  const id = instanceKeyOf(instance, shape);
  if (id !== undefined || shape.fieldGroup !== true) return id;
  const kind = shape.offers?.length === 1 ? undefined : kindOf(instance, shape);
  return kind === undefined ? undefined : keyOfKind(kind);
}

/** `level`'s entry for `instance`: under its id, else the one held for its kind while it had none. */
function entryOf(
  level: OverlayLevel,
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): unknown {
  const key = heldKeyOf(instance, shape);
  const kind = kindOf(instance, shape);
  return (
    (key === undefined ? undefined : level[key]) ??
    (kind === undefined ? undefined : level[keyOfKind(kind)])
  );
}

/**
 * A held text as its level: JSON text read, and a list's rows held whole as the text split off
 * them, each row's of the field group it names itself.
 */
function heldLevelOf(held: unknown, shape: SharedStructureShape): unknown {
  const parsed = valueOf(held);
  if (shape.kind !== "repeater" || !Array.isArray(parsed)) return parsed;
  const { structure, overlay } = splitSharedStructure(parsed, shape);
  return heldOverlayOf(overlay, structure, { ...shape, offers: undefined });
}

/**
 * The names of `entry`, a row's held text naming no field group, whose text may be another field
 * group's than `kind`, the row's, and kept back there by a read rule: each name such a rule guards
 * in any other registered one, and each whose value holds one at any depth, a rich text document
 * being one value. A field inside holding instances is judged by them in turn. None for one instance
 * kept by field name in a field offering one field group, whose text was only ever that one's, nor
 * for a cleared text (`holdsNothing`) kept under an instance's own key: it keeps nothing back, and
 * left out, the text it cleared would be read in its place.
 */
function doubtedIn(
  entry: OverlayLevel,
  kind: string | undefined,
  { shape, levelShape, byKey, ofInstance = byKey }: RowRead
): OverlayLevel {
  if (!holdsInstances(shape) || readFieldGroupType(entry) !== undefined) {
    return {};
  }
  if (!byKey && shape.offers?.length === 1) return {};
  const guarded = namesGuardedInOtherFieldGroups(kind);
  if (guarded.size === 0) return {};
  const holdsGuarded = (stored: unknown): boolean => {
    const value = valueOf(stored);
    if (Array.isArray(value)) return value.some(holdsGuarded);
    return (
      isPlainRecord(value) &&
      !isRichTextAlone(value) &&
      Object.entries(value).some(
        ([key, inner]) => guarded.has(key) || holdsGuarded(inner)
      )
    );
  };
  const judgedInTurn = (name: string, value: unknown) => {
    const inner = Object.hasOwn(levelShape.inner, name)
      ? levelShape.inner[name]
      : undefined;
    if (inner === undefined || !holdsInstances(inner)) return false;
    return (
      inner.kind === "repeater" ||
      inner.offers?.length !== 1 ||
      (isPlainRecord(value) && isTextByInstance(value))
    );
  };
  return Object.fromEntries(
    Object.entries(textAlone(entry)).filter(
      ([name, value]) =>
        (guarded.has(name) ||
          (!judgedInTurn(name, value) && holdsGuarded(value))) &&
        !(ofInstance && holdsNothing(value))
    )
  );
}

/**
 * Whether `value` is a rich text document and nothing beside it, so one text value: a container's
 * text is under its fields' names or its rows' ids, and a list of nodes is under neither. The
 * engine is reached through `blocksEngine()`, not imported at the top, so that importing `nextly`
 * does not load the engine's root entry before any text is held.
 */
const isRichTextAlone = (value: Record<string, unknown>): boolean =>
  blocksEngine().isRichTextValue(value) && Object.keys(value).length === 1;

/**
 * `value`, where it is a record, and every record it holds, at any depth; a rich text document is
 * one text value, and its nodes are none of them.
 */
export function recordsIn(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.flatMap(recordsIn);
  if (!isPlainRecord(value) || isRichTextAlone(value)) return [];
  return [value, ...Object.values(value).flatMap(recordsIn)];
}

/** A container held as JSON text, read; any other value, a text that is none included, as it is. */
const containerOf = (value: unknown): unknown =>
  typeof value === "string" && /^\s*[[{]/.test(value)
    ? (valueOf(value) ?? value)
    : value;

/**
 * Whether some record `value` holds meets `test`, at any depth and in JSON text, a rich text
 * document being one text value (`recordsIn`). It copies nothing, for a question asked of every
 * version read.
 */
export function someRecordIn(
  value: unknown,
  test: (record: Record<string, unknown>) => boolean
): boolean {
  const read = containerOf(value);
  if (Array.isArray(read)) return read.some(each => someRecordIn(each, test));
  if (!isPlainRecord(read) || isRichTextAlone(read)) return false;
  return (
    test(read) || Object.values(read).some(each => someRecordIn(each, test))
  );
}

/** A copy of `value` with every container it holds as JSON text read, at any depth. */
export function withTextsRead(value: unknown): unknown {
  const read = containerOf(value);
  if (Array.isArray(read)) return read.map(withTextsRead);
  if (!isPlainRecord(read)) return value;
  return Object.fromEntries(
    Object.entries(read).map(([key, inner]) => [key, withTextsRead(inner)])
  );
}

/**
 * Whether `snapshot` holds text a waiting change keeps apart from its rows: by instance id
 * (`isTextByInstance`), or laid on nothing (`UNPLACED`).
 */
export function holdsTextApart(snapshot: unknown): boolean {
  return someRecordIn(
    snapshot,
    level => Object.hasOwn(level, UNPLACED) || isTextByInstance(level)
  );
}

/** The nodes of a rich text that only lay out the text inside them. */
const TEXT_LAYOUT = new Set<unknown>([
  ...["root", "paragraph", "heading", "quote", "code"],
  ...["list", "listitem", "link", "autolink"],
]);

/**
 * Whether a rich text's node holds nothing: only text that is blank and line breaks. Emptied, an
 * editor can leave the block the text was in, a heading or a list's item, so those are as empty as
 * a paragraph here. A node of any other kind, a picture say, is something, whatever it holds.
 */
const nodeHoldsNothing = (node: unknown): boolean => {
  if (!isPlainRecord(node)) return false;
  if (node.type === "text") return isBlank(node.text);
  if (!TEXT_LAYOUT.has(node.type)) return node.type === "linebreak";
  return Array.isArray(node.children) && node.children.every(nodeHoldsNothing);
};

/**
 * Whether a held text is cleared: blank (`isBlank`), or a container, held as JSON text too, or a
 * rich text document that holds nothing else.
 */
const holdsNothing = (held: unknown): boolean => {
  const value = containerOf(held);
  if (Array.isArray(value)) return value.every(holdsNothing);
  if (!isPlainRecord(value)) return isBlank(value);
  return isRichTextAlone(value)
    ? nodeHoldsNothing(value.root)
    : Object.values(value).every(holdsNothing);
};

/**
 * How a row's held text is read: its field's shape, its own, whether it is kept under a key, and
 * whether that key is an instance's own, so a cleared text in it is that instance's.
 */
interface RowRead {
  shape: SharedStructureShape;
  levelShape: SharedStructureShape;
  byKey: boolean;
  ofInstance?: boolean;
}

/** `entry` without the names of `left`. */
const without = (entry: OverlayLevel, left: OverlayLevel): OverlayLevel =>
  Object.fromEntries(
    Object.entries(entry).filter(([name]) => !Object.hasOwn(left, name))
  );

/** Whether a row's held text names another field group than the row's. */
function ofAnotherKind(
  entry: OverlayLevel,
  row: Record<string, unknown>,
  shape: SharedStructureShape
): boolean {
  const named = holdsInstances(shape) ? readFieldGroupType(entry) : undefined;
  return named !== undefined && named !== kindOf(row, shape);
}

/** A row's held text as what of it is laid on the row (`heldOverlayOn`). */
function laidOn(
  entry: OverlayLevel,
  row: Record<string, unknown>,
  shape: SharedStructureShape,
  byKey: boolean
): OverlayLevel {
  if (ofAnotherKind(entry, row, shape)) return {};
  const levelShape = shapeOfRow(row, shape);
  const own = holdsInstances(shape) ? textAlone(entry) : entry;
  const doubted = doubtedIn(entry, kindOf(row, shape), {
    shape,
    levelShape,
    byKey,
  });
  return innerByStep(without(own, doubted), row, levelShape, heldOverlayOn);
}

/** One step of a walk of a held text: one container's text, read against its structure. */
type HeldStep = (
  value: unknown,
  structure: unknown,
  shape: SharedStructureShape
) => unknown;

/** `entry`, one row's (or one instance's) text, with each container inside it read by `step`. */
function innerByStep(
  entry: OverlayLevel,
  structure: Record<string, unknown>,
  shape: SharedStructureShape,
  step: HeldStep
): OverlayLevel {
  const out: OverlayLevel = { ...entry };
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (Object.hasOwn(out, name)) {
      out[name] = step(out[name], structure[name], nested);
    }
  }
  return out;
}

/** A list's text, keyed by row id, each row's as `read` gives it against that row. */
function rowsByStep(
  overlay: OverlayLevel,
  parsed: unknown,
  read: (entry: OverlayLevel, row: Record<string, unknown>) => OverlayLevel
): OverlayLevel {
  const rows = keyedRowsOf(parsed);
  const out: OverlayLevel = {};
  for (const [key, entry] of Object.entries(overlay)) {
    const row = rows.get(key);
    out[key] = row && isPlainRecord(entry) ? read(entry, row) : entry;
  }
  return out;
}

/**
 * A language's held text ({@link heldOverlayOf}) as the text that belongs on `structure`, keyed as
 * {@link splitSharedStructure} keys one (a group's by field name), for every reader of a held
 * draft. A group's text keyed by another instance's id is none of this instance's: left out. One
 * held before the text was keyed (by field name) is this instance's, as it was read before. A row's
 * text of another field group than the row's is none of its either, and neither is one naming no
 * field group under a name another one guards (`doubtedIn`).
 */
export function heldOverlayOn(
  held: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  const level = heldLevelOf(held, shape);
  if (!isPlainRecord(level)) return held;
  const parsed = valueOf(structure);
  if (shape.kind === "group") {
    const instance = instanceHeld(parsed);
    const keyed = keyedByInstance(level, shape);
    // No instance to lay it on: text kept for an instance is none of the field's.
    if (!isPlainRecord(instance)) return keyed ? {} : level;
    const entry = keyed ? entryOf(level, instance, shape) : level;
    return isPlainRecord(entry) ? laidOn(entry, instance, shape, keyed) : {};
  }
  return rowsByStep(level, parsed, (entry, row) =>
    laidOn(entry, row, shape, true)
  );
}

/**
 * A language's held text ({@link heldOverlayOf}) whole, keyed as {@link splitSharedStructure} keys
 * one, for a copy that keeps all a waiting change held: the text laid on each row, naming no field
 * group, and the row's text that is laid on nothing under `UNPLACED`, that of another field group
 * included, so a reader can tell which is which. One instance's text is the one held for the
 * instance `structure` holds, or for one that had no id. Kept under no id there, nothing says later
 * whose it was, so each name any field group guards is told apart in it, its own one's too.
 */
export function heldOverlayWhole(
  held: unknown,
  structure: unknown,
  shape: SharedStructureShape
): unknown {
  const level = heldLevelOf(held, shape);
  if (!isPlainRecord(level)) return held;
  const parsed = valueOf(structure);
  const alone = shape.kind === "group";
  const whole = (entry: OverlayLevel, row: Record<string, unknown>) => {
    const levelShape = shapeOfRow(row, shape);
    const own = textAlone(entry);
    const left = ofAnotherKind(entry, row, shape)
      ? own
      : doubtedIn(alone ? own : entry, alone ? undefined : kindOf(row, shape), {
          shape,
          levelShape,
          byKey: true,
          ofInstance: !alone,
        });
    const unplaced = { ...left, ...asLevel(entry[UNPLACED]) };
    return {
      ...innerByStep(without(own, left), row, levelShape, heldOverlayWhole),
      ...(Object.keys(unplaced).length > 0 ? { [UNPLACED]: unplaced } : {}),
    };
  };
  if (shape.kind === "group") {
    const instance = asLevel(instanceHeld(parsed));
    if (!keyedByInstance(level, shape)) return whole(level, instance);
    const entry =
      entryOf(level, instance, shape) ??
      Object.entries(level).find(
        ([key, each]) => key === keyOfKind(readFieldGroupType(each) ?? "")
      )?.[1];
    return isPlainRecord(entry) ? whole(entry, instance) : {};
  }
  const rows = keyedRowsOf(parsed);
  return Object.fromEntries(
    Object.entries(level).map(([key, entry]) => [
      key,
      isPlainRecord(entry) ? whole(entry, rows.get(key) ?? {}) : entry,
    ])
  );
}

/**
 * The key a language's held text of a one-instance group is kept under (`heldOverlayOf`): the id
 * of a field-group instance, where it is a UUID, as every id the system gives one is. None for an
 * ordinary group, whose `id`, where it declares one, is a field like any other, nor for an
 * instance a client named otherwise: their text stays kept by field name, as every group's was.
 */
function instanceKeyOf(
  instance: Record<string, unknown>,
  shape: SharedStructureShape
): string | undefined {
  if (shape.fieldGroup !== true) return undefined;
  const key = rowKeyOf(instance);
  return isUuid(key) ? key : undefined;
}

/**
 * Whether a level of held text is a one-instance group's kept by instance ({@link heldOverlayOf}):
 * it holds a key, each key an instance's UUID (which no field's name ever is) and each entry that
 * instance's text. The one test every reader of a held draft applies, the walk read rules make
 * over a document's field groups included, so each reads the text as its writer kept it.
 */
export function isTextByInstance(level: Record<string, unknown>): boolean {
  const keys = Object.keys(level);
  return (
    keys.length > 0 &&
    keys.every(key => isUuid(key) && isPlainRecord(level[key]))
  );
}

/** {@link isTextByInstance}, for a field holding field-group instances. */
function keyedByInstance(
  level: OverlayLevel,
  shape: SharedStructureShape
): boolean {
  return shape.fieldGroup === true && isTextByInstance(level);
}

/**
 * `next`, a language's held text after a save, with each group's text `before` held for another
 * instance kept beside it: text written for an instance the shared part has since put another in
 * place of stays the language's until it publishes or discards, laid on nothing meanwhile, and on
 * that instance again should it come back under its id. Lists keep theirs by row as before. What a
 * row's text holds that is laid on nothing (`UNPLACED`) stays with it too, name by name, until a
 * save changes the row's text under that name: from `replaced`, the text of the document the save
 * replaced, kept as `next` is.
 */
export function withHeldElsewhere(
  next: unknown,
  before: unknown,
  structure: unknown,
  shape: SharedStructureShape,
  replaced?: unknown
): unknown {
  const was = heldLevelOf(before, shape);
  if (!isPlainRecord(was)) return next;
  const parsed = valueOf(structure);
  return shape.kind === "group"
    ? groupWithHeldElsewhere(next, was, instanceHeld(parsed), shape, replaced)
    : rowsWithHeldElsewhere(next, was, parsed, shape, asLevel(replaced));
}

/** {@link withHeldElsewhere} for a group's level, whose one instance the structure holds. */
function groupWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  instance: unknown,
  shape: SharedStructureShape,
  replaced: unknown
): unknown {
  const held = isPlainRecord(instance) ? instance : undefined;
  const level = asLevel(replaced);
  const earlier =
    held !== undefined && keyedByInstance(level, shape)
      ? entryOf(level, held, shape)
      : level;
  if (!keyedByInstance(before, shape)) {
    return byNameWithHeldElsewhere(next, before, held, shape, earlier);
  }
  const now = isPlainRecord(next) ? next : {};
  if (Object.keys(now).length > 0 && !keyedByInstance(now, shape)) {
    return next;
  }
  const out = keptBeside(now, before, held, shape, earlier);
  return Object.keys(out).length > 0 ? out : next;
}

/**
 * {@link withHeldElsewhere} for a group's level `before` kept by field name: the structure's one
 * instance's, whether `next` keeps it so too (a group with no id, as a plain group is) or by key.
 */
function byNameWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  instance: Record<string, unknown> | undefined,
  shape: SharedStructureShape,
  replaced: unknown
): unknown {
  if (instance === undefined) return next;
  const read = { shape, byKey: false, replaced };
  if (!isPlainRecord(next) || !keyedByInstance(next, shape)) {
    return rowWithHeldElsewhere(next, before, instance, read);
  }
  const key = heldKeyOf(instance, shape);
  if (key === undefined) return next;
  const own = rowWithHeldElsewhere(next[key], before, instance, read);
  return own === undefined ? next : { ...next, [key]: own };
}

/**
 * `now`, a group's text keyed by instance, with each instance's text `before` held for another
 * than `instance` kept beside it, and `instance`'s own containers keeping theirs in turn.
 */
function keptBeside(
  now: OverlayLevel,
  before: OverlayLevel,
  instance: Record<string, unknown> | undefined,
  shape: SharedStructureShape,
  replaced: unknown
): OverlayLevel {
  const key = instance === undefined ? undefined : heldKeyOf(instance, shape);
  const was =
    instance === undefined ? undefined : entryOf(before, instance, shape);
  const out: OverlayLevel = { ...now };
  for (const [id, entry] of Object.entries(before)) {
    if (id !== key && entry !== was && !Object.hasOwn(out, id)) out[id] = entry;
  }
  if (instance === undefined || key === undefined) return out;
  const own = rowWithHeldElsewhere(out[key], was, instance, {
    shape,
    byKey: true,
    replaced,
  });
  if (own !== undefined) out[key] = own;
  return out;
}

/** {@link withHeldElsewhere} for a list's text: each row's containers in turn, by its id. */
function rowsWithHeldElsewhere(
  next: unknown,
  before: OverlayLevel,
  parsed: unknown,
  shape: SharedStructureShape,
  replaced: OverlayLevel
): unknown {
  const out: OverlayLevel = { ...asLevel(next) };
  for (const [id, row] of keyedRowsOf(parsed)) {
    const own = rowWithHeldElsewhere(out[id], before[id], row, {
      shape,
      byKey: true,
      replaced: replaced[id],
    });
    if (own !== undefined) out[id] = own;
  }
  return Object.keys(out).length > 0 ? out : next;
}

/**
 * One row's (or one instance's) text `next` after a save, none where the save wrote none, with what
 * `before`, its earlier held text, keeps in it. Text of another field group than the row's keeps
 * nothing: what is inside it was held under that one.
 */
function rowWithHeldElsewhere(
  next: unknown,
  before: unknown,
  row: Record<string, unknown>,
  {
    shape,
    byKey,
    replaced,
  }: Pick<RowRead, "shape" | "byKey"> & { replaced: unknown }
): unknown {
  if (!isPlainRecord(before) || ofAnotherKind(before, row, shape)) return next;
  const levelShape = shapeOfRow(row, shape);
  const kind = kindOf(row, shape);
  const doubted = doubtedIn(before, kind, { shape, levelShape, byKey });
  const own = asLevel(next);
  const earlier = asLevel(replaced);
  const out = elsewhereLevel(
    own,
    without(before, doubted),
    row,
    levelShape,
    earlier
  );
  const unplaced = Object.entries({
    ...(holdsInstances(shape) ? asLevel(before[UNPLACED]) : {}),
    ...doubted,
  }).filter(([name]) =>
    // The texts themselves, never read as JSON.
    isDeepStrictEqual(withoutBlanks(own[name]), withoutBlanks(earlier[name]))
  );
  if (unplaced.length > 0) {
    out[UNPLACED] = Object.fromEntries(unplaced);
  } else if (Object.keys(out).length === 0) return next;
  return shape.fieldGroup === true ? ofKind(out, kind) : out;
}

/**
 * `next`, one row's (or one instance's) text, with each container inside it keeping the text
 * `before` held for an instance of its own put in another's place ({@link withHeldElsewhere}).
 */
function elsewhereLevel(
  next: OverlayLevel,
  before: OverlayLevel,
  structure: Record<string, unknown>,
  shape: SharedStructureShape,
  replaced: OverlayLevel
): OverlayLevel {
  const out: OverlayLevel = { ...next };
  for (const [name, nested] of Object.entries(shape.inner)) {
    if (!Object.hasOwn(before, name)) continue;
    const kept = withHeldElsewhere(
      out[name],
      before[name],
      structure[name],
      nested,
      replaced[name]
    );
    if (kept !== undefined) out[name] = kept;
  }
  return out;
}
