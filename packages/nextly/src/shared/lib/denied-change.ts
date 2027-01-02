/**
 * Deciding what a promotion may write, and refusing it when it may not.
 *
 * Shared by every path that folds held content into a live row: a Single's
 * ordinary publish, `publishAllLocales`, and a collection's publish. They
 * assemble the document they are about to write in their own ways, because a
 * Single's is a snapshot over the live row and a collection's also carries
 * components and many-to-many rows, but what they ask of it afterwards is one
 * question and deserves one answer.
 *
 * ONE function answers it AND returns the document to write, rather than a
 * caller applying the rules and interpreting the result for itself. The rules
 * DELETE a denied value, so a caller that judged the refusal from that deletion
 * and then wrote the same stripped document would clear a protected value
 * nobody touched; returning the document from the judgment keeps the two from
 * disagreeing.
 *
 * A denied field keeps its LIVE value. That is what an update means: the caller
 * may not write the field, so the field does not change. Removing it instead
 * writes an absence nobody asked for.
 *
 * A refusal is reserved for a change the PENDING CHANGE makes. A denied value
 * the caller sent with the publish is their own input, and dropping it back to
 * live costs them nothing they did not already have, exactly as on an ordinary
 * write. A denied value the pending change carries belongs to whoever saved it,
 * and a successful publish CONSUMES that change: dropping that one would
 * publish everything else, delete the draft, and destroy their edit while
 * reporting success.
 *
 * @module shared/lib/denied-change
 */

import { isDeepStrictEqual } from "node:util";

import {
  instanceHeld,
  isAnother,
} from "../../domains/field-groups/one-instance";
import {
  fieldGroupTypeKeys,
  readFieldGroupType,
} from "../../domains/field-groups/storage/field-group-type-key";
import { NextlyError } from "../../errors";

import { detachData } from "./detach";
import type { ValidationIssue } from "./entry-validation";
import { idForKind } from "./id-for-kind";
import { pairRowsById, rowId, type RowKey, storedIndexOf } from "./row-pairing";

// Every pairing of rows (denied changes, kept passwords, saved row ids) reads a row's id from the
// one pairing's own reader.
export { rowId } from "./row-pairing";

/**
 * Every field name a schema declares, at any depth.
 *
 * Its own walk rather than `addressableFields`, which pushes a NAMED field and
 * stops: `descendInto` reaches the children of unnamed containers only, so a
 * set built from it holds the top level and nothing else, and the nested name
 * this exists to protect is exactly the one it would miss.
 *
 * Names, not paths, because the caller compares the last segment of a path: a
 * field is content wherever it is declared, and the store's own columns are
 * what the name list is for.
 *
 * `reaches` gives the fields a field reaches beyond its own `fields`: a
 * field-group field's are its field groups' schemas, which a document holds
 * as instances like any other value, so a field one of them declares is
 * content too.
 */
export function declaredFieldNames(
  fields: unknown,
  reaches?: (field: unknown) => readonly unknown[]
): Set<string> {
  const names = new Set<string>();
  const seen = new WeakSet<object>();
  const pending: unknown[] = Array.isArray(fields) ? [...fields] : [];
  while (pending.length > 0) {
    const field = pending.pop();
    if (typeof field !== "object" || field === null) continue;
    if (seen.has(field)) continue;
    seen.add(field);
    const record = field as { name?: unknown; fields?: unknown };
    if (typeof record.name === "string") names.add(record.name);
    if (Array.isArray(record.fields)) pending.push(...record.fields);
    if (reaches) pending.push(...reaches(field));
  }
  return names;
}

/** What deciding one promotion needs from the service performing it. */
export interface PromotionAccessInput {
  /** The document the write would persist, before any rule has run. */
  before: Record<string, unknown>;
  /**
   * The row as it stands, in the same representation as `before`.
   *
   * Both sides have to be one representation or an untouched field reads as an
   * edit: a read that expands an upload or a relationship into the document
   * behind its identifier disagrees with a stored value that is the identifier.
   */
  live: Record<string, unknown>;
  /**
   * What the CALLER sent with this publish, in the same shape as `before`.
   *
   * A caller's value can be allowed when their payload is judged on its own and
   * denied once the pending change is folded in, because a rule reads its
   * siblings: the publish patch may carry a field that turns a rule against a
   * value the same patch supplies.
   */
  callerSupplied?: Record<string, unknown>;
  /**
   * The pending change on its own, in the same shape as `before`, where the
   * promotion overlays a caller's payload on it.
   *
   * A group is written whole, so a group the caller sends replaces the pending
   * change's, and the field gate puts each protected child of it back at the
   * value the LIVE row holds. Judged on `before` alone, a protected edit the
   * pending change made there reads as no change at all, and the publish would
   * consume the draft and lose it while reporting success. A denied value the
   * caller was not allowed to send is the pending change's, so it is judged
   * here. Omitted, `before` is the pending change, which is right for a caller
   * that overlays nothing.
   */
  pending?: Record<string, unknown>;
  /**
   * Whether what the caller sends is judged as the publish writes it too: a value they may not
   * change that a group sent as nothing, or a list sent without its row, takes away is refused.
   */
  judgesSent?: boolean;
  /**
   * Applies the field rules to the document it is given, in place, removing
   * what this caller may not write.
   *
   * A closure rather than the pass itself, because the two callers name
   * different entities and this module has no business knowing which.
   */
  applyRules: (document: Record<string, unknown>) => Promise<void>;
  /**
   * Every field name the schema declares, at any depth.
   *
   * The store's own columns share names with plausible content, so a name is
   * not enough to tell them apart: a collection that declares a field called
   * `id` or `updatedAt` inside a group means it. Given this, the schema
   * decides and the name list is consulted only for a name the schema does not
   * claim. Omitted, the name list decides alone, which is right for a caller
   * that has no schema to hand.
   */
  authoredFieldNames?: ReadonlySet<string>;
  /**
   * What the definitions say of a field: whether it offers several field groups, where alone the
   * one instance in a list and by itself are the same value, whether it holds field groups at all,
   * and which field group an instance of it is (`groupOf`). Required, so every walk here tells an
   * instance as a write judges it.
   */
  definitions: ShapeDefinitions;
  slug: string;
  /** The language being published, for the log context; `null` when there is none. */
  locale?: string | null;
}

/**
 * The document this promotion may write, or a refusal.
 *
 * Throws on the first problem so nothing is written: a publish applies the
 * whole pending change or none of it.
 */
export async function resolvePromotedDocument(
  asked: PromotionAccessInput
): Promise<Record<string, unknown>> {
  // The four documents come from a read, a draft and a request, which need not hold a field's one
  // instance in the same shape; a path of one would then be no path of another. Lined up only where
  // the definitions say the field offers several field groups: elsewhere, a JSON value among them,
  // a list of one is not the object, and changing one into the other is a change.
  const { definitions } = asked;
  const alike = (document: Record<string, unknown>) =>
    inShapeOf(document, asked.before, {
      definitions,
      path: [],
    }) as Record<string, unknown>;
  const live = alike(asked.live);
  // A field offering several field groups holds one instance, which a read gives as a list of one
  // and a client may send back without its id: it is the live instance, as the save takes it. Named
  // so once, here, so the judge and the document this publish writes (`restoreDenied`) both pair it
  // with the live one: written from an unnamed copy, the live instance kept for a value its
  // publisher may not change would sit beside a new one, two instances in a field holding one.
  const named = (document: Record<string, unknown>) =>
    instancesNamedAsLive(document, live, definitions) as Record<
      string,
      unknown
    >;
  const input: PromotionAccessInput = {
    ...asked,
    before: named(asked.before),
    live,
    ...(asked.pending === undefined
      ? {}
      : { pending: named(alike(asked.pending)) }),
    ...(asked.callerSupplied === undefined
      ? {}
      : { callerSupplied: named(alike(asked.callerSupplied)) }),
  };
  // Deep copies, because the rules delete in place and a shallow one shares
  // every nested group, repeater row and component with the original: the
  // deletion would land on both and leave nothing to compare against.
  const permittedBefore = detachData(input.before);
  await input.applyRules(permittedBefore);

  // The rules are asked of LIVE as well, and not for symmetry's sake. A rule is
  // only ever asked about a key that is PRESENT, so a field the pending change
  // DELETED is judged nowhere: it is absent from the promoted document and
  // therefore never in its denied set. Judging live is what puts it there.
  const permittedLive = detachData(input.live);
  await input.applyRules(permittedLive);

  // And of the pending change on its own, where a caller's payload was laid
  // over it: a protected value it adds, inside a group the caller replaced,
  // is in neither document above.
  const permittedPending =
    input.pending === undefined ? undefined : detachData(input.pending);
  if (permittedPending) await input.applyRules(permittedPending);

  // What the caller was ALLOWED to send, judged on its own as the field gate
  // judged it: the gate keeps a protected child of a group they sent at its
  // stored value, so the payload's paths alone would credit them with a value
  // they were never permitted to write.
  const credited =
    input.callerSupplied === undefined
      ? undefined
      : detachData(input.callerSupplied);
  if (credited) await input.applyRules(credited);

  // Judged with each list whose rows carry ids keyed by those ids (`keyedByRowId`): a path names a
  // row by its id, not its place, so the documents compared (the promotion, the pending change,
  // live, and what the caller sent) agree on which row a path means, whatever order each holds
  // its rows in. Keying hides order, so each list whose kept rows changed order is recorded: a path
  // the rules deny whole, at or above such a list, is refused for the order alone. The document the
  // publish writes is built from the documents as they are, below.
  // Each list is keyed as live's decides, and a document the rules ran over keeps the rows' keys of
  // the document they ran over (`source`), so the documents compared name each row alike.
  const keyed = (
    document: Record<string, unknown>,
    source: Record<string, unknown> = document
  ) => keyedByRowId(document, source, input.live) as Record<string, unknown>;
  const judged: PromotionAccessInput = {
    ...input,
    before: keyed(input.before),
    live: keyed(input.live),
    ...(input.pending === undefined ? {} : { pending: keyed(input.pending) }),
  };
  const keyedCredited =
    credited === undefined || input.callerSupplied === undefined
      ? undefined
      : keyed(credited, input.callerSupplied);
  const reordered = new Set<string>();
  listsReordered(input.live, input.before, "", reordered);
  if (input.pending) listsReordered(input.live, input.pending, "", reordered);
  // What the rules deny, and each field's one instance the promotion replaces with another.
  const { denied, replaced, fresh } = deniedAndReplaced(input, judged, {
    before: keyed(permittedBefore, input.before),
    live: keyed(permittedLive, input.live),
  });
  // The document this publish writes: what the rules allow of `before`, and every value they deny
  // back at live, but none from an instance `before` replaces.
  const persisted = restoreDenied(
    input.before,
    permittedBefore,
    input.live,
    permittedLive,
    undefined,
    undefined,
    fresh
  ) as Record<string, unknown>;
  // The pending change judged on its own, with one exemption (`allowedAsProduced`): a plain value
  // the document the publish writes allows, though the draft's own siblings denied it.
  if (judged.pending && permittedPending) {
    await addPendingDenials(
      judged,
      keyed(permittedPending, input.pending ?? permittedPending),
      persisted,
      denied
    );
  }
  const indexesOf = rowIndexesOnce();
  const underReordered = reorderedAndAbove(reordered);
  // A path denied whole is refused whole where a list under it moved, gained or lost a row, or a
  // container under it changed kind: changes no leaf of it can name, whose values may all be empty.
  const changedWhole = (path: string) =>
    (underReordered.has(path) ||
      containerKindChanged(
        valueAt(judged.pending ?? judged.before, path),
        valueAt(judged.live, path)
      )) &&
    !pathExists(keyedCredited, path);
  // What the caller sends, as it is written, over live: every other field as it stands.
  const asSent: PromotionAccessInput | undefined = input.judgesSent
    ? {
        ...judged,
        pending: keyed({
          ...input.live,
          ...Object.fromEntries(
            Object.entries(persisted).filter(([name]) =>
              hasOwn(input.callerSupplied ?? {}, name)
            )
          ),
        }),
      }
    : undefined;
  const refusals = [...denied]
    .flatMap(path => [
      ...refusedLeaves(judged, path, keyedCredited, replaced),
      ...(changedWhole(path) ? [path] : []),
      ...(asSent
        ? refusedLeaves(asSent, path, keyedCredited, NONE_REPLACED)
        : []),
    ])
    .map(path =>
      placedPath(
        path,
        [input.pending ?? input.before, input.before, input.live],
        indexesOf
      )
    );
  if (refusals.length > 0) refuse(input, refusals);

  return persisted;
}

/**
 * What an UPDATE writes once the field rules have judged it: everything the
 * writer may set, as sent, and every denied value inside a container at the
 * value the row already holds.
 *
 * A group or a repeater is stored whole, in one column, so the rules deleting
 * a denied child from the update would write the container without it and
 * clear a value the writer may not change. That is the same question a
 * promotion asks of a denied field, so it is answered the same way, by
 * `restoreDenied`: the update keeps its own allowed values and takes the row's
 * for the rest, including a denied child the update left out, since leaving it
 * out of a container that is written whole would delete it.
 *
 * A denied field at the top level is left out, as the rules leave it: its
 * column is not written, so the row keeps it without being handed it back.
 * The row is narrowed to the update's own keys for the same reason, so a field
 * the update does not name is never written.
 *
 * A value inside a container that the writer may not READ is kept too, where
 * they send none (`unread`): the container they read had no such key, so one
 * they send back without it removes nothing. A value they do send there is
 * theirs to write, as their update rules decide.
 */
export async function keepDeniedAtStored(input: {
  /** The update as the caller sent it, before any rule has run. */
  update: Record<string, unknown>;
  /** The row as it stands, in the update's representation. */
  stored: Record<string, unknown>;
  /** Applies the field rules to the document it is given, in place. */
  applyRules: (document: Record<string, unknown>) => Promise<void>;
  /** What the writer may not read; absent where nothing inside a container is hidden from anyone. */
  unread?: UnreadValues;
  /** Rows of `update` an earlier pass settled, which stay as they are. */
  settled?: WeakSet<object>;
  /**
   * Whether rows sent without ids beside stored rows the rules keep are refused (`"refuse"`, a
   * save) or kept beside them (`"keep"`): a restore or a field rewrite, which writes what the
   * system holds rather than what a client sent, keeps its pairing and is never refused.
   */
  idlessCopies?: "refuse" | "keep";
  /**
   * What the definitions say of each field (`shapeDefinitionsIn`): a field's one instance of
   * several field groups, sent back in a list of one without its id, is the stored one, as the
   * save stores it, at any depth they place such a field, so it is paired with it here too rather
   * than kept beside it or refused. Required, as every walk here tells an instance by its field
   * (`groupOf`): without the schema, the type an instance names would decide what it is.
   */
  definitions: ShapeDefinitions;
  /**
   * Where given, the definitions that tell which fields hold one of several field groups: an
   * instance the update puts in place of a field's stored one (`newInstancesIn`) is then kept as
   * the field-group save writes it, a new row judged on its own, so a value the rules deny in it
   * is left out rather than taken from the stored instance at the same path. Without it, every
   * instance is paired by path.
   */
  replacedAsNew?: ShapeDefinitions;
  /**
   * The live document, in the update's representation, where `stored` is a held change laid over
   * it: an instance live holds is never new, and is kept at live's values (`newInstancesIn`).
   * Absent, `stored` is live.
   */
  live?: Record<string, unknown>;
}): Promise<{
  /** The document to write: the update, with denied values kept from the row. */
  kept: Record<string, unknown>;
  /**
   * What the rules left of the update as the caller sent it — the caller's
   * own permitted document, against which {@link storedProvenance} tells
   * the restored document's own values from the caller's.
   */
  permitted: Record<string, unknown>;
  /**
   * The paths in `kept` of the stored rows this restoration put back, which
   * {@link storedProvenance} tells from the update's own rows by.
   */
  restoredRows: ReadonlySet<string>;
}> {
  const stored = linedUp(input.stored, input.update, input.definitions);
  // A field's one instance sent without its id is the stored one: named so before the rules run,
  // so the rules, the restoration and the refusals below all take it for the instance it is.
  const update = instancesNamedAsLive(
    input.update,
    stored,
    input.definitions
  ) as Record<string, unknown>;
  // Where asked, each instance put in place of a field's stored one, and the stored document as
  // the field-group save pairs the update with it: live's instance where the update holds it.
  const asWritten =
    input.replacedAsNew === undefined
      ? undefined
      : newInstancesIn(
          update,
          stored,
          input.replacedAsNew,
          input.live === undefined
            ? stored
            : linedUp(input.live, update, input.definitions)
        );
  const pairedWith = asWritten?.pairedWith ?? stored;
  const permitted = detachData(update);
  await input.applyRules(permitted);
  // Judged too, so a denied child the update omits is told from an allowed
  // one it deletes: only the first is put back.
  //
  // Judged on the container as this update LEAVES it, not on the row's own
  // copy. A rule reads its siblings, so a child whose rule turns on a sibling
  // the same update changes would be judged against that sibling's old value:
  // the stale verdict allows it, the restoration leaves it out, and the
  // whole-column write deletes a value the final document protects.
  const asLeft = overlay(pairedWith, permitted, update, asWritten?.fresh);
  const permittedStored = detachData(isRecord(asLeft) ? asLeft : pairedWith);
  await input.applyRules(permittedStored);
  const putBack: RowsPutBack = new WeakMap();
  const out = restoreDenied(
    update,
    permitted,
    pairedWith,
    permittedStored,
    input.settled,
    putBack,
    asWritten?.fresh
  ) as Record<string, unknown>;
  for (const key of Object.keys(update)) {
    if (!hasOwn(permitted, key)) delete out[key];
  }
  // By path, since the hidden values kept below are put into a copy of `out`.
  const restoredRows = new Set<string>();
  putBackPaths(out, putBack, "", restoredRows);
  // Rows sent without ids are new: where the rules keep stored rows the update leaves out beside
  // them, the list would hold both, so the save is refused and asked for the rows' ids instead.
  // And where the rules would strip a value from those rows: refused rather than blanked.
  if (input.idlessCopies !== "keep") {
    const doubled = idlessBesideKept(update, out, stored, "");
    if (doubled !== undefined) refuseIdlessBesideKept(doubled);
    const blanked = idlessBlanked(update, permitted, stored, "");
    if (blanked !== undefined) refuseIdlessBesideKept(blanked, "blanked");
  }
  return {
    kept: input.unread
      ? await withUnread(out, input.unread, input.definitions)
      : out,
    permitted,
    restoredRows,
  };
}

/**
 * `document` narrowed to the keys of `update`, each value lined up to the shape the update holds
 * it in (`inShapeOf`): a field's one instance read in a list of one and sent by itself is one value.
 */
function linedUp(
  document: Record<string, unknown>,
  update: Record<string, unknown>,
  definitions: ShapeDefinitions
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(update)) {
    if (hasOwn(document, key)) {
      out[key] = inShapeOf(document[key], update[key], {
        definitions,
        path: [key],
      });
    }
  }
  return out;
}

/**
 * The first list, by path, where `kept` holds a stored row the update leaves out while the update
 * names no stored row and sends one without an id: a resend with its ids stripped, whose rows pair
 * by id alone, the stored rows kept and the id-less copies added. An update naming some stored row
 * adds a row without an id as a new one, as the editor does. A list stored without ids pairs by
 * place and is never one.
 */
function idlessBesideKept(
  update: unknown,
  kept: unknown,
  stored: unknown,
  path: string
): string | undefined {
  if (Array.isArray(update) && Array.isArray(kept) && Array.isArray(stored)) {
    return listIdlessBesideKept(update, kept, stored, path);
  }
  if (!isRecord(update) || !isRecord(kept) || !isRecord(stored))
    return undefined;
  for (const key of Object.keys(update)) {
    const at = path ? `${path}.${key}` : key;
    const inner = idlessBesideKept(update[key], kept[key], stored[key], at);
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** {@link idlessBesideKept} for one list, then each of its rows with a kept and a stored row. */
function listIdlessBesideKept(
  update: readonly unknown[],
  kept: readonly unknown[],
  stored: readonly unknown[],
  path: string
): string | undefined {
  const storedIds = new Set(stored.map(rowId).filter(id => id !== undefined));
  const sentIds = new Set(update.map(rowId));
  const keptBeside = kept.some(row => {
    const id = rowId(row);
    return id !== undefined && storedIds.has(id) && !sentIds.has(id);
  });
  // Only a resend that names no stored row at all: where the update carries some rows' ids, a row
  // without one is a row it adds, as an editor adds one.
  const namesAStoredRow = update.some(row => storedIds.has(rowId(row) ?? ""));
  // And only where the rows sent without ids survive beside them: a list the rules restore whole
  // keeps none of the writer's rows, and nothing doubles.
  if (
    keptBeside &&
    !namesAStoredRow &&
    kept.some(row => rowId(row) === undefined)
  ) {
    return path;
  }
  // Each row against its own kept and stored row (`rowPairing`): by id, a repeated id's rows in
  // order, or by place in a list stored without ids, as the restoration pairs them.
  const keptAt = rowPairing(update, kept);
  const storedAt = rowPairing(update, stored);
  for (const [index, row] of update.entries()) {
    const keptIndex = keptAt(index);
    const storedIndex = storedAt(index);
    if (keptIndex === undefined || storedIndex === undefined) continue;
    const inner = idlessBesideKept(
      row,
      kept[keptIndex],
      stored[storedIndex],
      `${path}[${index}]`
    );
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/**
 * The first list, by path, that names no stored row and sends a row without an id from which the
 * rules strip a value (`permitted`, the update as the rules leave it, row for row): a resend whose
 * ids were stripped, whose new rows would land blank where the rows it copies held values.
 */
function idlessBlanked(
  update: unknown,
  permitted: unknown,
  stored: unknown,
  path: string
): string | undefined {
  if (Array.isArray(update) && Array.isArray(stored)) {
    if (listBlanked(update, permitted, stored)) return path;
    return rowsBlanked(update, permitted, stored, path);
  }
  if (!isRecord(update) || !isRecord(stored)) return undefined;
  for (const key of Object.keys(update)) {
    const inner = idlessBlanked(
      update[key],
      isRecord(permitted) ? permitted[key] : undefined,
      stored[key],
      path ? `${path}.${key}` : key
    );
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/**
 * {@link idlessBlanked} through each row of a list with a stored row (`rowPairing`: by id, or by
 * place in a list stored without ids), so a list inside a row is judged as one on the document is.
 * A list the rules remove whole is restored whole, and nothing in it is judged.
 */
function rowsBlanked(
  update: readonly unknown[],
  permitted: unknown,
  stored: readonly unknown[],
  path: string
): string | undefined {
  if (!Array.isArray(permitted)) return undefined;
  const storedAt = rowPairing(update, stored);
  for (const [index, row] of update.entries()) {
    const storedIndex = storedAt(index);
    if (storedIndex === undefined) continue;
    const inner = idlessBlanked(
      row,
      permitted[index],
      stored[storedIndex],
      `${path}[${index}]`
    );
    if (inner !== undefined) return inner;
  }
  return undefined;
}

/** {@link idlessBlanked} for one list: a resend naming no stored row, a new row of it stripped. */
function listBlanked(
  update: readonly unknown[],
  permitted: unknown,
  stored: readonly unknown[]
): boolean {
  const storedIds = new Set(stored.map(rowId).filter(id => id !== undefined));
  if (storedIds.size === 0) return false;
  if (update.some(row => storedIds.has(rowId(row) ?? ""))) return false;
  // A list the rules remove whole is restored whole: none of its rows lands, blank or not.
  if (!Array.isArray(permitted)) return false;
  const left = permitted;
  return update.some(
    (row, index) => rowId(row) === undefined && strips(row, left[index])
  );
}

/** Whether `left` lacks, or holds otherwise, a value `row` carries. */
function strips(row: unknown, left: unknown): boolean {
  if (!isRecord(row)) return false;
  return Object.entries(row).some(
    ([key, value]) =>
      value !== null &&
      value !== undefined &&
      !(isRecord(left) && sameStoredValue(left[key], value))
  );
}

/**
 * Refuse a save carrying, at `path`, a row whose id holds a control character or half of a
 * surrogate pair (`isMalformedRowId`) that its writer introduced: such an id cannot be kept as
 * text, and giving the row another one behind its sender's back would let a later resend of it
 * double.
 */
export function refuseMalformedRowId(path: string): never {
  throw NextlyError.validation({
    errors: [
      {
        path,
        code: "ROW_ID_INVALID",
        message:
          "Row ids must be valid text: this row's id holds a control character or half of a character pair. Send the id from the last read, or leave a new row's id out.",
      },
    ],
  });
}

/**
 * Refuse a save whose rows sent without ids would sit beside stored rows its writer may not remove
 * (`"kept"`: the list would double), or would land as new rows stripped of values its writer may
 * not set (`"blanked"`). An id-stripping client is asked for the rows' ids; the editor sends them.
 * The message names which, since each is a different thing to put right: a blanked resend can also
 * leave out the fields its writer may not create.
 */
export function refuseIdlessBesideKept(
  path: string,
  why: "kept" | "blanked" = "kept"
): never {
  const message =
    why === "kept"
      ? `'${path}' has rows you can't remove, so rows sent without their ids would be added beside them. Send each row's id (from the last read).`
      : `'${path}' was sent without any saved row's id, so each row would be saved as a new row, without the values you can't set on one. Send each row's id (from the last read), or leave out the fields you can't create.`;
  throw NextlyError.validation({
    errors: [{ path, code: "ROW_ID_REQUIRED", message }],
  });
}

/** What a writer was not shown of the document they save, and what decides it. */
export interface UnreadValues {
  /** The document as it stands, with the pending change its editors are shown. */
  stored: Record<string, unknown>;
  /**
   * `stored` as an ordinary read serves it: built by the caller, which knows
   * the schema and opens every value the schema stores as JSON, at the level
   * its field declares — the entry's own columns and, through a field group's
   * schema, what one of its instances holds. The rules below judge this
   * document, so a rule reads each value the way a read serves it: a text
   * field as the string it holds, whatever the text is.
   */
  openStored: (document: Record<string, unknown>) => Record<string, unknown>;
  /** Applies the writer's field READ rules to the document it is given, in place. */
  applyRules: (document: Record<string, unknown>) => Promise<void>;
}

/**
 * `update` with each value its writer was not shown, and sends none of, put back in the container
 * it sits in. A value counts as unread where the read rules hide it on the document as it stands,
 * the one its writer was shown, or on the document as this update leaves it. A read rule reads
 * its siblings too, and a save that changes one shows its writer nothing it hid from them: a
 * value hidden before the save was never sent back, so the save must not be taken to delete it.
 */
async function withUnread(
  update: Record<string, unknown>,
  unread: UnreadValues,
  definitions: ShapeDefinitions
): Promise<Record<string, unknown>> {
  // Where each value sits, so an instance is told by its field (`groupAt`), not by its type alone.
  const fieldAt = (key: string): ShapePlace => ({ definitions, path: [key] });
  // The document as a read serves it, so a rule judges each stored value the
  // way a read serves it: the schema decides what opens, at every level. The
  // rules read it in its own shape, a sibling instance in its list included.
  const stored = unread.openStored(unread.stored);
  // Copies, since what is put back must reach neither the row nor the caller's own values.
  const kept = detachData(update);
  // The document as this update leaves it, its values lined up with the stored shape, so the
  // update's own change reaches the rules wherever it sends an instance in the other shape.
  const leaves: Record<string, unknown> = {};
  for (const key of Object.keys(kept)) {
    leaves[key] = hasOwn(stored, key)
      ? inShapeOf(kept[key], stored[key], fieldAt(key))
      : kept[key];
  }
  const views = [stored, overlayRecord(stored, leaves)].map(detachData);
  for (const readable of views) await unread.applyRules(readable);
  // Compared in the shape the update sends each value in: a field's one instance comes by
  // itself or in a list of one, and in two shapes the value it hides would read as one taken out.
  for (const readable of views) {
    for (const key of Object.keys(kept)) {
      if (hasOwn(stored, key)) {
        keepUnread(
          kept[key],
          inShapeOf(stored[key], kept[key], fieldAt(key)),
          inShapeOf(valueIn(readable, key), kept[key], fieldAt(key)),
          fieldAt(key)
        );
      }
    }
  }
  return kept;
}

/**
 * The fields hidden from a writer who isn't shown the document's pending change: every one of them,
 * so a save over that change is answered as one with nothing pending is.
 */
export const EVERY_FIELD: ReadonlySet<string> = new Set([""]);

/**
 * The fields a save's writer may not read, at any depth: each by its path through named fields,
 * a list's rows and a field's instances left out of it. A field hidden on any of the documents
 * judged counts as hidden, and so does everything inside it.
 *
 * Judged are the document its writer is shown (`unread.stored`, the pending change over the live
 * document) and the live one (`live`), each as it is, since the pending change can hold nothing
 * where live holds a value, or lack one of its rows. And each with what was sent laid over it: a
 * value sent for a field neither holds is asked about there, beside the values it will stand
 * beside. A read rule reads its siblings, so what a writer sends can hide from them a field they
 * saw: what they send in that one is then kept from the save without a word, as in any hidden one.
 */
export async function fieldsHiddenFrom(
  unread: UnreadValues,
  { live, sent }: Record<"live" | "sent", Record<string, unknown>>
): Promise<ReadonlySet<string>> {
  const stored = [unread.stored, live].map(unread.openStored);
  const update = unread.openStored(sent);
  const hidden = new Set<string>();
  for (const document of [
    ...stored,
    ...stored.map(each => overlayRecord(each, update)),
  ]) {
    const readable = detachData(document);
    await unread.applyRules(readable);
    collectHidden(document, readable, "", hidden);
  }
  return hidden;
}

/** {@link fieldsHiddenFrom} for one value at `at`, and what the read rules left of it. */
function collectHidden(
  value: unknown,
  readable: unknown,
  at: string,
  hidden: Set<string>
): void {
  if (Array.isArray(value)) {
    // Rows taken out leave no telling which: the list counts as hidden whole.
    if (!Array.isArray(readable) || readable.length !== value.length) {
      hidden.add(at);
      return;
    }
    value.forEach((row, index) =>
      collectHidden(row, readable[index], at, hidden)
    );
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    const path = at === "" ? key : `${at}.${key}`;
    if (isRecord(readable) && hasOwn(readable, key)) {
      collectHidden(value[key], readable[key], path, hidden);
    } else {
      hidden.add(path);
    }
  }
}

/** Whether the field at `path`, or one it sits in, is among `hidden` ({@link fieldsHiddenFrom}). */
function isHidden(path: string, hidden: ReadonlySet<string>): boolean {
  if (hidden === EVERY_FIELD) return true;
  const steps = path.split(".");
  return steps.some((_step, index) =>
    hidden.has(steps.slice(0, index + 1).join("."))
  );
}

/**
 * `hidden` ({@link fieldsHiddenFrom}) with each of `paths` whose value is another in `to` than in
 * `from`, the document the fields were judged on: what was judged is not what stands there.
 */
export function withPathsMoved(
  hidden: ReadonlySet<string>,
  paths: Iterable<string>,
  { from, to }: Record<"from" | "to", Record<string, unknown>>
): ReadonlySet<string> {
  if (hidden === EVERY_FIELD) return hidden;
  const moved = [...paths].filter(
    path => !sameButForTypeMarks(valueAt(from, path), valueAt(to, path))
  );
  return moved.length === 0 ? hidden : new Set([...hidden, ...moved]);
}

/**
 * Whether two values are the same, where one side may name an instance's field group and the other
 * leave it out: a document is read with those marks for a draft, and without them for a client.
 * Named on both sides, another field group is another value.
 */
function sameButForTypeMarks(a: unknown, b: unknown): boolean {
  const [one, other] = alikeMarked(a, b);
  return sameStoredValue(one, other);
}

/** `a` and `b`, at every depth without the type marks of an instance both don't name otherwise. */
function alikeMarked(a: unknown, b: unknown): [unknown, unknown] {
  if (Array.isArray(a) && Array.isArray(b)) return rowsAlikeMarked(a, b);
  if (isRecord(a) && isRecord(b) && !namedOtherwise(a, b)) {
    return recordsAlikeMarked(a, b);
  }
  return [a, b];
}

/**
 * Whether both name their field group, and each another. The mark goes by either of two names, so
 * the types are compared and not the keys.
 */
function namedOtherwise(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): boolean {
  const [one, other] = [readFieldGroupType(a), readFieldGroupType(b)];
  return one !== undefined && other !== undefined && one !== other;
}

/** {@link alikeMarked} for two lists, row by row: lists of another length are left as they are. */
function rowsAlikeMarked(
  a: readonly unknown[],
  b: readonly unknown[]
): [unknown, unknown] {
  if (a.length !== b.length) return [a, b];
  const rows = a.map((row, index) => alikeMarked(row, b[index]));
  return [rows.map(([one]) => one), rows.map(([, other]) => other)];
}

/** {@link alikeMarked} for two records, without their own type marks: each key both hold in turn. */
function recordsAlikeMarked(
  a: Record<string, unknown>,
  b: Record<string, unknown>
): [Record<string, unknown>, Record<string, unknown>] {
  const one: Record<string, unknown> = {};
  const other: Record<string, unknown> = {};
  const marks: readonly string[] = fieldGroupTypeKeys;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const key of [...keys].filter(each => !marks.includes(each))) {
    if (!hasOwn(b, key)) {
      assign(one, key, a[key]);
    } else if (!hasOwn(a, key)) {
      assign(other, key, b[key]);
    } else {
      const [x, y] = alikeMarked(a[key], b[key]);
      assign(one, key, x);
      assign(other, key, y);
    }
  }
  return [one, other];
}

/** `value`, the field at `path`, without what of it is among `hidden`. */
function withoutHidden(
  value: unknown,
  path: string,
  hidden: ReadonlySet<string>
): unknown {
  if (Array.isArray(value)) {
    return value.map(row => withoutHidden(row, path, hidden));
  }
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const at = `${path}.${key}`;
    if (!hidden.has(at))
      assign(out, key, withoutHidden(value[key], at, hidden));
  }
  return out;
}

/** The value at `key` where a record holds it, and nothing where it was taken out. */
function valueIn(record: unknown, key: string): unknown {
  return isRecord(record) && hasOwn(record, key) ? record[key] : undefined;
}

/** {@link withUnread} for one value the update holds, at `where`, in place. */
function keepUnread(
  kept: unknown,
  stored: unknown,
  readable: unknown,
  where: ShapePlace
): void {
  if (Array.isArray(kept)) {
    if (Array.isArray(stored)) keepUnreadInRows(kept, stored, readable, where);
    return;
  }
  if (
    isRecord(kept) &&
    isRecord(stored) &&
    sameKindAt(where, kept, stored) &&
    !anotherInstance(kept, stored, where)
  ) {
    keepUnreadInRecord(kept, stored, readable, where);
  }
}

/**
 * Whether the update sends another instance than the stored one, in whichever shape either came:
 * a field holding one of several field groups, or an instance of a kind no field here offers,
 * names each by the id it is stored under, and the ids differ. Such an instance is a new one,
 * which inherits nothing the stored one's writer was not shown. A field's one instance of one
 * field group is replaced in place under any id, as its save writes it.
 */
function anotherInstance(
  kept: Record<string, unknown>,
  stored: Record<string, unknown>,
  where: ShapePlace
): boolean {
  const { definitions, owner, path } = where;
  const namedById =
    definitions.oneOfSeveral(owner, path) ||
    (definitions.holdsGroups(owner, path) &&
      groupAt(where, stored) === undefined);
  if (!namedById) return false;
  const id = rowId(kept);
  const storedId = rowId(stored);
  return id !== undefined && storedId !== undefined && id !== storedId;
}

/** The place of `key` inside `record` at `where`: in its field group where it is an instance. */
function placeIn(
  where: ShapePlace,
  record: Record<string, unknown>,
  key: string,
  other?: unknown
): ShapePlace {
  const group = groupAt(where, record, other);
  return group === undefined
    ? { ...where, path: [...where.path, key] }
    : { ...where, owner: group, path: [key] };
}

/** {@link withUnread} for a group: each of its stored fields the update leaves out, or reaches into. */
function keepUnreadInRecord(
  kept: Record<string, unknown>,
  stored: Record<string, unknown>,
  readable: unknown,
  where: ShapePlace
): void {
  // Inside an instance of a kind its field does not offer no definitions tell one value from
  // another: a value its writer sends there is theirs as it is.
  const told =
    !where.definitions.holdsGroups(where.owner, where.path) ||
    groupAt(where, stored) !== undefined;
  for (const key of Object.keys(stored)) {
    const judged = valueIn(readable, key);
    if (hasOwn(kept, key)) {
      if (!told) continue;
      keepUnread(
        kept[key],
        stored[key],
        judged,
        placeIn(where, kept, key, stored)
      );
      continue;
    }
    const hidden = hiddenPart(stored[key], judged);
    // Put back as it is stored, whatever shape it was lined up in to compare.
    if (hidden !== undefined) assign(kept, key, detachData(asStored(hidden)));
  }
}

/**
 * {@link withUnread} for a list: each row the update keeps, as {@link isStoredRow} knows it. A row
 * the update drops goes with what it held.
 */
function keepUnreadInRows(
  kept: readonly unknown[],
  stored: readonly unknown[],
  readable: unknown,
  where: ShapePlace
): void {
  const pairing = rowPairing(kept, stored);
  const known = isStoredRow(stored);
  for (const [index, row] of kept.entries()) {
    const at = pairing(index);
    if (at === undefined || !known(row, stored[at])) continue;
    keepUnread(row, stored[at], itemAt(readable, at), where);
  }
}

/**
 * Whether a row the update sends is the stored row {@link rowPairing} pairs it with.
 *
 * Where the stored rows carry ids, only by its own: a row sent without one is not known to be the
 * row at its place, and a hidden value taken from there could land on a row it never belonged
 * to. Where none does (rows saved before rows were given ids, or whose own field is called `id`),
 * there is only position, as the update rules pair them, and the row must send the `id` the
 * stored one holds, or none where it holds none: a row moved among rows that name themselves is
 * not taken for the row at its new place.
 */
function isStoredRow(
  stored: readonly unknown[]
): (row: unknown, storedRow: unknown) => boolean {
  if (stored.some(row => rowId(row) !== undefined)) {
    return (row, storedRow) =>
      rowId(row) !== undefined && rowId(row) === rowId(storedRow);
  }
  return (row, storedRow) =>
    isRecord(row) &&
    isRecord(storedRow) &&
    isDeepStrictEqual(row.id, storedRow.id);
}

/**
 * What of `value` its reader was not shown: all of it where the rules took it out, the hidden
 * fields of a group they left, and nothing of a list they left, whose rows the reader saw. Nothing
 * is kept of an empty value.
 */
function hiddenPart(value: unknown, readable: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (readable === undefined) return value;
  if (!isRecord(value) || !isRecord(readable)) return undefined;
  const hidden: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const part = hiddenPart(value[key], valueIn(readable, key));
    if (part !== undefined) assign(hidden, key, part);
  }
  if (Object.keys(hidden).length === 0) return undefined;
  return { ...identityOf(value), ...hidden };
}

/**
 * What names a field-group instance: its id and the type it announces, where it holds them. A
 * hidden part kept of one is that instance's, so it keeps both, or a field group of either type
 * would be kept with no type, and one of a single type under an id of its own.
 */
function identityOf(value: Record<string, unknown>): Record<string, unknown> {
  const identity: Record<string, unknown> = {};
  for (const key of ["id", ...fieldGroupTypeKeys]) {
    if (value[key] !== undefined && hasOwn(value, key)) {
      assign(identity, key, value[key]);
    }
  }
  return identity;
}

/**
 * A save held as a pending change, made over a change another writer already holds: each value the
 * field rules kept at the live row's because this writer may not write it is the pending change's
 * instead, and a value this writer sent there that neither of them holds is refused.
 *
 * A group is held whole, so the held save replaces the pending change's group with its own, and
 * the rules ({@link keepDeniedAtStored}) put a denied child back at the LIVE value: the save would
 * revert the other writer's pending edit of a field this writer may not touch. The pending value
 * stands instead, which is what an update means for a field the writer may not write: it keeps
 * its value. A value sent there counts as a change only when it is neither the live value nor the
 * pending one; sending either is what a writer who loaded the entry before or after the pending
 * save holds, and is no change. A change is refused, naming every field, so nothing is written.
 *
 * A value this writer may not read (`hidden`) is never compared: whatever they send there, the
 * pending value stands and the answer is the same. A container they may read is compared by what
 * they may read of it.
 *
 * Only a path through named fields, a group's child at any depth, is read: a repeater row's path
 * is its position, and a pending change's rows need not sit where the live row's do. A denied path
 * the pending change does not hold keeps the live value.
 *
 * @param input.document The pending change as this save leaves it, written in place.
 * @param input.pending The pending change before this save.
 * @param input.kept What the rules kept: each path, its live value, and the save as sent, with
 *   the fields its writer may not read ({@link fieldsHiddenFrom}).
 */
export function keepPendingWhereDenied(input: {
  slug: string;
  document: Record<string, unknown>;
  pending: Record<string, unknown>;
  kept: {
    paths: ReadonlySet<string>;
    values: ReadonlyMap<string, unknown>;
    sent: Record<string, unknown>;
    hidden: ReadonlySet<string>;
  };
}): void {
  const { hidden, sent, values } = input.kept;
  const refused: string[] = [];
  for (const path of input.kept.paths) {
    if (path.includes("[")) continue;
    if (!pathExists(input.pending, path)) continue;
    const pendingValue = valueAt(input.pending, path);
    if (pathExists(sent, path) && !isHidden(path, hidden)) {
      const told = (value: unknown) => withoutHidden(value, path, hidden);
      const sentValue = told(valueAt(sent, path));
      const known = [values.get(path), pendingValue];
      if (!known.some(value => sameButForTypeMarks(sentValue, told(value)))) {
        refused.push(path);
        continue;
      }
    }
    setRecordPath(input.document, path, detachData(pendingValue));
  }
  if (refused.length === 0) return;
  const fields = [...new Set(refused)].sort();
  throw NextlyError.validation({
    errors: fields.map(path => ({
      path,
      code: "FORBIDDEN",
      message:
        "You do not have permission to change this field. A pending change holds its value, and a save keeps it.",
    })),
    logContext: { cause: "held-save-denied-field", slug: input.slug, fields },
  });
}

/** Set a dotted path of named fields in place, creating no container: one absent is left alone. */
function setRecordPath(
  root: Record<string, unknown>,
  path: string,
  value: unknown
): void {
  const steps = path.split(".");
  let current: Record<string, unknown> = root;
  for (const step of steps.slice(0, -1)) {
    const next = current[step];
    if (!isRecord(next)) return;
    current = next;
  }
  assign(current, steps[steps.length - 1], value);
}

/**
 * The paths of the restored document that hold the row's own value — what
 * {@link keepDeniedAtStored} put back because a rule denies it to this
 * writer — with the value each path holds.
 *
 * Told apart from the caller's own values against `permitted`, what the
 * rules left of the update AS THE CALLER SENT IT: a path the restored
 * document holds and `permitted` does not is nobody's write — the rules
 * removed the caller's value there and the row's own stands in its place.
 * No rule runs again, so a rule that reads a denied sibling answers the
 * same way it answered when the restore was decided; recomputing
 * authorization over the restored document would see the restored sibling
 * and could mark a value the caller sent.
 *
 * In a list, the rows the restoration put back are named by the restoration
 * itself (`restoredRows`), and every other row is the update's own, paired
 * with `permitted`'s in order: never by an id, which a caller can send for a
 * new row or repeat, and a rule can strip.
 */
export function storedProvenance(
  restored: Record<string, unknown>,
  permitted: Record<string, unknown>,
  /**
   * The paths in `restored` of the stored rows the restoration put back (`keepDeniedAtStored`'s
   * `restoredRows`): every other row of a list is the update's own, in the update's order, so it
   * is paired with `permitted`'s by order alone, never by an id a caller sends or a rule strips.
   */
  restoredRows: ReadonlySet<string> = new Set()
): {
  paths: Set<string>;
  values: Map<string, unknown>;
} {
  const paths = new Set<string>();
  const values = new Map<string, unknown>();
  storedPaths(restored, permitted, "", { paths, values, restoredRows });
  return { paths, values };
}

/** What one stored-provenance walk records into, and the rows a restoration put back. */
interface ProvenanceWalk {
  readonly paths: Set<string>;
  readonly values: Map<string, unknown>;
  readonly restoredRows: ReadonlySet<string>;
}

/** A path recorded as the row's own, with the value it holds there. */
function recordStored(walk: ProvenanceWalk, path: string, value: unknown) {
  walk.paths.add(path);
  walk.values.set(path, storedSnapshot(value));
}

/**
 * The paths, at every depth of `value`, of the rows a restoration put back (`RowsPutBack`), by
 * their places in the lists it wrote.
 */
function putBackPaths(
  value: unknown,
  putBack: RowsPutBack,
  path: string,
  out: Set<string>
): void {
  if (Array.isArray(value)) {
    const places = putBack.get(value);
    value.forEach((row, index) => {
      const at = `${path}[${index}]`;
      if (places?.has(index)) out.add(at);
      else putBackPaths(row, putBack, at, out);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const key of Object.keys(value)) {
    putBackPaths(value[key], putBack, path ? `${path}.${key}` : key, out);
  }
}

/**
 * The paths among `kept` ({@link storedProvenance}) where the row's own value
 * stands in place of a different one the caller sent, or of none: the values
 * a rule kept from the caller, sorted. A path holding what the caller sent
 * anyway is no change of theirs, and is left out.
 */
export function pathsKeptFromCaller(
  kept: { paths: ReadonlySet<string>; values: ReadonlyMap<string, unknown> },
  sent: Record<string, unknown>
): string[] {
  const refused = [...kept.paths].filter(
    path =>
      !pathExists(sent, path) ||
      !sameStoredValue(valueAt(sent, path), kept.values.get(path))
  );
  return [...new Set(refused)].sort();
}

/**
 * A value recorded as the row's own, for the hook walk to compare the write
 * against: DETACHED, because the same object was assigned into the write's
 * payload. A `beforeChange` hook mutates a whole-number child in place, so a
 * snapshot sharing the payload's references would change with it, and the
 * comparison would report the container unchanged — the very change the walk
 * exists to judge.
 */
function storedSnapshot(value: unknown): unknown {
  return detachData(value);
}

/** One stored-provenance walk: {@link storedProvenance} over one level. */
function storedPaths(
  before: unknown,
  after: unknown,
  prefix: string,
  walk: ProvenanceWalk
): void {
  if (Array.isArray(before)) {
    storedListPaths(before, after, prefix, walk);
    return;
  }
  storedRecordPaths(before, after, prefix, walk);
}

/**
 * The stored paths under one list: each row the restoration put back is the row's own, and every
 * other row is the update's, paired with `permitted`'s rows in order, as the restoration wrote it.
 */
function storedListPaths(
  before: readonly unknown[],
  after: unknown,
  prefix: string,
  walk: ProvenanceWalk
): void {
  if (!Array.isArray(after)) {
    if (prefix !== "") recordStored(walk, prefix, before);
    return;
  }
  let next = 0;
  before.forEach((row, index) => {
    const at = `${prefix}[${index}]`;
    if (walk.restoredRows.has(at)) {
      recordStored(walk, at, row);
      return;
    }
    // A row past the rows the rules left, which no restoration recorded putting back, is taken
    // for the caller's: told as stored, its values would skip the rules that judge a writer's own.
    if (next >= after.length) return;
    storedPaths(row, after[next++], at, walk);
  });
}

/** The stored paths under one record: the keys `permitted` does not hold. */
function storedRecordPaths(
  before: unknown,
  after: unknown,
  prefix: string,
  walk: ProvenanceWalk
): void {
  if (!isRecord(before)) return;
  if (!isRecord(after)) {
    if (prefix !== "") recordStored(walk, prefix, before);
    return;
  }
  for (const key of Object.keys(before)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (!hasOwn(after, key)) {
      recordStored(walk, path, before[key]);
      continue;
    }
    storedPaths(before[key], after[key], path, walk);
  }
}

/**
 * Every path the rules deny, on the promoted document AND on the live row,
 * both kept whole.
 *
 * The live row is consulted because a rule is never asked about a key that is
 * absent, so a field the pending change removes outright is judged nowhere else.
 * Both verdicts stay whole because a path is a position: when a pending change
 * deletes a repeater row, the row after it takes its index, so the protected
 * row's path still exists in the promotion and a verdict narrowed to missing
 * paths would let the deletion through unjudged. Kept whole, a stale live
 * verdict can refuse a publish the final document would allow, which fails
 * closed. Judging rows by identity rather than position is what would make this
 * precise in both directions.
 */
function collectDenied(
  input: PromotionAccessInput,
  judged: ReadonlyArray<
    readonly [
      Record<string, unknown> | undefined,
      Record<string, unknown> | undefined,
    ]
  >
): Set<string> {
  // Each document beside what the rules left of it; the pending change is
  // judged too where the caller passed it.
  return new Set(
    judged.flatMap(([document, permitted]) =>
      document === undefined ? [] : deniedPaths(document, permitted, "")
    )
  );
}

/**
 * The leaves under one denied path that the pending change would change.
 *
 * Leaf by leaf, over the UNION of both sides. The rules delete a denied
 * container whole, so the removal names the container while its contents can
 * have two authors, and a property present only on the live side is one this
 * document deletes.
 */
function refusedLeaves(
  input: PromotionAccessInput,
  path: string,
  credited: Record<string, unknown> | undefined,
  replaced: Replacements
): string[] {
  const leaves = new Set([
    ...leafPaths(valueAt(input.before, path), path),
    ...leafPaths(valueAt(input.live, path), path),
    ...(input.pending ? leafPaths(valueAt(input.pending, path), path) : []),
  ]);
  return [...leaves].filter(leaf =>
    inReplaced(leaf, replaced.at)
      ? replacedRefusal(input, leaf, credited, replaced.deniedBy(path))
      : isRefusal(input, leaf, credited)
  );
}

/** No instance put in place of another. */
const NONE_REPLACED: Replacements = {
  at: new Set(),
  deniedBy: () => ({ promoted: false, live: false }),
};

/**
 * Every path the rules deny (`collectDenied`), each side's kept apart as well as together, and where
 * the promotion replaces a field's one instance with another (`eachReplacedInstance`): by keyed
 * path for the judge, where a path is judged by the side whose rules deny it (`replacedRefusal`),
 * and by the new instance for the document written, which pairs it with nothing live holds.
 * `permitted` is what the rules left of `judged.before` and `judged.live`, keyed alike.
 */
function deniedAndReplaced(
  input: PromotionAccessInput,
  judged: PromotionAccessInput,
  permitted: { before: Record<string, unknown>; live: Record<string, unknown> }
): { denied: Set<string>; replaced: Replacements; fresh: WeakSet<object> } {
  const deniedBefore = collectDenied(judged, [
    [judged.before, permitted.before],
  ]);
  const deniedLive = collectDenied(judged, [[judged.live, permitted.live]]);
  const at = new Set<string>();
  const { definitions } = input;
  if (definitions !== undefined) {
    eachReplacedInstance(judged.pending ?? judged.before, judged.live, {
      definitions,
      visit: place => at.add(place.path),
    });
  }
  const { fresh } = newInstancesIn(input.before, input.live, definitions);
  return {
    denied: new Set([...deniedBefore, ...deniedLive]),
    replaced: {
      at,
      // A path the pending change adds (`addPendingDenials`) is the promotion's: it is never one
      // live's rules deny, since only a path not yet denied is added.
      deniedBy: path => ({
        promoted: deniedBefore.has(path) || !deniedLive.has(path),
        live: deniedLive.has(path),
      }),
    },
    fresh,
  };
}

/**
 * The instances of `document` put in place of a field's one instance in `stored`, the document it
 * is laid over (`eachReplacedInstance`), as the field-group save writes them:
 * - one `live` holds at that place is the live instance, whatever `stored` holds there (a held
 *   change can hold another): never new, and paired with live's own, so a value the rules keep is
 *   kept at what live holds (`pairedWith`, `stored` with live's instance there, a list's row that
 *   `stored` no longer holds among them);
 * - any other is new (`fresh`): it pairs with nothing stored, so no value of the instance it
 *   replaces is kept in it.
 * `live` is `stored` where the document is laid over live itself. Nothing is told where no
 * definitions say which fields hold one of several field groups.
 */
function newInstancesIn(
  document: unknown,
  stored: Record<string, unknown>,
  definitions: ShapeDefinitions | undefined,
  live: Record<string, unknown> = stored
): { fresh: WeakSet<object>; pairedWith: Record<string, unknown> } {
  const fresh = new WeakSet<object>();
  if (definitions === undefined) return { fresh, pairedWith: stored };
  // Each value `document` holds where live holds the same instance, beside live's.
  const asLive = new WeakMap<object, unknown>();
  if (live !== stored) {
    eachReplacedInstance(document, live, {
      definitions,
      visit: () => undefined,
      same: place => {
        if (typeof place.value === "object" && place.value !== null) {
          asLive.set(place.value, place.other);
        }
      },
    });
  }
  // Walked against a copy, so live's instance can be put where `stored` holds another.
  const pairedWith = live === stored ? stored : detachData(stored);
  const walk: ReplacedWalk = {
    definitions,
    added: (row, others) => {
      if (typeof row !== "object" || row === null || !asLive.has(row)) return;
      // Rows without ids pair by place, which one more row would take from them.
      const byId =
        others.length === 0 || others.some(held => rowId(held) !== undefined);
      if (byId && Array.isArray(others))
        others.push(detachData(asLive.get(row)));
    },
    visit: place => {
      const value = place.value;
      if (typeof value === "object" && value !== null && asLive.has(value)) {
        // Live's own instance, in the shape the document holds it in, and walked into from there:
        // an instance inside it that live does not hold at its place is new too.
        const placed = inShapeOf(
          detachData(asLive.get(value)),
          value,
          place.at
        );
        if (Array.isArray(place.holder)) {
          place.holder[Number(place.key)] = placed;
        } else if (isRecord(place.holder)) {
          assign(place.holder, place.key, placed);
        }
        eachReplacedInstance(value, placed, walk, place.at, place.path);
        return;
      }
      // By itself or in a list of one: the instance itself is the new one.
      const instance = instanceHeld(value);
      if (isRecord(instance)) fresh.add(instance);
    },
  };
  eachReplacedInstance(document, pairedWith, walk);
  return { fresh, pairedWith };
}

/**
 * Where a promotion replaces a field's one instance with another, and which side's rules deny a
 * path: the promotion's (`before`, or the pending change judged on its own), live's, or both.
 */
interface Replacements {
  /** The keyed path of each field holding one of several field groups whose instance is replaced. */
  readonly at: ReadonlySet<string>;
  readonly deniedBy: (path: string) => { promoted: boolean; live: boolean };
}

/** Whether a keyed path lies inside one of the replaced instances `at` names. */
function inReplaced(leaf: string, at: ReadonlySet<string>): boolean {
  for (const field of at) {
    if (
      leaf === field ||
      leaf.startsWith(`${field}.`) ||
      leaf.startsWith(`${field}[`)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Whether one denied leaf of a replaced instance is a change the promotion may not make.
 *
 * Another instance in place of the field's one instance is no edit of the live one: the save
 * removes the live instance, in every language, and creates the new one. So it is judged as both,
 * each on its own instance, as the save judges them, and never one instance's value against the
 * other's at the same path:
 * - the new instance's creation, by the rules the promotion's document is judged by: a value they
 *   deny there is refused where it holds one, unless the caller was allowed to send it, whose own
 *   value is dropped instead;
 * - the live instance's removal, by the rules live is judged by: a value they deny there is
 *   refused where it holds one, as the save keeps an instance holding such a value. What the
 *   caller sent for the new instance credits them nothing here.
 * An empty value (absent or `null`) is neither created nor removed.
 */
function replacedRefusal(
  input: PromotionAccessInput,
  leaf: string,
  credited: Record<string, unknown> | undefined,
  deniedBy: { promoted: boolean; live: boolean }
): boolean {
  if (isStoreBookkeeping(leaf, input.authoredFieldNames)) return false;
  const created = valueAt(input.pending ?? input.before, leaf) ?? null;
  const removed = valueAt(input.live, leaf) ?? null;
  return (
    (deniedBy.promoted && created !== null && !pathExists(credited, leaf)) ||
    (deniedBy.live && removed !== null)
  );
}

/**
 * A field holding field groups, or a row of a list of them, as {@link eachReplacedInstance} meets
 * it.
 */
export interface ReplacedPlace {
  readonly path: string;
  /** Its value in the document walked. */
  readonly value: unknown;
  /** Its value in the document walked against, and the record or list that holds it there. */
  readonly other: unknown;
  readonly holder: Record<string, unknown> | readonly unknown[];
  /** The record or list that holds it in the document walked. */
  readonly within: Record<string, unknown> | readonly unknown[];
  readonly key: string;
  /** Where the field sits, as the definitions are asked of it. */
  readonly at: ShapePlace;
}

/**
 * What {@link eachReplacedInstance} walks with: the definitions, and what it is told: a field of
 * several field groups holding another instance than the other document there (`visit`); and a
 * place holding no other (`same`), which it then walks into: such a field, one of a single field
 * group holding an instance, or a row of a list of instances paired with the other's by id.
 */
interface ReplacedWalk {
  readonly definitions: ShapeDefinitions;
  readonly visit: (place: ReplacedPlace) => void;
  readonly same?: (place: ReplacedPlace) => void;
  /** A field holding one instance that the document walked holds none in, where the other does. */
  readonly cleared?: (place: ReplacedPlace) => void;
  /** A row of a list of instances the other document's list, `others`, holds none of. */
  readonly added?: (row: unknown, others: readonly unknown[]) => void;
}

/**
 * Visit each field holding one of several field groups whose instance in `promoted` is another than
 * `live`'s (`isAnother`), at every depth the definitions name such a field, with its path and its
 * value in `promoted`; nothing inside a replaced instance is visited. Lists pair their rows as the
 * judge does: a list keyed by its rows' ids (`keyedByRowId`) by those keys, and any other by
 * `rowPairing` (by id, or by place in a list without ids). Each place is told as
 * {@link instancesNamedAsLive} tells it.
 */
function eachReplacedInstance(
  promoted: unknown,
  live: unknown,
  walk: ReplacedWalk,
  where: ShapePlace = { definitions: walk.definitions, path: [] },
  prefix = "",
  /** Whether a list here is a field's list of field-group instances. */
  instancesHere = false
): void {
  if (Array.isArray(promoted)) {
    if (Array.isArray(live)) {
      replacedInRows(promoted, live, walk, where, prefix, instancesHere);
    }
    return;
  }
  if (!isRecord(promoted) || !isRecord(live)) return;
  if (keyedFromList.has(promoted)) {
    // A list keyed by its rows' ids: each row paired with live's under the same key.
    for (const key of Object.keys(promoted)) {
      if (!hasOwn(live, key)) continue;
      const place = {
        path: `${prefix}.${key}`,
        value: promoted[key],
        other: live[key],
        holder: live,
        within: promoted,
        key,
        at: where,
      };
      if (instancesHere && !toldAsRow(walk, place)) continue;
      eachReplacedInstance(promoted[key], live[key], walk, where, place.path);
    }
    return;
  }
  replacedInFields(promoted, live, walk, where, prefix);
}

/** {@link eachReplacedInstance} for a list's rows, each paired with live's (`rowPairing`). */
function replacedInRows(
  rows: readonly unknown[],
  liveRows: readonly unknown[],
  walk: ReplacedWalk,
  where: ShapePlace,
  prefix: string,
  instancesHere: boolean
): void {
  let liveAt = rowPairing(rows, liveRows);
  if (instancesHere && walk.added !== undefined) {
    const held = liveRows.length;
    for (const [index, row] of rows.entries()) {
      if (liveAt(index) === undefined) walk.added(row, liveRows);
    }
    // Told of a row, `walk` may have given the other list its own, which now pairs with it.
    if (liveRows.length !== held) liveAt = rowPairing(rows, liveRows);
  }
  rows.forEach((row, index) => {
    const at = liveAt(index);
    if (at === undefined) return;
    const path = `${prefix}[${String(index)}]`;
    const place = {
      path,
      value: row,
      other: liveRows[at],
      holder: liveRows,
      within: rows,
      key: String(at),
      at: where,
    };
    if (instancesHere && !toldAsRow(walk, place)) return;
    eachReplacedInstance(row, liveRows[at], walk, where, path);
  });
}

/**
 * Tell `walk` of a row of a list of instances paired with the other document's: that instance
 * where it is of its kind (`same`), to be walked into, and otherwise one put in its place
 * (`visit`), which is not. True where it is walked into.
 */
function toldAsRow(walk: ReplacedWalk, place: ReplacedPlace): boolean {
  const where = { ...place.at, definitions: walk.definitions };
  if (!sameKindAt(where, place.value, place.other)) {
    walk.visit(place);
    return false;
  }
  walk.same?.(place);
  return true;
}

/**
 * {@link eachReplacedInstance} for a record's fields: inside an instance they are its field group's,
 * where the definitions say the field holding it holds field groups.
 */
function replacedInFields(
  promoted: Record<string, unknown>,
  live: Record<string, unknown>,
  walk: ReplacedWalk,
  where: ShapePlace,
  prefix: string
): void {
  // What its fields are: the field group the definitions name for the instance (`groupAt`), or
  // none.
  const group = groupAt(
    { ...where, definitions: walk.definitions },
    promoted,
    live
  );
  for (const key of Object.keys(promoted)) {
    if (!hasOwn(live, key)) continue;
    const name = unescapedKey(key);
    const at: ShapePlace =
      group === undefined
        ? { ...where, path: [...where.path, name] }
        : { ...where, owner: group, path: [name] };
    const path = prefix ? `${prefix}.${key}` : key;
    const place = {
      path,
      value: promoted[key],
      other: live[key],
      holder: live,
      within: promoted,
      key,
      at,
    };
    if (toldAtField(walk, place)) continue;
    eachReplacedInstance(
      promoted[key],
      live[key],
      walk,
      at,
      path,
      walk.definitions.holdsGroups(at.owner, at.path)
    );
  }
}

/**
 * Tell `walk` of one field of {@link replacedInFields} how it stands (`standingAtField`): true
 * where it holds another instance than the other document there (`visit`), or none where that one
 * holds one (`cleared`), neither of which is walked into; otherwise, where it holds the same
 * instance, `same` is told before it is walked into. A list's rows are paired as it is walked.
 */
function toldAtField(walk: ReplacedWalk, place: ReplacedPlace): boolean {
  const standing = standingAtField(walk.definitions, place);
  if (standing === "another") walk.visit(place);
  else if (standing === "cleared") walk.cleared?.(place);
  else if (standing === "same") walk.same?.(place);
  return standing === "another" || standing === "cleared";
}

/**
 * How one field stands against the other document's: `another` instance of a field of several
 * field groups than the other holds; `cleared`, holding none where the other holds its one
 * instance; the `same` instance, of several field groups not another, of a single one the one its
 * field holds, under any id, as its save updates it in place; or `none` of these, a field holding
 * no field groups, or a list of one field group's instances, whose rows are paired as it is walked.
 */
function standingAtField(
  definitions: ShapeDefinitions,
  place: ReplacedPlace
): "another" | "cleared" | "same" | "none" {
  const { owner, path } = place.at;
  const several = definitions.oneOfSeveral(owner, path);
  if (several && anotherAt({ ...place.at, definitions }, place)) {
    return "another";
  }
  const groups = several || definitions.holdsGroups(owner, path);
  if (!groups) return "none";
  if (clearsTheOne(place, several)) return "cleared";
  return several || isRecord(place.value) ? "same" : "none";
}

/**
 * Whether a field of several field groups holds another instance than the other document there
 * (`isAnother`): of another kind, or under another id where the other's instance has one. One
 * stored without an id, as a value saved before instances were given ids is, is the instance of
 * its kind sent under any id, as rows stored without ids are paired by their place.
 */
function anotherAt(where: ShapePlace, place: ReplacedPlace): boolean {
  if (!isAnother(place.value, place.other)) return false;
  const sent = instanceHeld(place.value);
  const stored = instanceHeld(place.other);
  return !(
    isRecord(sent) &&
    isRecord(stored) &&
    rowId(stored) === undefined &&
    sameKindAt(where, sent, stored)
  );
}

/**
 * Whether a field holding one instance (of several field groups, or of one, held by itself) holds
 * none where the other document holds its instance: the instance stored there is taken away.
 */
function clearsTheOne(place: ReplacedPlace, several: boolean): boolean {
  const holdsOne = several || !Array.isArray(place.other);
  return (
    holdsOne &&
    instanceHeld(place.value) === null &&
    isRecord(instanceHeld(place.other))
  );
}

/**
 * How each field-group instance `document` holds stands against `stored`, the document as it is
 * stored, at every depth the definitions name a field holding field groups, told by the one walk
 * that tells a replaced instance (`eachReplacedInstance`):
 * - `same`: the instance `stored` holds at its place, which a write updates, with that stored
 *   instance, in the shape `document` holds it in;
 * - `replaced`: one put in place of another instance of a field of several field groups, with
 *   every instance it holds, which a write creates in place of the stored one;
 * any other is one `stored` holds nothing at the place of (a row or an instance the write adds),
 * which a write creates. `stored` is lined up with `document` first, as a save lines it up.
 * - `known`: every instance `document` holds where the definitions place a field holding field
 *   groups (`placedInstances`). An instance a judging walk reaches that is not known (one in a
 *   container given as JSON text, which that walk opens and this one does not, or in any shape the
 *   definitions do not place) has no standing told here, and is judged strictly on purpose, by its
 *   create rules and its update rules both: leave it so, so no rule is skipped.
 */
export function instancesAgainstStored(
  document: Record<string, unknown>,
  stored: Record<string, unknown>,
  definitions: ShapeDefinitions
): {
  same: WeakMap<object, Record<string, unknown>>;
  replaced: WeakSet<object>;
  known: WeakSet<object>;
} {
  const same = new WeakMap<object, Record<string, unknown>>();
  const replaced = new WeakSet<object>();
  const known = new WeakSet<object>();
  placedInstances(document, { definitions, path: [] }, known);
  const lined = inShapeOf(stored, document, { definitions, path: [] });
  eachReplacedInstance(document, lined, {
    definitions,
    visit: place => everyRecordIn(instanceHeld(place.value), replaced),
    same: place => {
      const value = instanceHeld(place.value);
      const other = instanceHeld(place.other);
      if (isRecord(value) && isRecord(other)) same.set(value, other);
    },
  });
  return { same, replaced, known };
}

/**
 * Each field-group instance `stored` holds that `document` takes away at its place: a field holding
 * one instance that `document` clears, or that holds another instance of a field of several field
 * groups there (`eachReplacedInstance`, the walk that tells a replaced instance). Each is given
 * with the record of `document` that holds the field (`within`) and its key there; `stored` is
 * lined up with `document` first, and each instance taken away (`other`) is of that lined copy,
 * which is given back too.
 */
export function instancesTakenAway(
  document: Record<string, unknown>,
  stored: Record<string, unknown>,
  definitions: ShapeDefinitions
): {
  stored: Record<string, unknown>;
  taken: readonly ReplacedPlace[];
} {
  const lined = inShapeOf(stored, document, { definitions, path: [] });
  const taken: ReplacedPlace[] = [];
  eachReplacedInstance(document, lined, {
    definitions,
    visit: place => taken.push(place),
    cleared: place => taken.push(place),
  });
  return { stored: isRecord(lined) ? lined : stored, taken };
}

/**
 * Add to `into` each instance `value` holds at `where`, at any depth, where the definitions place a
 * field holding field groups (`groupAt`): through named groups, repeaters' rows and instances, as
 * every walk here goes. A value given as text is not walked into.
 */
function placedInstances(
  value: unknown,
  where: ShapePlace,
  into: WeakSet<object>
): void {
  if (Array.isArray(value)) {
    for (const item of value) placedInstances(item, where, into);
    return;
  }
  if (!isRecord(value)) return;
  const group = groupAt(where, value);
  if (group !== undefined) into.add(value);
  for (const key of Object.keys(value)) {
    const name = unescapedKey(key);
    placedInstances(
      value[key],
      group === undefined
        ? { ...where, path: [...where.path, name] }
        : { ...where, owner: group, path: [name] },
      into
    );
  }
}

/** Add `value`, where it is a record, and every record it holds at any depth, to `into`. */
function everyRecordIn(value: unknown, into: WeakSet<object>): void {
  if (Array.isArray(value)) {
    for (const item of value) everyRecordIn(item, into);
    return;
  }
  if (!isRecord(value)) return;
  into.add(value);
  for (const key of Object.keys(value)) everyRecordIn(value[key], into);
}

/**
 * Whether `a` and `b` hold containers of another kind at one place, at any depth: a list in one
 * where the other holds a record. Told before a value counts as none (`isRefusal` takes an absent
 * value and `null` alike), so a container changed into another whose values are all empty is
 * still a change. Where either holds no container, there is nothing to tell here.
 */
function containerKindChanged(a: unknown, b: unknown): boolean {
  // A list keyed by its rows' ids (`keyedFromList`) is a list still.
  const kindOf = (value: unknown) =>
    Array.isArray(value) || (isRecord(value) && keyedFromList.has(value))
      ? "list"
      : isRecord(value)
        ? "record"
        : undefined;
  const kind = kindOf(a);
  const other = kindOf(b);
  if (kind === undefined || other === undefined) return false;
  if (kind !== other) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.some(
      (item, index) => index < b.length && containerKindChanged(item, b[index])
    );
  }
  // A list kept as a list beside one keyed by ids is told apart too, though no current keying
  // makes the two sides differ so.
  if (!isRecord(a) || !isRecord(b)) return true;
  return Object.keys(a).some(
    key => hasOwn(b, key) && containerKindChanged(a[key], b[key])
  );
}

/**
 * Every path at or above a list whose rows moved, or gained or lost a row (`listsReordered`): a
 * container the rules deny whole, at such a path, may have its rows neither reordered, added nor
 * removed, an empty one among them. Built once, so each denied path is one lookup rather than a
 * scan of every such list.
 */
function reorderedAndAbove(reordered: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const list of reordered) {
    out.add(list);
    for (let at = 0; at < list.length; at += 1) {
      if (list[at] === "." || list[at] === "[") out.add(list.slice(0, at));
    }
  }
  return out;
}

/**
 * Whether one denied leaf is a change the pending change makes.
 *
 * The caller's own edit, a value the rules let them send, is dropped back to
 * live, not refused. Any other denied leaf is the pending change's, so it is
 * judged as the pending change has it: where the caller's group replaced the
 * pending change's, the promoted document holds the live value the field gate
 * kept there, and comparing that with live would hide the pending edit.
 */
function isRefusal(
  input: PromotionAccessInput,
  leaf: string,
  credited: Record<string, unknown> | undefined
): boolean {
  if (isStoreBookkeeping(leaf, input.authoredFieldNames)) return false;
  if (pathExists(credited, leaf)) return false;
  const promoted = input.pending ?? input.before;
  const live = input.live;
  // A leaf the promoted document lacks and live holds no value at (`undefined` and `null` alike)
  // changes nothing: removing a row or an instance takes only the values it holds.
  return !sameStoredValue(
    valueAt(promoted, leaf) ?? null,
    valueAt(live, leaf) ?? null
  );
}

/**
 * `value` with each list whose rows carry ids turned into a record of its rows, keyed `#<id>`
 * (a row without one `~<index>`, a repeated id's later rows `#<id>~<n>`), at every depth, so a
 * path names a row by its id in every document alike. Two things decide a list's keys, the same
 * way for every document judged:
 * - whether it is keyed at all, by `live`'s list where live holds rows there: a list stored without
 *   ids pairs by place (`pairRowsById`), so a held copy given ids since still names live's rows by
 *   place. Elsewhere by the list's own rows; a list whose rows carry no ids stays a list;
 * - each row's key, from `source`, the document the rules ran over: a rule can strip a row's own
 *   `id` field from `value`, and the row is still the one it was.
 * An object's own key starting as a row key or an escape does (`authoredKey`) is escaped, so a
 * keyed list and an object holding such keys never read alike.
 */
function keyedByRowId(value: unknown, source: unknown, live: unknown): unknown {
  if (Array.isArray(value)) {
    return keyedList(
      value,
      Array.isArray(source) ? source : value,
      Array.isArray(live) ? live : undefined
    );
  }
  if (!isRecord(value)) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    assign(
      out,
      authoredKey(key),
      keyedByRowId(
        value[key],
        isRecord(source) ? source[key] : undefined,
        isRecord(live) ? live[key] : undefined
      )
    );
  }
  return out;
}

/** {@link keyedByRowId} for one list: `rows` is the list in `source`, `liveRows` in live. */
function keyedList(
  value: readonly unknown[],
  rows: readonly unknown[],
  liveRows: readonly unknown[] | undefined
): unknown {
  const decides = liveRows?.length ? liveRows : rows;
  if (!decides.some(row => rowId(row) !== undefined)) {
    return value.map((row, index) =>
      keyedByRowId(row, rows[index], liveRows?.[index])
    );
  }
  const keys = rowKeys(rows);
  const liveAt = rowIndexByKey(liveRows ?? []);
  const out: Record<string, unknown> = {};
  value.forEach((row, index) => {
    const key = keys[index] ?? `~${String(index)}`;
    const at = liveAt.get(key);
    const liveRow = at === undefined ? undefined : liveRows?.[at];
    assign(out, key, keyedByRowId(row, rows[index], liveRow));
  });
  keyedFromList.add(out);
  return out;
}

/**
 * The records {@link keyedList} built from lists, so a list keyed by its rows' ids is still told
 * from a record by its kind (`containerKindChanged`). Only records made here, never one a caller
 * holds.
 */
const keyedFromList = new WeakSet<object>();

/** Each row's key in a keyed list (`rowKey`), by its id and occurrence; a row without one `~<index>`. */
function rowKeys(rows: readonly unknown[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((row, index) => {
    const id = rowId(row);
    if (id === undefined) return `~${String(index)}`;
    const nth = (seen.get(id) ?? 0) + 1;
    seen.set(id, nth);
    return rowKey(id, nth);
  });
}

/**
 * The index of each row by its key (`rowKeys`), a row without an id by `~<index>`: built once a
 * list, so pairing rows is linear, and every traversal of a keyed list pairs its rows alike.
 */
function rowIndexByKey(rows: readonly unknown[]): Map<string, number> {
  return new Map(rowKeys(rows).map((key, index) => [key, index]));
}

/**
 * An object's own key as a keyed document holds it: one starting with `#` or `~`, which a row key
 * starts with, or `%`, which an escape does, has that first character escaped (`%23`, `%7E`, `%25`).
 */
function authoredKey(key: string): string {
  return /^[#~%]/.test(key) ? `%${hex(key, 2)}${key.slice(1)}` : key;
}

/** {@link authoredKey} undone. */
function unescapedKey(step: string): string {
  return /^%[0-9A-F]{2}/.test(step)
    ? String.fromCharCode(parseInt(step.slice(1, 3), 16)) + step.slice(3)
    : step;
}

/**
 * `value` with the one instance of each field holding one of several field groups given the stored
 * instance's id where it is sent without one, of the same field group: the save stores it as that
 * instance (`matchedStored`), so the judge, the document a publish writes and a save's own rule
 * pass all pair it so too. At every depth the definitions name such a field (`oneOfSeveral`): on
 * the document, in a named group, in a repeater's rows and in a field group's instance, each place
 * told as {@link inShapeOf} tells it. A list's rows are paired with `live`'s by id, or by place in a
 * list stored without ids, a row of another kind than the stored one under its id given an id of
 * its own first (`rowsUnderOwnIds`). A copy where anything changes.
 */
function instancesNamedAsLive(
  value: unknown,
  live: unknown,
  definitions: ShapeDefinitions,
  where: ShapePlace = { definitions, path: [] },
  /** Only a list's rows are named (`rowsUnderOwnIds`), a field's one instance left as it is. */
  rowsOnly = false
): unknown {
  if (Array.isArray(value)) {
    if (!Array.isArray(live)) return value;
    const rows = definitions.judgesInstances
      ? rowsUnderOwnIds(value, live, { ...where, definitions })
      : value;
    const liveAt = rowPairing(rows, live);
    let out: unknown[] = rows;
    rows.forEach((row, index) => {
      const at = liveAt(index);
      if (at === undefined) return;
      const named = instancesNamedAsLive(
        row,
        live[at],
        definitions,
        where,
        rowsOnly
      );
      if (named === row) return;
      if (out === value) out = [...value];
      out[index] = named;
    });
    return out;
  }
  if (!isRecord(value) || !isRecord(live)) return value;
  // What an instance of another kind holds is none of what the live one does.
  if (!sameKindAt({ ...where, definitions }, value, live)) return value;
  const group = groupAt({ ...where, definitions }, value, live);
  let out = value;
  for (const key of Object.keys(value)) {
    const at: ShapePlace =
      group === undefined
        ? { ...where, path: [...where.path, key] }
        : { ...where, owner: group, path: [key] };
    const named = instancesNamedAsLive(
      rowsOnly
        ? value[key]
        : oneNamedAsLive(value[key], live[key], definitions, at),
      live[key],
      definitions,
      at,
      rowsOnly
    );
    if (named === value[key]) continue;
    if (out === value) out = { ...value };
    out[key] = named;
  }
  return out;
}

/**
 * `document` with each row of a list of field-group instances, at every depth, under an id that
 * names it apart from `stored`'s row of another kind (`rowsUnderOwnIds`). Every pass that pairs
 * rows by id is given its documents after this one step, a save's against the live document and a
 * waiting change's too, so none has to tell two kinds under one id itself.
 */
export function namedApart(
  document: Record<string, unknown>,
  stored: Record<string, unknown>,
  definitions: ShapeDefinitions
): Record<string, unknown> {
  if (!definitions.judgesInstances) return document;
  const place = { definitions, path: [] };
  return instancesNamedAsLive(
    document,
    inShapeOf(stored, document, place),
    definitions,
    place,
    true
  ) as Record<string, unknown>;
}

/** How many ids of its own a row of another kind is tried under before its save is refused. */
const OWN_IDS_TRIED = 8;

/** Refuse a save whose row at `path` is sent under another row's id and can be given none. */
function refuseNoOwnId(path: string, id: string): never {
  throw NextlyError.validation({
    errors: [
      {
        path: `${path}.id`,
        code: "ROW_ID_REPEATED",
        message: `'${path}' is sent under the id '${id}', which names an entry of another kind. Leave its id out and one is given.`,
      },
    ],
  });
}

/**
 * `rows`, a list of field-group instances at `where`, each under an id that names it: a row sent
 * under the id of a stored one of another kind is not that row but a new one, as an instance in a
 * table of its own is told by its field group and id together. It takes an id of its own, derived
 * from the one it was sent under and its kind (`idForKind`), so a change held, saved again and
 * published names one row, and the stored row keeps its id, the values and the text of every
 * language kept by it. Any other list, and a list with no such row, is given back as it is. An id
 * a stored row of another kind has, another row is sent under or another was given is never given
 * (`ownIdsOf`): the next derived from it is, and the save is refused where none of the first
 * {@link OWN_IDS_TRIED} is free. Two rows sent under one id are given one, as they were sent.
 */
function rowsUnderOwnIds(
  rows: unknown[],
  stored: readonly unknown[],
  where: ShapePlace
): unknown[] {
  const { definitions, owner, path } = where;
  // A field's one instance given in a list of one is no row: it is told by its field.
  if (!definitions.holdsGroups(owner, path)) return rows;
  if (definitions.oneOfSeveral(owner, path)) return rows;
  const storedUnder = new Map<string, unknown[]>();
  for (const row of stored) {
    const id = rowId(row);
    if (id === undefined) continue;
    const under = storedUnder.get(id);
    if (under === undefined) storedUnder.set(id, [row]);
    else under.push(row);
  }
  if (storedUnder.size === 0) return rows;
  const ownIds = ownIdsOf(rows, storedUnder, where);
  if (ownIds.size === 0) return rows;
  return rows.map(row => {
    const own = ownIds.get(sentUnder(row, where));
    return own === undefined || !isRecord(row) ? row : { ...row, id: own };
  });
}

/** What a row is sent under: its id and its kind; nothing for one without an id. */
function sentUnder(row: unknown, where: ShapePlace): string | undefined {
  const id = rowId(row);
  return id === undefined
    ? undefined
    : JSON.stringify([id, groupAt(where, row) ?? readFieldGroupType(row)]);
}

/**
 * The id each row of {@link rowsUnderOwnIds} that takes one is given, by what it is sent under
 * (`sentUnder`). Told in the order of that, never of the list, so the same rows sent in another
 * order are given the same ids. None is an id another row is sent under or was given here.
 */
function ownIdsOf(
  rows: readonly unknown[],
  storedUnder: ReadonlyMap<string, readonly unknown[]>,
  where: ShapePlace
): Map<string | undefined, string> {
  const sent = new Set(rows.map(rowId));
  const given = new Set<string>();
  const ownIds = new Map<string | undefined, string>();
  /** Whether the stored rows under `at` are of `row`'s kind; undefined where there are none. */
  const storedAt = (at: string, row: unknown) =>
    storedUnder.get(at)?.some(held => sameKindAt(where, row, held));
  const bySent = new Map<string, { row: unknown; id: string; index: number }>();
  for (const [index, row] of rows.entries()) {
    const id = rowId(row);
    const key = sentUnder(row, where);
    if (id === undefined || key === undefined || storedAt(id, row)) continue;
    bySent.set(key, { row, id, index });
  }
  const inOrder = [...bySent].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [key, { row, id, index }] of inOrder) {
    // The id it is sent under is a row's of another kind, or no stored row's.
    const isAnothers = storedAt(id, row) === false;
    const taken = (at: string) =>
      sent.has(at) || given.has(at) || storedAt(at, row) === false;
    const own = firstOwnId(
      id,
      groupAt(where, row) ?? readFieldGroupType(row) ?? "",
      taken
    );
    if (own === undefined && isAnothers) {
      refuseNoOwnId(`${where.path.join(".")}[${String(index)}]`, id);
    }
    // One whose sent id is free keeps it, unless an earlier save stored it under its own.
    if (own === undefined || (!isAnothers && !storedAt(own, row))) {
      continue;
    }
    given.add(own);
    ownIds.set(key, own);
  }
  return ownIds;
}

/**
 * The first of the ids derived in turn from `id` and `kind` that is not `taken`; none where each
 * of the first {@link OWN_IDS_TRIED} is.
 */
function firstOwnId(
  id: string,
  kind: string,
  taken: (at: string) => boolean
): string | undefined {
  let own = id;
  for (let tried = 0; tried < OWN_IDS_TRIED; tried += 1) {
    own = idForKind(own, kind);
    if (!taken(own)) return own;
  }
  return undefined;
}

/**
 * `sent`, a field's value at `at`, with its one instance given the stored one's id where the field
 * holds one of several field groups and the instance comes without an id; otherwise as it is.
 */
function oneNamedAsLive(
  sent: unknown,
  held: unknown,
  definitions: ShapeDefinitions,
  at: ShapePlace
): unknown {
  if (!definitions.oneOfSeveral(at.owner, at.path)) return sent;
  const place = { ...at, definitions };
  const one = unnamedOne(sent, place);
  const id = one && storedIdOfKind(held, groupAt(place, one), place);
  return one === undefined || id === undefined ? sent : [{ ...one, id }];
}

/** The instance of a list of one sent without an id, of a field group its field offers; none otherwise. */
function unnamedOne(
  sent: unknown,
  at: ShapePlace
): Record<string, unknown> | undefined {
  if (!Array.isArray(sent) || sent.length !== 1) return undefined;
  const [one] = sent as unknown[];
  return isRecord(one) &&
    rowId(one) === undefined &&
    groupAt(at, one) !== undefined
    ? one
    : undefined;
}

/** The id of the stored instance, the first of `held`, where it is of the field group `kind`. */
function storedIdOfKind(
  held: unknown,
  kind: string | undefined,
  at: ShapePlace
): string | undefined {
  const [stored] = Array.isArray(held) ? (held as unknown[]) : [];
  return isRecord(stored) && groupAt(at, stored) === kind
    ? rowId(stored)
    : undefined;
}

/**
 * A row's key in a keyed list: `#` and its id escaped so that no `.`, `[`, `]`, `#`, `~` or `%`
 * of the id reads as a step of a path, a repeat or an escape, nor a lone surrogate as text (no
 * escaper here throws), and, for the id's second and later rows, `~<n>`.
 */
function rowKey(id: string, nth: number): string {
  const escaped = id
    .replace(/[%#~.[\]]/g, char => `%${hex(char, 2)}`)
    .replace(LONE_SURROGATE, char => `%u${hex(char, 4)}`);
  return nth > 1 ? `#${escaped}~${String(nth)}` : `#${escaped}`;
}

/** A code unit that is half of a pair with no other half: never encoded or decoded as text. */
const LONE_SURROGATE =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** A code unit as `width` upper-case hex digits. */
const hex = (char: string, width: number) =>
  char.charCodeAt(0).toString(16).toUpperCase().padStart(width, "0");

/**
 * Each list's rows by their keys (`rowIndexByKey`), built once a list however many refusals ask:
 * one lookup per refusal rather than a scan of the list.
 */
function rowIndexesOnce(): (rows: readonly unknown[]) => Map<string, number> {
  const built = new WeakMap<readonly unknown[], Map<string, number>>();
  return rows => {
    let indexes = built.get(rows);
    if (indexes === undefined) {
      indexes = rowIndexByKey(rows);
      built.set(rows, indexes);
    }
    return indexes;
  };
}

/**
 * Record in `reordered`, by its keyed path (`keyedByRowId`), each list whose rows sit in another
 * order in `live` and `other`, or which one of them holds a row more or less than the other, at
 * every depth.
 */
function listsReordered(
  live: unknown,
  other: unknown,
  path: string,
  reordered: Set<string>
): void {
  if (Array.isArray(live) && Array.isArray(other)) {
    listReordered(live, other, path, reordered);
    return;
  }
  if (!isRecord(live) || !isRecord(other)) return;
  for (const key of Object.keys(live)) {
    const step = authoredKey(key);
    listsReordered(
      live[key],
      other[key],
      path ? `${path}.${step}` : step,
      reordered
    );
  }
}

/** {@link listsReordered} for one list, then the rows in it, by id or, without ids, by place. */
function listReordered(
  live: readonly unknown[],
  other: readonly unknown[],
  path: string,
  reordered: Set<string>
): void {
  // A row added or removed changes the list as a moved one does, wherever it sits: an empty one
  // holds no value a leaf could name, so it is told here, at the front, the middle or the end.
  if (live.length !== other.length) reordered.add(path);
  // Rows without ids anywhere are told by place, and a list inside one is walked there.
  if (!live.some(row => rowId(row) !== undefined)) {
    live.forEach((row, index) =>
      listsReordered(row, other[index], `${path}[${String(index)}]`, reordered)
    );
    return;
  }
  // A row with an id that sits at another index in `other`, or not at all, moved or went: against
  // the other rows with ids or across rows without one (an empty slot among them), and keying
  // hides both. Told by index, through one lookup of `other`, never by ids joined into one text.
  const otherAt = rowIndexByKey(other);
  const keys = rowKeys(live);
  const moved = keys.some(
    (key, index) => key.startsWith("#") && otherAt.get(key) !== index
  );
  if (moved) reordered.add(path);
  // Every row by the key `keyedByRowId` gives it: a repeated id's rows in order, and a row without
  // an id (`~<index>`) by its place, since a list inside it is keyed too and its order hidden alike.
  keys.forEach((key, index) => {
    const at = otherAt.get(key);
    if (at === undefined) return;
    listsReordered(live[index], other[at], `${path}.${key}`, reordered);
  });
}

/**
 * A keyed path (`keyedByRowId`) as the place it names, `lines[1].secret`, in the first of
 * `documents` that holds each row it names; a row none holds keeps its key.
 */
function placedPath(
  path: string,
  documents: readonly unknown[],
  indexesOf: (rows: readonly unknown[]) => Map<string, number>
): string {
  let out = "";
  let at: unknown[] = [...documents];
  for (const step of pathSteps(path)) {
    // A list's place (`[0]`), where a list stored without ids stays a list in the keyed document.
    if (step.startsWith("[")) {
      const index = Number(step.slice(1, -1));
      out += step;
      at = at.map(list => (Array.isArray(list) ? list[index] : undefined));
      continue;
    }
    if (step.startsWith("#") || step.startsWith("~")) {
      // A row key names the same row in a list as `rowKeys` keyed it there: by id and occurrence,
      // or, without an id, by place.
      const found = at.map(list =>
        Array.isArray(list) ? (indexesOf(list).get(step) ?? -1) : -1
      );
      const where = found.findIndex(i => i >= 0);
      out += where >= 0 ? `[${String(found[where])}]` : `.${step}`;
      at = at.map((list, n) =>
        Array.isArray(list) && found[n] >= 0 ? list[found[n]] : undefined
      );
      continue;
    }
    const key = unescapedKey(step);
    out += out ? `.${key}` : key;
    at = at.map(node => (isRecord(node) ? node[key] : undefined));
  }
  return out;
}

/**
 * A keyed path's steps: each key or row key, and each place in a list (`[0]`) as a step of its own,
 * as `outer[0].rows.#a.secret` holds both.
 */
function pathSteps(path: string): string[] {
  return path.split(".").flatMap(part => {
    const places = /^(.*?)((?:\[\d+\])+)$/.exec(part);
    if (places === null) return [part];
    const [, head, tail] = places;
    return [...(head ? [head] : []), ...(tail.match(/\[\d+\]/g) ?? [])];
  });
}

/**
 * Add to `denied` every path the pending change is denied on its own, except one the document
 * the publish writes allows (`allowedAsProduced`).
 */
async function addPendingDenials(
  input: PromotionAccessInput,
  permittedPending: Record<string, unknown>,
  persisted: Record<string, unknown>,
  denied: Set<string>
): Promise<void> {
  for (const path of deniedPaths(input.pending, permittedPending, "")) {
    if (denied.has(path)) continue;
    // A pending value the row already holds changes nothing, so no refusal can come of it, and
    // judging it again would cost a pass of the rules over the whole document for nothing.
    const unchanged = sameStoredValue(
      valueAt(input.pending, path),
      valueAt(input.live, path)
    );
    if (!unchanged && (await allowedAsProduced(input, persisted, path))) {
      continue;
    }
    denied.add(path);
  }
}

/**
 * Whether a path the pending change is denied on its own is allowed by the document the publish
 * produces, holding the pending value there.
 *
 * A rule reads the document's other fields. Judged on the pending change alone, a value is judged
 * against the draft's siblings, and a publish that sets a sibling the rule reads (a `kind` the rule
 * asks for) is refused though the document it writes allows the value. So such a value is judged
 * once more, on the document the publish writes (`persisted`: every value the rules deny already
 * back at live, so a sibling the rule reads is the one that persists) with the pending value put at
 * its path. Only a plain value is
 * judged so: a container, a value inside a list, a value whose containers the produced document
 * lacks, or a path through a name an object inherits, stays denied, as before. A pending change can
 * add or delete inside a container in ways the produced document does not show, so those keep the
 * pending change's own judgment.
 */
async function allowedAsProduced(
  input: PromotionAccessInput,
  persisted: Record<string, unknown>,
  path: string
): Promise<boolean> {
  const value = valueAt(input.pending, path);
  // A value inside a list (a path through a row, by place or by id) keeps its own judgment.
  if (
    path.includes("[") ||
    path.includes("#") ||
    path.includes("~") ||
    path.split(".").some(step => step.startsWith("%")) ||
    isRecord(value) ||
    Array.isArray(value)
  ) {
    return false;
  }
  // A component's field rules are chosen by its type, so a value whose component the publish
  // replaces with another type would be judged by the other type's rules, or by none.
  if (!sameComponentsAlong(input, persisted, path)) return false;
  const produced = detachData(persisted);
  if (!putOwnPath(produced, path, detachData(value))) return false;
  const judged = detachData(produced);
  await input.applyRules(judged);
  return !deniedPaths(produced, judged, "").some(
    denied => denied === path || path.startsWith(`${denied}.`)
  );
}

/**
 * Whether every container on the way to `path` is the same component (or none) in the pending
 * change and in the document the publish writes, each told by its field (`groupAt`).
 */
function sameComponentsAlong(
  input: Pick<PromotionAccessInput, "pending" | "definitions">,
  persisted: Record<string, unknown>,
  path: string
): boolean {
  const steps = path.split(".");
  let where: ShapePlace = { definitions: input.definitions, path: [] };
  for (let depth = 1; depth < steps.length; depth++) {
    const prefix = steps.slice(0, depth).join(".");
    where = { ...where, path: [...where.path, unescapedKey(steps[depth - 1])] };
    const held = valueAt(input.pending, prefix);
    if (!sameKindAt(where, held, valueAt(persisted, prefix))) return false;
    const group = groupAt(where, held);
    if (group !== undefined) where = { ...where, owner: group, path: [] };
  }
  return true;
}

/**
 * Put `value` at a dotted path of named fields, through containers the document holds as its OWN
 * plain records only; false, writing nothing, where one is missing or the path names
 * `__proto__`, so nothing can reach an inherited object.
 */
function putOwnPath(
  root: Record<string, unknown>,
  path: string,
  value: unknown
): boolean {
  const steps = path.split(".");
  if (steps.includes("__proto__")) return false;
  let current: Record<string, unknown> = root;
  for (const step of steps.slice(0, -1)) {
    const next = hasOwn(current, step) ? current[step] : undefined;
    if (!isRecord(next)) return false;
    current = next;
  }
  assign(current, steps[steps.length - 1], value);
  return true;
}

/** Refuse the promotion, naming every field at fault, in a stable order. */
function refuse(input: PromotionAccessInput, refusals: string[]): never {
  const fields = [...new Set(refusals)].sort();
  throw NextlyError.validation({
    errors: fields.map(path => ({
      path,
      code: "FORBIDDEN",
      message:
        "The pending change edits this field and you do not have permission to write it, so it cannot be published. The change is kept.",
    })),
    logContext: {
      cause: "promote-denied-field",
      slug: input.slug,
      locale: input.locale ?? null,
      fields,
    },
  });
}

/**
 * The document to write: everything allowed as the promotion intends it, and
 * everything denied exactly as the row already holds it.
 *
 * Rebuilt by walking the four in step rather than by patching paths into a
 * copy, so each container is reassembled from its own children and no path has
 * to be parsed back into a position it names.
 */
function restoreDenied(
  before: unknown,
  permitted: unknown,
  live: unknown,
  permittedLive: unknown,
  settled?: WeakSet<object>,
  /** Where each list this writes records the places of the stored rows it puts back. */
  putBack?: RowsPutBack,
  /**
   * The instances of `before` put in place of a field's live one (`eachReplacedInstance`): each is
   * new, so it pairs with nothing live holds, and a value the rules deny in it is left out rather
   * than taken from the instance it replaces.
   */
  fresh?: WeakSet<object>
): unknown {
  if (Array.isArray(before)) {
    return restoreArray(
      before,
      permitted,
      live,
      permittedLive,
      settled,
      putBack,
      fresh
    );
  }
  if (!isRecord(before)) return before;
  // The rules removed this whole level, so the row keeps what it has.
  if (!isRecord(permitted)) return asStored(live);
  return restoreRecord(
    before,
    permitted,
    recordOrUndefined(live),
    recordOrUndefined(permittedLive),
    settled,
    putBack,
    fresh
  );
}

/**
 * The places, in each list a restoration writes, of the stored rows it put back
 * (`keepDeniedLiveOnlyRows`): every other row of that list is the update's own, in the update's
 * order, which is how {@link storedProvenance} tells the two apart without asking ids.
 */
type RowsPutBack = WeakMap<readonly unknown[], Set<number>>;

function restoreArray(
  before: unknown[],
  permitted: unknown,
  live: unknown,
  permittedLive: unknown,
  settled?: WeakSet<object>,
  putBack?: RowsPutBack,
  fresh?: WeakSet<object>
): unknown {
  // The rules removed the whole list, so the row keeps what it has.
  if (!Array.isArray(permitted)) return asStored(live);
  // Paired by row identity, not by position: a list that is merely reordered
  // pairs each row with whatever row now sits at its index, and a denied value
  // taken from there is written onto a row it never belonged to — the
  // protected value of one row landing on another.
  const rows = Array.isArray(live) ? live : [];
  const pairing = rowPairing(before, rows);
  const paired = new Set<number>();
  const out = before.map((row, index) => {
    // A row put in place of a live one of another kind (`fresh`) is not that row: it pairs with
    // none, and the live one is a row this document drops.
    const isNew = isRecord(row) && fresh?.has(row) === true;
    const at = isNew ? undefined : pairing(index);
    if (at !== undefined) paired.add(at);
    if (isRecord(row) && settled?.has(row)) return row;
    return restoreDenied(
      row,
      permitted[index],
      at === undefined ? undefined : rows[at],
      at === undefined ? undefined : itemAt(permittedLive, at),
      settled,
      putBack,
      fresh
    );
  });
  keepDeniedLiveOnlyRows(out, rows, paired, permittedLive, putBack);
  return out;
}

/**
 * A row the list holds that this document drops, put back at its own place
 * when it holds a value the caller may not change: the list is written whole,
 * so dropping it would delete that value. A row holding none is a deletion the
 * caller may make.
 */
function keepDeniedLiveOnlyRows(
  out: unknown[],
  rows: readonly unknown[],
  paired: ReadonlySet<number>,
  permittedLive: unknown,
  putBack?: RowsPutBack
): void {
  const places = new Set<number>();
  for (const [index, row] of rows.entries()) {
    if (paired.has(index)) continue;
    if (!removedAValue(row, itemAt(permittedLive, index))) continue;
    // Put back at ascending places, so each later one lands after every place recorded before it,
    // and none recorded moves.
    const at = Math.min(index, out.length);
    out.splice(at, 0, asStored(row));
    places.add(at);
  }
  if (places.size > 0) putBack?.set(out, places);
}

/**
 * Where each row of `from` sits in `to`, by {@link pairRowsById} with `to` as the stored side: by
 * its own id alone, so a row without one, or with an id `to` does not carry, sits nowhere and is a
 * new row; only a `to` with no ids at all pairs by place. Derived from the one pairing, for a
 * caller walking `from`.
 */
export function rowPairing(
  from: readonly unknown[],
  to: readonly unknown[],
  /**
   * A row's identity: its own `id` ({@link rowId}) unless the caller pairs
   * rows by another rule, as a restore pairs a list's rows by the key their
   * translations are stored under.
   */
  keyOf: RowKey = rowId
): (index: number) => number | undefined {
  return storedIndexOf(pairRowsById(to, from, keyOf));
}

/**
 * `value` with each field that holds one of several field groups in the shape `like` holds it in:
 * a read gives the one instance in a list, and the form sends the instance itself. Every comparison
 * here goes by key and by row, so in two shapes the same instance would read as one taken out and
 * another added. Only a value that names its field group is one; every other is left as it is.
 */
function inShapeOf(value: unknown, like: unknown, where: ShapePlace): unknown {
  // A container the store keeps as JSON text (SQLite's shape) is read as the value it holds where
  // the other side holds one, so both are compared as the same container; what goes back is the
  // text as it is stored (`asStored`).
  const held = textHolding(value, like);
  const given = Array.isArray(held) === Array.isArray(like);
  const shaped = given ? held : inOtherShape(held, like, where);
  const lined =
    Array.isArray(shaped) && Array.isArray(like)
      ? rowsInShapeOf(shaped, like, where)
      : isRecord(shaped) && isRecord(like)
        ? fieldsInShapeOf(shaped, like, where)
        : shaped;
  if (lined !== value && typeof lined === "object" && lined !== null) {
    storedAs.set(lined, value);
  }
  return lined;
}

/**
 * The value JSON text `value` holds, where it is text holding a record or a list and `like` is one
 * too; `value` itself otherwise.
 */
function textHolding(value: unknown, like: unknown): unknown {
  if (typeof value !== "string" || typeof like !== "object" || like === null) {
    return value;
  }
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" && parsed !== null ? parsed : value;
  } catch {
    return value;
  }
}

/**
 * What each value {@link inShapeOf} lined up was before: the shapes are lined up only to be
 * compared, and a value the rules deny goes back as it is stored. Without the definitions here,
 * an object that names a field group could be a JSON value's, where a list of one is not the object.
 */
const storedAs = new WeakMap<object, unknown>();

/** `value` as it was before it was lined up, or as it is. */
function asStored(value: unknown): unknown {
  return typeof value === "object" && value !== null && storedAs.has(value)
    ? storedAs.get(value)
    : value;
}

/**
 * Where a value sits, for the definitions to say whether its field offers several field groups and
 * which field group an instance of it is: the field group whose instance holds it (none for the
 * document's own fields) and the field's name through the plain groups and repeaters around it,
 * rows left out. The definitions are required, so no walk tells an instance by its shape alone.
 */
interface ShapePlace {
  readonly definitions: ShapeDefinitions;
  readonly owner?: string;
  readonly path: readonly string[];
}

/**
 * What the definitions say of the field at `path` of the field group `owner`, or of the document
 * where there is none: the field's name through the plain groups and repeaters around it.
 */
export interface ShapeDefinitions {
  /**
   * Whether any field group declares an access rule, so its instances are judged one by one: only
   * then is a row of another kind given an id of its own ({@link rowsUnderOwnIds}).
   */
  readonly judgesInstances: boolean;
  /** Whether the field offers several field groups and holds one. */
  readonly oneOfSeveral: (
    owner: string | undefined,
    path: readonly string[]
  ) => boolean;
  /**
   * Whether the field holds field groups at all. Only in such a field is a value that names a field
   * group an instance of it, whose fields are that group's; inside a JSON value it is JSON.
   */
  readonly holdsGroups: (
    owner: string | undefined,
    path: readonly string[]
  ) => boolean;
  /**
   * The field group of the instance `value` the field holds, as a live write judges it
   * (`fieldGroupOfInstance`): the group the field declares, or for a field that offers several,
   * the one of those the instance is; none where the field holds no field groups. Every walk here tells an instance, and what
   * its fields are, by this answer alone ({@link groupAt}).
   */
  readonly groupOf: (
    owner: string | undefined,
    path: readonly string[],
    value: unknown
  ) => string | undefined;
}

/**
 * The field group of the instance at `where`: the first of `values` the definitions name one for
 * (`groupOf`), the one answer to what an instance is.
 */
function groupAt(where: ShapePlace, ...values: unknown[]): string | undefined {
  for (const value of values) {
    const group = where.definitions.groupOf(where.owner, where.path, value);
    if (group !== undefined) return group;
  }
  return undefined;
}

/**
 * Whether the value `sent` at `where` is of the kind of the one `stored` there, so it may hold
 * what is kept of it: the same field group, where the definitions name one for either
 * (`groupAt`). Where they name none for both, an instance of a kind its field does not offer is of
 * the kind it names: one sent naming none is the stored one, which a read gives without anything
 * it holds. Where the field holds no field groups (the document itself, a plain group, a
 * repeater's row) there is no kind to tell, and a type key a value holds there says nothing.
 */
function sameKindAt(
  where: ShapePlace,
  sent: unknown,
  stored: unknown
): boolean {
  if (!where.definitions.holdsGroups(where.owner, where.path)) return true;
  const group = groupAt(where, sent);
  const storedGroup = groupAt(where, stored);
  if (group !== undefined || storedGroup !== undefined) {
    return group === storedGroup;
  }
  const named = readFieldGroupType(sent);
  return named === undefined || named === readFieldGroupType(stored);
}

/** One instance out of its list, or in one, where `like` holds it so; anything else as it is. */
function inOtherShape(
  value: unknown,
  like: unknown,
  where: ShapePlace
): unknown {
  if (!where.definitions.oneOfSeveral(where.owner, where.path)) return value;
  if (Array.isArray(value)) {
    const [one] = value as unknown[];
    return value.length === 1 && isRecord(like) && isInstance(one, where)
      ? one
      : value;
  }
  return Array.isArray(like) && like.length === 1 && isInstance(value, where)
    ? [value]
    : value;
}

function rowsInShapeOf(
  rows: readonly unknown[],
  like: readonly unknown[],
  where: ShapePlace
): unknown[] {
  // `rows`, the value being lined up, is taken as the stored side: for live, and for the row a save
  // replaces, it is, as the save pairs them, so a list stored without ids pairs by place whatever
  // ids `like` has since been given. For the pending change and a caller's payload, both held or
  // sent, the pairing only chooses which row's shape each of their rows is lined up to.
  const likeAt = new Map(pairRowsById(rows, like).kept);
  return rows.map((row, index) => {
    const at = likeAt.get(index);
    return at === undefined ? row : inShapeOf(row, like[at], where);
  });
}

function fieldsInShapeOf(
  value: Record<string, unknown>,
  like: Record<string, unknown>,
  where: ShapePlace
): Record<string, unknown> {
  // Inside an instance, its fields are its field group's, as the definitions name it (`groupAt`):
  // the field's declared one decides, and a JSON value's object that names one is the JSON's own.
  const group = groupAt(where, value, like);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const held = value[key];
    const at: ShapePlace =
      group === undefined
        ? { ...where, path: [...where.path, key] }
        : { ...where, owner: group, path: [key] };
    assign(out, key, hasOwn(like, key) ? inShapeOf(held, like[key], at) : held);
  }
  return out;
}

/** Whether `value` is an instance of a field group its field at `where` holds (`groupAt`). */
const isInstance = (value: unknown, where: ShapePlace): boolean =>
  isRecord(value) && groupAt(where, value) !== undefined;

/**
 * The row as an update leaves it: its stored values, with every change the
 * writer is allowed to make laid over them.
 *
 * Only PERMITTED changes are laid over, because a denied one never reaches the
 * row. The shape of `stored` is kept, so a caller can still read this
 * alongside the row key by key and row by row, with one addition: a key the
 * update adds to a record is laid over too, since a rule reading a sibling
 * must see the sibling the update writes.
 */
function overlay(
  stored: unknown,
  permitted: unknown,
  /**
   * The update as sent, before the rules ran: `permitted` row for row, with the ids a rule may
   * strip (a repeater's own protected `id` field) still on its rows. Rows are paired by these, as
   * the restoration pairs them. Omitted, by `permitted`'s own.
   */
  sent: unknown = permitted,
  /** The rows of `sent` put in place of a stored one of another kind, laid over none. */
  fresh?: WeakSet<object>
): unknown {
  if (permitted === undefined) return stored;
  if (Array.isArray(stored)) {
    if (!Array.isArray(permitted)) return stored;
    // Each stored row with the update row naming it, if any, by the update as sent: the stored
    // list is the one paired against, so a row sent without an id is new and is laid over no
    // stored row, and a row whose id the rules stripped is still laid over its own.
    const ids =
      Array.isArray(sent) && sent.length === permitted.length
        ? sent
        : permitted;
    const sentOf = new Map(pairRowsById(stored, ids).kept);
    return stored.map((row, index) => {
      const at = sentOf.get(index);
      const by = at === undefined ? undefined : ids[at];
      return at === undefined || (isRecord(by) && fresh?.has(by) === true)
        ? row
        : overlay(row, permitted[at], by, fresh);
    });
  }
  if (!isRecord(stored)) return isRecord(permitted) ? stored : permitted;
  if (!isRecord(permitted)) return stored;
  return overlayRecord(
    stored,
    permitted,
    isRecord(sent) ? sent : permitted,
    fresh
  );
}

/** {@link overlay} for one record: its own keys, then the ones the update adds. */
function overlayRecord(
  stored: Record<string, unknown>,
  permitted: Record<string, unknown>,
  sent: Record<string, unknown> = permitted,
  fresh?: WeakSet<object>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(stored)) {
    assign(
      out,
      key,
      hasOwn(permitted, key)
        ? overlay(stored[key], permitted[key], sent[key], fresh)
        : stored[key]
    );
  }
  for (const key of Object.keys(permitted)) {
    if (!hasOwn(stored, key)) assign(out, key, permitted[key]);
  }
  return out;
}

function restoreRecord(
  before: Record<string, unknown>,
  permitted: Record<string, unknown>,
  live: Record<string, unknown> | undefined,
  permittedLive: Record<string, unknown> | undefined,
  settled?: WeakSet<object>,
  putBack?: RowsPutBack,
  fresh?: WeakSet<object>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(before)) {
    if (hasOwn(permitted, key)) {
      // A new instance in place of the live one pairs with nothing live holds.
      const held = before[key];
      const isNew = isRecord(held) && fresh?.has(held) === true;
      assign(
        out,
        key,
        restoreDenied(
          held,
          permitted[key],
          isNew ? undefined : live?.[key],
          isNew ? undefined : permittedLive?.[key],
          settled,
          putBack,
          fresh
        )
      );
    } else if (live && hasOwn(live, key)) {
      // Denied: the row keeps what it has.
      assign(out, key, asStored(live[key]));
    }
  }
  keepDeniedLiveOnlyKeys(out, before, live, permittedLive);
  return out;
}

/**
 * A key the row holds that this document drops. Allowed, that is a deletion the
 * promotion is entitled to make; denied, it is one the caller may not, so the
 * value stays. Denied counts anywhere inside it too: a branch holding a value
 * the caller may not change cannot be dropped without deleting that value.
 * Anything the pending change was deleting has already been refused, so what
 * reaches here is the caller's own.
 */
function keepDeniedLiveOnlyKeys(
  out: Record<string, unknown>,
  before: Record<string, unknown>,
  live: Record<string, unknown> | undefined,
  permittedLive: Record<string, unknown> | undefined
): void {
  if (!live) return;
  for (const key of Object.keys(live)) {
    if (hasOwn(before, key)) continue;
    if (!holdsDenied(live[key], permittedLive, key)) continue;
    assign(out, key, asStored(live[key]));
  }
}

/**
 * Whether the rules removed `value`, the live value at `key`, or anything
 * inside it: what judging live left at `key` is not the value itself.
 */
function holdsDenied(
  value: unknown,
  permittedLive: Record<string, unknown> | undefined,
  key: string
): boolean {
  const judged =
    permittedLive && hasOwn(permittedLive, key)
      ? permittedLive[key]
      : undefined;
  return removedAValue(value, judged);
}

/**
 * Whether judging `value` removed something it holds: an empty field (`null`
 * or absent) is no value to protect, so a rule removing one removes nothing.
 */
function removedAValue(value: unknown, judged: unknown): boolean {
  return !sameStoredValue(withoutEmpty(value), withoutEmpty(judged));
}

/** `value` with its empty fields left out, at any depth; an instant is a value, kept as it is. */
export function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (!isRecord(value) || value instanceof Date) return value;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    const held = withoutEmpty(value[key]);
    if (held !== null && held !== undefined) assign(out, key, held);
  }
  return out;
}

function recordOrUndefined(
  value: unknown
): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function itemAt(value: unknown, index: number): unknown {
  return Array.isArray(value) ? value[index] : undefined;
}

/**
 * Every path the rules removed, at any depth.
 *
 * A field rule can sit on a child of a group, a repeater row or a component,
 * and the removal there leaves the container in place: comparing only the top
 * level reports nothing denied and lets the forbidden nested edit through.
 */
function deniedPaths(
  before: unknown,
  after: unknown,
  prefix: string
): string[] {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return [prefix];
    return before.flatMap((row, index) =>
      deniedPaths(row, after[index], `${prefix}[${index}]`)
    );
  }
  if (!isRecord(before)) return [];
  if (!isRecord(after)) return [prefix];
  const out: string[] = [];
  for (const key of Object.keys(before)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (!hasOwn(after, key)) {
      out.push(path);
      continue;
    }
    out.push(...deniedPaths(before[key], after[key], path));
  }
  return out;
}

/**
 * Columns the store keeps for itself, which no field rule governs and which
 * differ between a pending change and the row by construction: the snapshot was
 * taken at a different moment, so its timestamps were always going to disagree.
 *
 * They matter here because a denied CONTAINER is enumerated to its leaves, and
 * a component or repeater row carries its own identity and timestamps
 * alongside the author's values. Counted as content, a denied component would
 * refuse every publish, since `updated_at` never matches.
 *
 * Matched on the last segment, so a row at any depth is covered, and in both
 * spellings because a snapshot travels through a case conversion that the live
 * row does not.
 */
const STORE_BOOKKEEPING: ReadonlySet<string> = new Set([
  "id",
  "createdAt",
  "created_at",
  "updatedAt",
  "updated_at",
  "firstPublishedAt",
  "first_published_at",
  "_status",
  "_locale",
]);

function isStoreBookkeeping(
  path: string,
  authored: ReadonlySet<string> | undefined
): boolean {
  const segments = path.split(/\.|\[\d+\]/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (last === undefined || !STORE_BOOKKEEPING.has(last)) return false;
  // The schema has the final word. A field the config declares is content
  // whatever it is called, and skipping it would let an edit to it be
  // published by someone the rules deny.
  return !authored?.has(last);
}

/**
 * Every value-bearing path under one path, so each is judged on its own
 * provenance. A scalar is its own leaf, and so is an empty container, which
 * still carries the fact that it is empty.
 */
function leafPaths(value: unknown, prefix: string): string[] {
  if (Array.isArray(value)) {
    if (value.length === 0) return [prefix];
    return value.flatMap((row, index) => leafPaths(row, `${prefix}[${index}]`));
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return [prefix];
    return keys.flatMap(key =>
      leafPaths(value[key], prefix ? `${prefix}.${key}` : key)
    );
  }
  return [prefix];
}

/**
 * Whether two stored values are the same value, across the representations the
 * two sides arrive in.
 *
 * A pending change is JSON, so a timestamp reaches here as the ISO string it
 * was serialised to, while the live row comes back from the driver as a `Date`.
 * Compared as they are, every date-bearing field the publisher may not write
 * reads as an edit and refuses a publish that touches nothing. Of text, number,
 * boolean, JSON, group and date, only the date arrives in two representations.
 */
function sameStoredValue(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(asComparable(a), asComparable(b));
}

/** A value in one representation: instants as their ISO string, at any depth. */
function asComparable(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(asComparable);
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      assign(out, key, asComparable(value[key]));
    }
    return out;
  }
  return value;
}

/**
 * Whether a document carries this path at all.
 *
 * Presence, not truthiness: a caller who sent `null` to clear a field supplied
 * it, and their own input is theirs to lose.
 */
function pathExists(
  root: Record<string, unknown> | undefined,
  path: string
): boolean {
  if (!root) return false;
  let current: unknown = root;
  for (const step of path.split(/\.|\[(\d+)\]/).filter(Boolean)) {
    if (Array.isArray(current) && /^\d+$/.test(step)) {
      const next = current[Number(step)];
      if (next === undefined) return false;
      current = next;
      continue;
    }
    if (!isRecord(current)) return false;
    if (!hasOwn(current, step)) return false;
    current = current[step];
  }
  return true;
}

/** Read a dotted/bracketed path the way {@link deniedPaths} writes one. */
function valueAt(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const step of path.split(/\.|\[(\d+)\]/).filter(Boolean)) {
    if (Array.isArray(current) && /^\d+$/.test(step)) {
      current = current[Number(step)];
      continue;
    }
    if (!isRecord(current)) return undefined;
    current = current[step];
  }
  return current;
}

function hasOwn(record: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * A PLAIN record, and the distinction is load-bearing.
 *
 * A `Date` is an object with no enumerable keys of its own, so a walk that
 * treats every object as a container rebuilds one as `{}`, and the driver
 * refuses that with `value.getTime is not a function`: a publish carrying a
 * date would fail outright. The same is true of anything else the store
 * round-trips as a value rather than a shape, a `Buffer` or a `RegExp` among
 * them. Only an object made from `{}` or from a null prototype carries
 * children worth descending into.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

/**
 * Assign a key that may be `__proto__`.
 *
 * A plain `out[key] = value` for an own `"__proto__"` key calls the inherited
 * prototype setter instead of creating a property: the authored key is lost
 * from the JSON that gets stored, and the object it names becomes the
 * accumulator's prototype. `canonical-json.ts` documents the same hazard.
 */
function assign(
  out: Record<string, unknown>,
  key: string,
  value: unknown
): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * The issues a promotion is refused with, whether its judge returns them (the
 * schema's) or throws them (a field rule's, from
 * {@link resolvePromotedDocument}, since a publish must not go on past a
 * forbidden field). For a check that reports the refusal rather than making
 * it: the thrown refusal's own issues are read back, not restated.
 */
export async function refusalIssues(
  judge: () => Promise<ValidationIssue[]>
): Promise<ValidationIssue[]> {
  try {
    return await judge();
  } catch (error) {
    const data = NextlyError.is(error) ? error.publicData : undefined;
    if (
      NextlyError.isCode(error, "VALIDATION_ERROR") &&
      data !== undefined &&
      "errors" in data
    ) {
      return data.errors;
    }
    throw error;
  }
}
