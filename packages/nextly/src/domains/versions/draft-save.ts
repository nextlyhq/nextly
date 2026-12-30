/**
 * Holding a save as the working draft, and keeping it in the history.
 *
 * A save that names no status on a published document does not change what is
 * live: it is stored as the document's working draft, one row per document and
 * language that every later save rewrites. On its own that row keeps only the
 * newest save, credited to whoever saved last. So the same step also records
 * the save as a durable version, numbered, retried and retained like every
 * other version, and credited to the person who made it.
 *
 * Both steps live here, behind one function, so no write path can hold a draft
 * without recording it. The version mirrors the draft row it was saved into:
 * the same language key and the same snapshot. A write path that stores
 * several drafts in one save (one per part of a document) calls this once per
 * draft, and each part's save becomes that part's version.
 *
 * @module domains/versions/draft-save
 */

import type { FieldConfig } from "../../collections/fields/types";
import { getService } from "../../di";
import type { SystemColumnEntity } from "../../lib/system-columns";
import { isDecimalField, sameDecimal } from "../../shared/lib/decimal-text";
import type { ShapeDefinitions } from "../../shared/lib/denied-change";
import { anyFieldGroupHasAccessRule } from "../../shared/lib/field-level-registry";
import { fieldsOfRow } from "../field-groups/decimals-by-value";
import { fieldGroupOfInstance } from "../field-groups/field-group-instances";
import { holdsOneOfSeveral } from "../field-groups/one-instance";
import { componentRowContentEntries } from "../field-groups/storage/component-row-content";
import { isFieldGroupFieldType } from "../field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../field-groups/storage/field-group-type-key";

import { NO_PART, type ChangedParts } from "./changed-parts";
import type { VersionsDbApi } from "./db-api";
import { draftSlotParts } from "./part-drafts";
import { resolveComponentSchemas } from "./restore-version";
import { sourcesHeld, type FieldSources } from "./restored-from";
import { documentSystemKeys } from "./snapshot-system-keys";
import type { VersionCaptureService } from "./version-capture-service";
import { VersionsRepository, type VersionRef } from "./versions-repository";

/** One held save. */
export interface DraftSaveInput {
  ref: VersionRef;
  /** The working draft's language key: null for a document with no languages. */
  locale: string | null;
  /**
   * The language the save's version is recorded under, when it is not the
   * draft's key. A document without languages keys its draft under none, yet
   * a snapshot carrying a component was read in the default language, and
   * every other save of it is recorded under that; its draft's version is
   * recorded the same way, so a comparison pairs them. Absent: the draft's key.
   */
  versionLocale?: string | null;
  /** The working draft after this save, as it is stored. */
  snapshot: Record<string, unknown>;
  /**
   * What this save replaces: the previous working draft, or the live document
   * on the first held save. A save whose content equals it records no version.
   */
  replaces: Record<string, unknown>;
  /** Who saved, or null when the write carried no person. */
  createdBy: string | null;
  /** The version this save restored, when it is a restore. */
  sourceVersionNo?: number | null;
  /** The fields named as restored, and their versions; see `restored-from`. */
  restoredFrom?: FieldSources;
  /**
   * The parts this save wrote, which its version records: the language it
   * held values in and whether it held shared ones (`partsWritten`), or the
   * shared part alone for a document kept as one part.
   */
  changedParts: ChangedParts;
  /**
   * Durable versions kept for the document, from its versions config; `false`
   * or omitted leaves history unbounded, as for every capture.
   */
  maxPerDoc?: number | false;
  /**
   * Stores the working draft in place of the one-row write, on the same
   * handle: under per-language storage a held save keeps a shared draft and a
   * language's draft (`part-drafts`) rather than one row of the whole
   * document. The version below is recorded from `snapshot` either way. Each
   * draft row it stores records the part it holds (`draftSlotParts`).
   */
  storeWorkingDraft?: (repo: VersionsRepository) => Promise<void>;
  /**
   * The handle the working draft is read and stored through, when it is not `tx`: a view of the
   * same transaction whose reads answer what is stored now (`lockingReads`), for a save that
   * accumulated onto the draft as it stands now. The row it rewrites is then read as it stands too:
   * whether there is one, and the revision the rewrite advances. Read from the transaction's first
   * snapshot at REPEATABLE READ, a draft another writer saved since would be rewritten with its
   * revision unmoved. The version is recorded on `tx` either way. Absent: `tx`.
   */
  workingDraftOn?: VersionsDbApi;
}

/** The version a held save recorded, or null when it changed nothing. */
export interface DraftSaveResult {
  versionNo: number | null;
}

/** The language a held save's version is recorded under. */
function versionLocaleOf(input: DraftSaveInput): string | null {
  return input.versionLocale === undefined ? input.locale : input.versionLocale;
}

/**
 * The name a version carries that keeps what a restore set aside: the content
 * a restore replaced, so history reads it as the undo point it is rather
 * than an ordinary save.
 */
export const BEFORE_RESTORE_LABEL = "Before restore";

/**
 * Store the working draft and record the save as a version, inside `tx`.
 *
 * The version's snapshot leaves out `status`. A held draft is built on the live
 * document, so its snapshot carries the live status, which says nothing about
 * the save. The version row's own `status` (`draft`) is what the version is,
 * and a restore of a snapshot that names no status cannot publish or unpublish
 * anything: on a published document it is held as a draft, like any save.
 */
export async function storeDraftSave(
  tx: VersionsDbApi,
  capture: VersionCaptureService,
  input: DraftSaveInput
): Promise<DraftSaveResult> {
  const repo = new VersionsRepository(input.workingDraftOn ?? tx);
  if (input.storeWorkingDraft) {
    await input.storeWorkingDraft(repo);
  } else {
    await repo.upsertWorkingDraft({
      ref: input.ref,
      locale: input.locale,
      snapshot: input.snapshot,
      createdBy: input.createdBy,
      // The one draft of the slot records the part that slot holds.
      parts: draftSlotParts(input.locale),
    });
  }
  const isRestore = typeof input.sourceVersionNo === "number";
  // A save that changes nothing captures no version, a restore included. A
  // restore's version is one retention keeps whatever the cap, so a repeated
  // restore of what the draft holds would otherwise keep a row each time. It
  // still leaves its trace: the save's event records every restore, naming its
  // version, with or without a version of its own (`recordSaveEvent`).
  if (await holdsSameContent(tx, input.ref, input.snapshot, input.replaces)) {
    return { versionNo: null };
  }

  // A restore held as a draft replaces the working draft, not the live row, so
  // what it replaces is the undo point: recorded first, under the name every
  // restore's undo point carries, so it takes the number just below the
  // restore's own, which retention keeps. No retention runs here; the restore's
  // capture below trims once, with that protection in place.
  if (isRestore) {
    await capture.capture(tx, {
      ref: input.ref,
      status: "draft",
      snapshot: withoutStatus(input.replaces),
      createdBy: input.createdBy,
      locale: versionLocaleOf(input),
      // What the draft held before the restore, which this version writes
      // nowhere: it changes no part.
      changedParts: NO_PART,
      label: BEFORE_RESTORE_LABEL,
      // A held draft exists only under the Draft/Published lifecycle.
      lifecycle: true,
    });
  }

  const recorded = withoutStatus(input.snapshot);
  const fieldSources = input.restoredFrom
    ? await sourcesHeld(tx, input.ref, input.restoredFrom, recorded)
    : undefined;
  const { versionNo } = await capture.capture(tx, {
    ref: input.ref,
    status: "draft",
    snapshot: recorded,
    createdBy: input.createdBy,
    locale: versionLocaleOf(input),
    sourceVersionNo: input.sourceVersionNo ?? null,
    fieldSources: fieldSources ?? null,
    changedParts: input.changedParts,
    maxPerDoc: input.maxPerDoc,
    lifecycle: true,
  });
  return { versionNo };
}

/** A snapshot without the live status a held draft is built on. */
function withoutStatus(
  snapshot: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(snapshot).filter(([key]) => key !== "status")
  );
}

/**
 * Whether two document snapshots hold the same content: equal in every key an
 * editor writes, whatever their framework keys (id, timestamps, author, status)
 * say. A save moves `updatedAt` every time, so comparing whole snapshots would
 * call every save a change.
 *
 * A component instance (a nested row that names its component type) is a row of
 * its own, and a save rewrites its timestamps too, so those are left out of
 * it as well. A plain group has no framework columns: a key there is content.
 *
 * Key order does not matter. Values are compared as the JSON they are stored
 * as, because one side is usually read back from the database (a date as its
 * string) and the other built in memory (a date as a Date).
 */
export function sameContent(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  /** The kind of document compared: its framework keys differ by kind. */
  entity: SystemColumnEntity = "collection"
): boolean {
  const ignored = documentSystemKeys(entity);
  return (
    canonicalJson(contentOf(a, ignored)) ===
    canonicalJson(contentOf(b, ignored))
  );
}

/**
 * Whether two snapshots of the document `ref` names hold the same content ({@link sameContent}),
 * where the schema says two ways of writing a value are one:
 *
 * - a decimal in a field group, compared by the number it writes: read as `"1.250000"` and sent
 *   back as `1.25`, a value has not changed;
 * - the one instance a field offering several field groups holds, in the list a read gives it in
 *   or by itself. Anywhere else, a JSON value among them, an object and a list of one differ.
 *
 * The definitions are read only where the two differ in nothing but such spellings, so a save that
 * changes anything else, as nearly every one does, reads nothing more.
 */
export async function holdsSameContent(
  tx: VersionsDbApi,
  ref: VersionRef,
  a: Record<string, unknown>,
  b: Record<string, unknown>
): Promise<boolean> {
  const entity = ref.scopeKind === "single" ? "single" : "collection";
  if (sameContent(a, b, entity)) return true;
  const ignored = documentSystemKeys(entity);
  const spellings = spelledOtherwise(
    contentOf(a, ignored),
    contentOf(b, ignored)
  );
  if (spellings === null) return false;
  const groups = new Map<string, Promise<readonly FieldConfig[]>>();
  const fieldsOf = (group: string | undefined) => {
    const key = group ?? "";
    let fields = groups.get(key);
    if (fields === undefined) {
      fields =
        group === undefined
          ? documentFields(tx, ref)
          : fieldsOfGroup(tx, group);
      groups.set(key, fields);
    }
    return fields;
  };
  for (const spelling of spellings) {
    // Each object it was read inside as a field group's instance must be held by a field that holds
    // field groups, and be of the field group it was read as, as the write judges it
    // (`fieldGroupOfInstance`): inside a JSON value, one that names a field group is the JSON's, and
    // a type an instance names that its field does not decide is not what its fields are.
    for (const place of spelling.within) {
      const holder = fieldAt(await fieldsOf(place.owner), place.path);
      if (
        holder === undefined ||
        !isFieldGroupFieldType(holder.type) ||
        fieldGroupOfInstance(holder, place.instance) !== place.group
      ) {
        return false;
      }
    }
    const field = fieldAt(await fieldsOf(spelling.owner), spelling.path);
    const alike =
      spelling.kind === "decimal"
        ? // A text that happens to be digits has changed with any character of it.
          isDecimalField(field)
        : holdsOneOfSeveral(field);
    if (!alike) return false;
  }
  return true;
}

/** Where a value sits: the field group whose instance holds it, or none, and the field's name. */
interface Place {
  /** The field group whose instance holds the field, or none for the document's own fields. */
  readonly owner: string | undefined;
  /** The field's name, through the plain groups and repeaters around it, rows left out. */
  readonly path: readonly string[];
}

/** Two ways of writing one value, for the schema to confirm. */
interface Spelling extends Place {
  readonly kind: "decimal" | "instance";
  /**
   * The fields holding each object it was read inside as a field group's instance, outermost
   * first: the schema confirms each holds field groups, and holds that object as `group`'s.
   */
  readonly within: readonly Within[];
}

/** A field an object was read inside as the instance of `group`. */
interface Within extends Place {
  readonly instance: Record<string, unknown>;
  readonly group: string;
}

/**
 * Where two copies of a document differ only in how values are written: a decimal directly in a
 * field group's instance written another way, or an instance given in a list of one on one side
 * and by itself on the other. Null where anything else differs, which is every save that changes
 * something.
 */
function spelledOtherwise(a: unknown, b: unknown): readonly Spelling[] | null {
  const found: Spelling[] = [];
  // The type an object names only proposes where to look: the schema confirms each instance's
  // field group below (`fieldGroupOfInstance`), and a spelling it does not confirm is a change.
  const instanceIn = (value: unknown): Record<string, unknown> | undefined => {
    const held = Array.isArray(value) && value.length === 1 ? value[0] : value;
    return isRecord(held) && readFieldGroupType(held) !== undefined
      ? held
      : undefined;
  };
  const same = (
    one: unknown,
    other: unknown,
    owner: string | undefined,
    path: readonly string[],
    within: readonly Within[]
  ): boolean => {
    if (Array.isArray(one) !== Array.isArray(other)) {
      const [left, right] = [instanceIn(one), instanceIn(other)];
      if (left === undefined || right === undefined) return false;
      found.push({ kind: "instance", owner, path, within });
      return same(left, right, owner, path, within);
    }
    if (Array.isArray(one) && Array.isArray(other)) {
      return (
        one.length === other.length &&
        one.every((item, index) =>
          same(item, other[index], owner, path, within)
        )
      );
    }
    if (isRecord(one) && isRecord(other)) {
      const left = new Map(componentRowContentEntries(one));
      const right = new Map(componentRowContentEntries(other));
      const group = readFieldGroupType(one);
      // Read as that group's instance, for the schema to confirm its field holds field groups.
      const inside =
        group === undefined
          ? within
          : [...within, { owner, path, instance: one, group }];
      return [...new Set([...left.keys(), ...right.keys()])].every(name =>
        same(
          left.get(name),
          right.get(name),
          group ?? owner,
          group === undefined ? [...path, name] : [name],
          inside
        )
      );
    }
    if (JSON.stringify(one) === JSON.stringify(other)) return true;
    if (owner === undefined || path.length !== 1 || !sameDecimal(one, other)) {
      return false;
    }
    found.push({ kind: "decimal", owner, path, within });
    return true;
  };
  return same(a, b, undefined, [], []) ? found : null;
}

/** A plain object, and not a date, which is compared as the text it is stored as. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    !(value instanceof Date)
  );
}

/** The field `path` names among `fields`, through plain groups and repeaters, or none. */
function fieldAt(
  fields: readonly FieldConfig[],
  path: readonly string[]
): FieldConfig | undefined {
  let level = fieldsOfRow(fields);
  for (const [index, name] of path.entries()) {
    const field = level.find(each => each.name === name);
    if (field === undefined || index === path.length - 1) return field;
    const inner = (field as { fields?: unknown }).fields;
    if (isFieldGroupFieldType(field.type) || !Array.isArray(inner)) {
      return undefined;
    }
    level = fieldsOfRow(inner as FieldConfig[]);
  }
  return undefined;
}

/**
 * What the definitions say of the field at `path` of the field group `owner`, or of the document
 * where there is none: whether it offers several field groups and holds one, and whether it holds
 * field groups at all. For the rules of a publish, which line up the one instance's two shapes only
 * in the first, and read a value naming a field group as its instance only in the second.
 */
export function shapeDefinitionsIn(
  fields: readonly FieldConfig[],
  groupFields: (slug: string) => readonly FieldConfig[] | undefined
): ShapeDefinitions {
  const at = (owner: string | undefined, path: readonly string[]) =>
    fieldAt(owner === undefined ? fields : (groupFields(owner) ?? []), path);
  return {
    judgesInstances: (["read", "create", "update"] as const).some(
      anyFieldGroupHasAccessRule
    ),
    oneOfSeveral: (owner, path) => holdsOneOfSeveral(at(owner, path)),
    holdsGroups: (owner, path) => {
      const field = at(owner, path);
      return field !== undefined && isFieldGroupFieldType(field.type);
    },
    groupOf: (owner, path, value) => {
      const field = at(owner, path);
      return field !== undefined && isFieldGroupFieldType(field.type)
        ? fieldGroupOfInstance(field, value)
        : undefined;
    },
  };
}

/** The fields of the document `ref` names, read on the save's connection. */
async function documentFields(
  tx: VersionsDbApi,
  ref: VersionRef
): Promise<readonly FieldConfig[]> {
  const executor = (tx as { getDrizzle?: () => unknown }).getDrizzle?.();
  const record =
    ref.scopeKind === "single"
      ? await getService("singleRegistryService").getSingleBySlug(
          ref.scopeSlug,
          executor
        )
      : ref.scopeKind === "collection"
        ? await getService("collectionRegistryService").getCollectionBySlug(
            ref.scopeSlug,
            executor
          )
        : null;
  return ((record as { fields?: unknown[] } | null)?.fields ??
    []) as FieldConfig[];
}

/** The fields one field group's instance holds, read on the save's connection. */
async function fieldsOfGroup(
  tx: VersionsDbApi,
  slug: string
): Promise<readonly FieldConfig[]> {
  const executor = (tx as { getDrizzle?: () => unknown }).getDrizzle?.();
  const schemas = await resolveComponentSchemas(
    [{ name: slug, type: "fieldGroup", component: slug }] as never,
    executor
  );
  const schema = schemas.get(slug);
  return schema === undefined || schema.resolved === false
    ? []
    : fieldsOfRow(schema.fields);
}

function contentOf(
  document: Record<string, unknown>,
  ignored: ReadonlySet<string>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(document).filter(([key]) => !ignored.has(key))
  );
}

/**
 * JSON with object keys sorted at every depth, and component rows' timestamps
 * left out, so equal content is equal text.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          componentRowContentEntries(inner as Record<string, unknown>).sort(
            ([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)
          )
        )
      : inner
  );
}
