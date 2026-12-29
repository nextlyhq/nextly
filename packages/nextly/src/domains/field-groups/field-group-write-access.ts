/**
 * Field write rules on the field-group instances a write stores inline.
 *
 * An instance directly on a document is stored in its field group's own table
 * and judged by the save that writes it there. One inside a group, a repeater
 * row or another instance has no table: it is stored inline, in its
 * container's column, so no field-group save reaches it, and this judges it
 * instead, through the same walk the read passes use.
 *
 * @module domains/field-groups/field-group-write-access
 */

import { isFieldGroupField } from "../../collections/fields/guards";
import type { FieldConfig } from "../../collections/fields/types";
import {
  addressableFields,
  type AddressableField,
} from "../../shared/addressable-fields";
import {
  instancesAgainstStored,
  instancesTakenAway,
  isRecord,
  keepDeniedAtStored,
  namedApart,
  refuseIdlessBesideKept,
  rowId,
  rowPairing,
  type ShapeDefinitions,
  storedProvenance,
  type UnreadValues,
  withoutEmpty,
} from "../../shared/lib/denied-change";
import { detachData } from "../../shared/lib/detach";
import { applyFieldDefaults } from "../../shared/lib/field-defaults";
import {
  anyFieldGroupHasAccessRule,
  applyFieldReadAccess,
  applyFieldWriteAccess,
  callerAccessGrants,
  fieldWritesRefused,
  getFieldFunctions,
  hasFieldAccessRule,
  hidesInsideContainer,
  storedAtThisLevel,
  type EntityKind,
  type FieldFunctions,
  type FieldPlace,
} from "../../shared/lib/field-level-registry";
import { isJsonBacked } from "../../shared/lib/normalize-stored-value";
import {
  takePutBackFromPending,
  type PutBackFromLive,
} from "../../shared/lib/put-back-in-draft";
import { getFieldType } from "../schema/field-types/field-type-registry";
import { shapeDefinitionsIn } from "../versions/draft-save";
import { resolveComponentFieldMap } from "../versions/tag-component-types";

import {
  fieldGroupOfInstance,
  forEachFieldGroupInstance,
  type FieldGroupInstanceVisit,
  nameOf,
  rowsOf,
  subFieldsOf,
  type FieldGroupFieldsBySlug,
} from "./field-group-instances";
import {
  liveFieldGroupReadPass,
  lookupOncePerFieldGroup,
  type FieldGroupFieldsSource,
} from "./live-read-access";
import {
  instanceHeld,
  isAnother,
  isStoredOne,
  namesNoInstance,
} from "./one-instance";
import {
  instanceKey,
  oneInstanceKey,
  recordStoredKey,
  rowStanding,
} from "./row-standing";
import type { FieldGroupWriteAccess } from "./services/field-group-mutation-service";
import {
  asComponentReferenceList,
  shouldTreatAsJson,
} from "./services/field-group-utils";
import { extractFieldGroupReferences } from "./storage/field-group-field-type";
import { readFieldGroupType } from "./storage/field-group-type-key";

/**
 * An update's field rules, applied in place, with every value they deny
 * inside a container kept as the row holds it: the entity's own (`ownRules`)
 * and those of the field groups it stores inline.
 *
 * A group or repeater is written whole, so a denied child removed from the
 * update would otherwise be cleared from the row: `keepDeniedAtStored` puts
 * the stored value back, the one answer a promotion gives the same question.
 * `stored` is the row in the update's representation.
 */
/**
 * The field-group instances a save's own pass put back in place of a removal it refused
 * (`keepDeniedAtStoredOnUpdate`): judged against live before any held change is read, each is put
 * back as live holds it, so a held change holds it as it held it instead
 * (`keepDeniedFieldGroupsInDraft`), keeping what that change already edited in it.
 */
export interface InstancesPutBack {
  /** Those stored in their own tables, by id, at any depth. */
  readonly ids: ReadonlySet<string>;
  /**
   * Those held inline, by the path in the update of the field holding each, with whether that field
   * offers several field groups (where only an instance of the same kind and id is the same one).
   */
  readonly inline: ReadonlyMap<string, { readonly several: boolean }>;
}

export async function keepDeniedAtStoredOnUpdate(params: {
  data: Record<string, unknown>;
  stored: Record<string, unknown>;
  fields: readonly FieldConfig[];
  source: FieldGroupFieldsSource | undefined;
  access: FieldGroupWriteAccess;
  executor?: unknown;
  /**
   * The entity's own field rules on the document it is given, in place: run
   * first, so a group of the entity's that a rule removes whole is not walked
   * for the field groups inside it. Handed `entry`, else `stored`, as the
   * document the rules read the update over (`applyFieldWriteAccess`'s
   * `entry`), so a rule reading a field the update leaves alone reads the
   * value the entry holds there.
   */
  ownRules: (
    document: Record<string, unknown>,
    entry: Record<string, unknown>
  ) => Promise<void>;
  /**
   * The stored instances in each of the entity's languages, so a removal is
   * judged in every language it removes; `stored` is the write's own.
   */
  storedIn?: StoredFieldGroupsInLanguages;
  /** What the writer may not read of the document they save; see {@link unreadBy}. */
  unread?: UnreadOfSave;
  /**
   * The document the entity's own rules read the update over, where it is not `stored`: the
   * entry the save builds on, the held change over the live document where one is kept, since a
   * held save adds to that change and a publish puts it live.
   */
  entry?: Record<string, unknown>;
  /** See `keepDeniedAtStored`'s `idlessCopies`: `"keep"` for a restore or a field rewrite. */
  idlessCopies?: "refuse" | "keep";
}): Promise<{
  storedPaths: ReadonlySet<string>;
  storedValues: ReadonlyMap<string, unknown>;
  /**
   * The field-group instances this pass put back in place of a removal it refused: a held change
   * holds those as it held them (`keepDeniedFieldGroupsInDraft`).
   */
  putBack: InstancesPutBack;
}> {
  const ids = new Set<string>();
  const inline = new Map<string, { several: boolean }>();
  const putBack: InstancesPutBack = { ids, inline };
  if (params.access.overrideAccess) {
    return { storedPaths: new Set(), storedValues: new Map(), putBack };
  }
  // The update as sent: the create rules' guard judges the instances it sends.
  const asSent = { ...params.data };
  // The ids guards of the entity's own fields, asked once every stored instance is put back.
  const guards: IdGuard[] = [];
  // The field groups the entity reaches, read on the write's own connection at most once, for
  // every pass below that asks of them: those the read rules were judged by, where they were.
  let reached: Promise<FieldGroupFieldsBySlug> | undefined =
    params.unread && Promise.resolve(params.unread.fieldGroupFields);
  const reachedGroups = () =>
    (reached ??= resolveFieldGroupFields(
      params.fields,
      params.source,
      params.executor
    ));
  const { definitions, replacedAsNew } = await shapesOfSave(
    params,
    reachedGroups
  );
  // Before any pass pairs its rows with the stored ones. In place: the caller holds this object.
  Object.assign(
    params.data,
    namedApart(params.data, params.stored, definitions)
  );
  if (anyFieldGroupHasAccessRule("update")) {
    await keepProtectedOnUpdate(params, await reachedGroups(), {
      ids,
      inline,
      guards,
    });
  }
  await askWrittenGuards(params, asSent, guards);
  const { kept, permitted, restoredRows } = await keepDeniedAtStored({
    update: params.data,
    stored: params.stored,
    applyRules: async document => {
      await params.ownRules(document, params.entry ?? params.stored);
      await applyInlineFieldGroupWriteAccess({
        data: document,
        fields: params.fields,
        source: params.source,
        operation: "update",
        access: params.access,
        executor: params.executor,
        stored: params.stored,
      });
    },
    unread: params.unread,
    idlessCopies: params.idlessCopies,
    // What the definitions say of each field, a field group's own included, so a field's one
    // instance sent without its id is the stored one at any depth.
    definitions,
    // An inline instance put in place of the stored one is created, so nothing of the stored one
    // is kept in it, a value its create rules deny included, as an instance in its own table is
    // written. Told by every field group the entity reaches, where any field group has a rule.
    replacedAsNew,
  });
  // The paths that now hold the row's own value, for the whole-number rule
  // to leave to the row: the write is judged after this, and a legacy
  // stored fraction under a denied path is the row's own content, carried
  // by this restore, not a value this write produced. Told from what the
  // rules left of the caller's own update — no rule runs again, so a rule
  // reading a denied sibling answers as it answered for the restore.
  const { paths: storedPaths, values: storedValues } = storedProvenance(
    kept,
    permitted,
    restoredRows
  );
  // In place: the caller holds this object, and so may what it was handed to.
  for (const key of Object.keys(params.data)) delete params.data[key];
  Object.assign(params.data, kept);
  return { storedPaths, storedValues, putBack };
}

/** What {@link keepDeniedAtStoredOnUpdate} is asked, as the passes it runs take it. */
type SaveGateParams = Parameters<typeof keepDeniedAtStoredOnUpdate>[0];

/**
 * {@link keepDeniedAtStoredOnUpdate}'s pass where a field group declares an update rule: each
 * stored instance an update takes away that holds a value the writer may not change is put back,
 * those in their own tables (`ids`) and those held inline (`inline`), and each field's guard of
 * instances sent without ids is collected (`guards`), asked once every instance is put back.
 */
async function keepProtectedOnUpdate(
  params: SaveGateParams,
  fieldGroupFields: FieldGroupFieldsBySlug,
  into: {
    ids: Set<string>;
    inline: Map<string, { several: boolean }>;
    guards: IdGuard[];
  }
): Promise<void> {
  await keepProtectedStoredInstances({
    data: params.data,
    stored: params.stored,
    putBack: into.ids,
    fields: params.fields,
    fieldGroupFields,
    access: withGrants(params.access, params.executor),
    idlessCopies: params.idlessCopies,
    guardsOut: into.guards,
    translations: params.storedIn
      ? translationsOf(params.storedIn, params.fields, fieldGroupFields)
      : undefined,
  });
  await keepProtectedInlineInstances({
    data: params.data,
    stored: params.stored,
    fields: params.fields,
    fieldGroupFields,
    access: withGrants(params.access, params.executor),
    putBack: into.inline,
  });
}

/**
 * The create rules' guard of instances sent without ids (`refuseBlankedIdlessInstances`, on the
 * update as sent), then each field's id guard, asked of the fields the entity's own rules leave in
 * the document as it will be written, its stored instances put back, as `keepDeniedAtStored`
 * judges it: one they remove whole is not written, so nothing in it is refused, and the save and
 * each guard take one verdict.
 */
async function askWrittenGuards(
  params: SaveGateParams,
  asSent: Record<string, unknown>,
  guards: readonly IdGuard[]
): Promise<void> {
  const create =
    params.idlessCopies !== "keep" && anyFieldGroupHasAccessRule("create");
  if (!create && guards.length === 0) return;
  const left = detachData(params.data);
  await params.ownRules(left, params.entry ?? params.stored);
  const written = new Set(Object.keys(left));
  // The create rules' guard first, so a list both kinds of rule judge is named by it.
  if (create) {
    await refuseBlankedIdlessInstances({ ...params, data: asSent, written });
  }
  for (const guard of guards) guard(written);
}

/**
 * The definitions a save's walks tell each instance by (`shapeDefinitionsIn`), and those that tell
 * an instance put in place of a stored one (`replacedAsNew`): the field groups the entity reaches
 * are read where a field group declares a rule an update asks, where a value may be hidden from
 * the writer (`unread`), which is kept only in the instance it is hidden in, and where the update
 * sends an instance in a list of one without its id, inside a field group's own fields possibly.
 * Otherwise no rule can deny or hide a value inside an instance, and nothing is read.
 */
async function shapesOfSave(
  params: SaveGateParams,
  reachedGroups: () => Promise<FieldGroupFieldsBySlug>
): Promise<{
  definitions: ShapeDefinitions;
  replacedAsNew: ShapeDefinitions | undefined;
}> {
  const asksGroups = fieldGroupRulesAskStored();
  const reaches = reachesFieldGroup(params.fields);
  const tellsInstances =
    asksGroups ||
    params.unread !== undefined ||
    holdsUnnamedInstance(params.data);
  const groups: FieldGroupFieldsBySlug =
    tellsInstances && reaches ? await reachedGroups() : new Map();
  const definitions = shapeDefinitionsIn(params.fields, slug =>
    groups.get(slug)
  );
  return {
    definitions,
    replacedAsNew: asksGroups && reaches ? definitions : undefined,
  };
}

/**
 * Whether `value` holds, at any depth, a list of one whose instance names a field group and no id
 * (`namesNoInstance`): the only value `keepDeniedAtStored`'s definitions name as a stored instance.
 * It only decides whether the schema is read: the type is a hint here, and the schema, once read,
 * tells each instance (`fieldGroupOfInstance`).
 */
function holdsUnnamedInstance(value: unknown): boolean {
  if (Array.isArray(value)) {
    const [one] = value as unknown[];
    if (
      value.length === 1 &&
      typeof one === "object" &&
      one !== null &&
      readFieldGroupType(one) !== undefined &&
      namesNoInstance(one)
    ) {
      return true;
    }
    return value.some(holdsUnnamedInstance);
  }
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(holdsUnnamedInstance);
}

/**
 * Whether a save of this entity can carry a container back without what its
 * writer may not read there: some field inside one, or inside a field group
 * the entity reaches, declares a read rule. Asked before anything is read to
 * judge it, so an installation that hides nothing inside a container, and
 * trusted code, read nothing more.
 */
function mayHideInside(
  entity: { kind: EntityKind; slug: string },
  fields: readonly FieldConfig[],
  overrideAccess: boolean | undefined
): boolean {
  if (overrideAccess === true) return false;
  return (
    hidesInsideContainer(entity.kind, entity.slug) ||
    (anyFieldGroupHasAccessRule("read") && reachesFieldGroup(fields))
  );
}

/**
 * Whether the rules of a save of this entity are asked what it stores: some field of the entity's,
 * or of a field group it reaches, declares an update rule, or may hide a value inside a container
 * (`mayHideInside`). Asked before the stored document is read in the write's language, so an
 * installation with no such rule, and trusted code, read nothing more.
 */
export function judgesStoredValues(
  entity: { kind: EntityKind; slug: string },
  fields: readonly FieldConfig[],
  overrideAccess: boolean | undefined
): boolean {
  if (overrideAccess === true) return false;
  return (
    hasFieldAccessRule(entity.kind, entity.slug, "update") ||
    (fieldGroupRulesAskStored() && reachesFieldGroup(fields)) ||
    mayHideInside(entity, fields, overrideAccess)
  );
}

/**
 * Whether any field group declares a rule an update asks of what is stored: its update rules of
 * the instances it updates or removes, and its create rules of those it creates, which only the
 * stored document tells apart. Where one does, an update reads its field groups as stored.
 */
function fieldGroupRulesAskStored(): boolean {
  return (
    anyFieldGroupHasAccessRule("update") || anyFieldGroupHasAccessRule("create")
  );
}

/**
 * Whether an ordinary read serves this field's stored value opened: the
 * field-group storage classifier, joined with the read model's JSON-backed
 * set for the fields that set alone would miss (`chips`). A CONTRIBUTED type
 * is decided by its storage primitive alone — its `hasMany` option names
 * nothing about its storage, where a built-in relationship's does — so the
 * read model's `hasMany` branch is not asked of one, or a text-backed
 * contributed field would be parsed into an object no read serves.
 */
function servesOpenedJson(field: AddressableField): boolean {
  // The walk answers wider than a FieldConfig (a plugin's field, an
  // unvalidated one), so both classifiers are asked through what they read.
  const declared = field as {
    type?: unknown;
    hasMany?: unknown;
    repeatable?: unknown;
    relationTo?: unknown;
  };
  const type = typeof declared.type === "string" ? declared.type : "";
  const fieldConfig = field as unknown as FieldConfig;
  if (type !== "" && getFieldType(type) !== undefined) {
    return shouldTreatAsJson(fieldConfig);
  }
  return (
    isJsonBacked({
      type,
      hasMany: declared.hasMany === true,
      repeatable: declared.repeatable === true,
      relationTo: declared.relationTo,
    }) || shouldTreatAsJson(fieldConfig)
  );
}

/**
 * Builds the opener a save judges its read rules through: a walk over the
 * document against the schema, opening every value the schema stores as JSON
 * at the level its field declares, through groups, repeaters and the field
 * groups the entry reaches. What the fields' own records hold is judged as an
 * ordinary read serves it — including a field-group instance on SQLite, whose
 * JSON-backed columns arrive as text — and never by what a text happens to
 * parse as.
 */
/**
 * Test seam, and the one place the walk is built: the opener `unreadBy` hands
 * a save. Exported so a test can judge the document the rules are served
 * without booting a service.
 */
export function openStoredDocumentBuilder(
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug
): (document: Record<string, unknown>) => Record<string, unknown> {
  /** A field's stored text, as a read serves it: parsed where it parses. */
  const openJson = (value: string): unknown => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  };

  /**
   * The container descent is load-bearing on `isRecord`: a `Date` (or any
   * other object the store round-trips as a value rather than a shape) is no
   * record, so a descent never rebuilds one as `{}` — a Date has no
   * enumerable keys of its own.
   */

  /** The fields a container's row is judged by, where the schema knows one. */
  const childFieldsOf = (
    field: AddressableField,
    value: Record<string, unknown>
  ): readonly FieldConfig[] | undefined => {
    const declared = field as unknown as FieldConfig;
    if (isFieldGroupField(declared)) {
      // The field group the write judges the row by (`fieldGroupOfInstance`).
      const slug = fieldGroupOfInstance(declared, value);
      return slug === undefined ? undefined : fieldGroupFields.get(slug);
    }
    return subFieldsOf(declared);
  };

  const walkField = (field: AddressableField, value: unknown): unknown => {
    const declared = field as unknown as FieldConfig;
    let opened =
      servesOpenedJson(field) && typeof value === "string"
        ? openJson(value)
        : value;
    // A component many-to-many is read as the list it always is: a row still
    // carrying a legacy bare id reads as a one-element list, as an ordinary
    // read serves it.
    if (declared.type === "relationship" || declared.type === "upload") {
      opened = asComponentReferenceList(declared, opened);
    }
    if (Array.isArray(opened)) {
      return opened.map(row =>
        isRecord(row) ? walkLevel(childFieldsOf(field, row), row) : row
      );
    }
    if (isRecord(opened)) {
      return walkLevel(childFieldsOf(field, opened), opened);
    }
    return opened;
  };

  const walkLevel = (
    levelFields: readonly FieldConfig[] | undefined,
    value: Record<string, unknown>
  ): Record<string, unknown> => {
    const byName = new Map(
      addressableFields(levelFields ?? [], {
        descendInto: storedAtThisLevel,
      }).map(field => [
        nameOf(field as unknown as FieldConfig) as string,
        field,
      ])
    );
    const out: Record<string, unknown> = {};
    // Value-driven, so the store's own keys and anything the config no longer
    // names ride along as they are. Assigned per key through defineProperty:
    // a plain `out[key] = value` for a stored "__proto__" invokes the
    // inherited setter — the authored key is lost and the accumulator takes
    // that value as its prototype. The same assignment `denied-change` makes.
    for (const key of Object.keys(value)) {
      const field = byName.get(key);
      const walked =
        field === undefined ? value[key] : walkField(field, value[key]);
      Object.defineProperty(out, key, {
        value: walked,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  };

  return document => walkLevel(fields, document);
}

/**
 * {@link unreadBy}'s answer, with the field groups the entity reaches as they were read for it: the
 * save tells each instance by the same ones, so a hidden value is kept by the definitions it was
 * hidden by, and they are read once.
 */
export interface UnreadOfSave extends UnreadValues {
  readonly fieldGroupFields: FieldGroupFieldsBySlug;
}

/**
 * What a writer may not read of the document they save: `stored`, the document
 * as its editors are shown it, judged by the entity's own read rules and those
 * of the field groups it holds, as a read of it is. `id` is the document's, as
 * stored. Undefined where nothing inside it can be hidden ({@link mayHideInside}).
 */
export async function unreadBy(params: {
  entity: { kind: EntityKind; slug: string };
  id: string | undefined;
  stored: () => Promise<Record<string, unknown>>;
  fields: readonly FieldConfig[];
  source: FieldGroupFieldsSource | undefined;
  access: FieldGroupWriteAccess;
  executor?: unknown;
}): Promise<UnreadOfSave | undefined> {
  const { entity, id, fields, source, executor } = params;
  if (!mayHideInside(entity, fields, params.access.overrideAccess)) {
    return undefined;
  }
  const access = withGrants(params.access, executor);
  const grants = access.grants ?? callerAccessGrants(access.user);
  // One resolution for both passes that ask the schemas: the opener below and
  // the field-group read pass read the same map, so the write's own connection
  // answers a field group's schema once.
  const fieldGroupFields = await resolveFieldGroupFields(
    fields,
    source,
    executor
  );
  const readFieldGroups = await liveFieldGroupReadPass(
    fields,
    source && {
      getComponentFields: slug =>
        Promise.resolve(fieldGroupFields.get(slug)?.slice() ?? null),
    }
  );
  return {
    fieldGroupFields,
    stored: await params.stored(),
    openStored: openStoredDocumentBuilder(fields, fieldGroupFields),
    applyRules: async document => {
      // The id as stored, never one the update carries.
      if (id !== undefined) document.id = id;
      await applyFieldReadAccess({
        ...entity,
        entry: document,
        user: access.user,
        authenticatedScope: access.authenticatedScope,
        overrideAccess: false,
        grants,
      });
      await readFieldGroups?.(document, {
        user: access.user,
        authenticatedScope: access.authenticatedScope,
        grants,
      });
    },
  };
}

/**
 * Remove, in place, every field of an inline field-group instance in `data`
 * that the writer may not set, by that field group's own rules.
 *
 * `operation` is the document's: an inline instance has no row of its own to
 * exist or not, so it is created with the document and updated with it.
 * Nothing is looked up unless some field group declares a rule for it.
 */
export async function applyInlineFieldGroupWriteAccess(
  params: InstancesWritten
): Promise<void> {
  await judgeInstancesWritten(params);
}

/** What a write's field-group instances are judged with. */
interface InstancesWritten {
  data: Record<string, unknown>;
  fields: readonly FieldConfig[];
  source: FieldGroupFieldsSource | undefined;
  operation: "create" | "update";
  access: FieldGroupWriteAccess;
  /** The write's transaction-bound executor, when it holds a connection. */
  executor?: unknown;
  /**
   * An update's stored document, with the instances it holds in their own
   * tables. An instance there the update adds is created by it, and so is
   * what that instance holds inline, as its save judges it: without it, an
   * inline instance is judged by `operation` wherever it is held.
   */
  stored?: Record<string, unknown>;
  /**
   * Whether the instances in their own tables are left to the save that
   * writes them there, the write's own question. A probe of what a write
   * would refuse asks them too, and says so.
   */
  inlineOnly?: boolean;
}

/**
 * What the field groups' own rules refuse of `data`, an update of `stored`, or a new document where
 * none is given: each field an instance it holds sends, stored in its own table or inline, at any depth, as the save of it would ask them, by its
 * place in `data` (`["zone", 2, "price"]`). A value sent as the writer is shown it is none, nor is
 * one left out. An instance put in place of a stored one that holds what the writer may not change
 * is refused whole, by its own place: the save puts the stored one back. `shown` is the document as
 * the writer reads it, null where they may not; asked at most once, and only where a refused field
 * is sent. `data` is left as it is.
 */
export async function fieldGroupWritesRefused(
  params: Pick<InstancesWritten, "data" | "fields" | "source" | "access"> & {
    stored?: Record<string, unknown>;
    /** The stored document in each of its languages, for what a removal takes from all of them. */
    storedIn?: StoredFieldGroupsInLanguages;
  },
  shown: () => Promise<Record<string, unknown> | null>
): Promise<readonly FieldPlace[]> {
  const told: InstancesTold = {
    shown,
    storedIn: params.storedIn,
    refused: [],
  };
  await judgeInstancesWritten(
    {
      ...params,
      // The walk empties a block of a kind its zone doesn't take.
      data: detachData(params.data),
      operation: params.stored === undefined ? "create" : "update",
      inlineOnly: false,
    },
    told
  );
  return told.refused;
}

/** Told what a write's instances send and their rules refuse, with what its writer is shown. */
interface InstancesTold {
  readonly shown: () => Promise<Record<string, unknown> | null>;
  readonly storedIn: StoredFieldGroupsInLanguages | undefined;
  readonly refused: FieldPlace[];
}

/** The judgment both make, in place, or telling `told` of it and leaving `data` as it is. */
async function judgeInstancesWritten(
  params: InstancesWritten,
  told?: InstancesTold
): Promise<void> {
  const { access, operation } = params;
  if (access.overrideAccess) return;
  // An update creates the inline instances its stored document does not hold, so their create
  // rules are asked too.
  const creates =
    params.stored !== undefined && anyFieldGroupHasAccessRule("create");
  if (!anyFieldGroupHasAccessRule(operation) && !creates) return;
  const fieldGroupFields = await resolveFieldGroupFields(
    params.fields,
    params.source,
    params.executor
  );
  const inlineOnly = params.inlineOnly ?? true;
  const against = params.stored
    ? againstStored(params.data, params.stored, params.fields, fieldGroupFields)
    : undefined;
  const judgedAs = withGrants(access, params.executor);
  const tell = told && toldByPlace(params.data, told.refused);
  if (tell && params.stored) {
    await tellReplaced(
      { ...params, stored: params.stored, access: judgedAs },
      { fieldGroupFields, storedIn: told.storedIn, tell }
    );
  }
  await judgeFieldGroupInstances({
    data: params.data,
    fields: params.fields,
    fieldGroupFields,
    operation,
    access: judgedAs,
    // One stored in its own table is judged by the save that writes it there.
    inlineOnly,
    existing: params.stored
      ? await storedInstanceKeys(params.stored, params.fields, fieldGroupFields)
      : undefined,
    // Judged here too, an instance in its own table is read as its own save reads it
    // (`applyInstanceWriteRules`): over the instance as stored, as it is saved field by field.
    ...(params.stored && !inlineOnly
      ? {
          storedInstances: await storedInstancesById(
            params.stored,
            params.fields,
            fieldGroupFields
          ),
        }
      : {}),
    // An instance held inline is written whole with its container: a value its rules refuse
    // keeps the one the stored instance at its place holds. Only the same instance's: one put in
    // place of another is read as it is sent.
    against,
    storedInline: against?.same,
    ...(told &&
      tell && {
        told: {
          refused: tell,
          shown: shownInstances(params, told.shown, fieldGroupFields),
        },
      }),
  });
}

/**
 * Tells of each instance `data` puts in place of a stored one that holds a value its writer may not
 * change (`holdsProtectedValue`): the save puts the stored one back and writes nothing of the other.
 */
async function tellReplaced(
  params: Pick<InstancesWritten, "data" | "fields" | "access"> & {
    stored: Record<string, unknown>;
  },
  asked: {
    fieldGroupFields: FieldGroupFieldsBySlug;
    storedIn: StoredFieldGroupsInLanguages | undefined;
    tell: ReturnType<typeof toldByPlace>;
  }
): Promise<void> {
  const { fields, access } = params;
  const { fieldGroupFields, storedIn, tell } = asked;
  const { stored, taken } = instancesTakenAway(
    params.data,
    params.stored,
    shapeDefinitionsIn(fields, slug => fieldGroupFields.get(slug))
  );
  // A field that is cleared takes its instance away too, and the save keeps what isn't theirs.
  const replaced = taken.flatMap(({ key, value, other }) => {
    const instance = instanceHeld(value);
    const one = instanceHeld(other);
    return isRecord(instance) && isRecord(one) ? [{ key, instance, one }] : [];
  });
  if (replaced.length === 0) return;
  const reachedAs = new WeakMap<object, FieldGroupInstanceVisit>();
  await forEachFieldGroupInstance(
    stored,
    fields,
    fieldGroupFields,
    reached => {
      reachedAs.set(reached.instance, reached);
      return Promise.resolve();
    },
    { declaredComponentDecides: true }
  );
  const translations =
    storedIn && translationsOf(storedIn, fields, fieldGroupFields);
  for (const { key, instance, one } of replaced) {
    const at = reachedAs.get(one);
    if (at === undefined) continue;
    const { slug, inline } = at;
    if (
      await holdsProtectedValue(one, slug, {
        fieldGroupFields,
        access,
        translations: inline ? undefined : translations,
        inline,
      })
    ) {
      tell({ instance, field: key }, [[]]);
    }
  }
}

/**
 * Adds to `refused` each field refused of an instance `data` holds, by its place in `data`: the
 * instance's own, found once for them all where the first is refused, and the field's in it. One
 * judged by two rules is told once.
 */
function toldByPlace(
  data: Record<string, unknown>,
  refused: FieldPlace[]
): (
  at: Pick<FieldGroupInstanceVisit, "instance" | "field">,
  places: readonly FieldPlace[]
) => void {
  const standing = new Map<object, FieldPlace>();
  const known = new Set<string>();
  const find = (value: unknown, at: FieldPlace): void => {
    if (typeof value !== "object" || value === null) return;
    standing.set(value, at);
    if (Array.isArray(value)) {
      value.forEach((entry, index) => find(entry, [...at, index]));
    } else {
      for (const [name, inner] of Object.entries(value)) {
        find(inner, [...at, name]);
      }
    }
  };
  return ({ instance, field }, places) => {
    if (standing.size === 0) find(data, []);
    for (const place of places) {
      // One in a container given as JSON text stands nowhere in `data`.
      const whole = [...(standing.get(instance) ?? [field]), ...place];
      const key = JSON.stringify(whole);
      if (known.has(key)) continue;
      known.add(key);
      refused.push(whole);
    }
  };
}

/** An instance a write holds, as the walk reaches it, and the stored one it updates, by its id. */
type ReachedInstance = Pick<
  FieldGroupInstanceVisit,
  "instance" | "inline" | "slug"
> & { readonly storedId: string | undefined };

/**
 * What a write's writer is shown of an instance it holds: that instance in the document as they
 * read it, paired as the write pairs it with the stored one, null where they aren't shown it. The
 * document is read, and its instances paired, once for them all.
 */
function shownInstances(
  { data, fields }: Pick<InstancesWritten, "data" | "fields">,
  shown: InstancesTold["shown"],
  fieldGroupFields: FieldGroupFieldsBySlug
): (at: ReachedInstance) => Promise<Record<string, unknown> | null> {
  const pair = async () => {
    const document = await shown();
    if (document === null) return () => null;
    const inline = againstStored(data, document, fields, fieldGroupFields).same;
    const own = await storedInstancesById(document, fields, fieldGroupFields);
    return (at: ReachedInstance) =>
      (at.inline
        ? inline.get(at.instance)
        : own.get(kindAndId(at.slug, at.storedId ?? ""))) ?? null;
  };
  let paired: ReturnType<typeof pair> | undefined;
  return async at => (await (paired ??= pair()))(at);
}

/**
 * How each instance `data` holds stands against `stored` (`instancesAgainstStored`), by the
 * definitions of `fields` and the field groups they reach: what an inline instance is judged as.
 */
function againstStored(
  data: Record<string, unknown>,
  stored: Record<string, unknown>,
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug
): InlineStanding {
  return instancesAgainstStored(
    data,
    stored,
    shapeDefinitionsIn(fields, slug => fieldGroupFields.get(slug))
  );
}

/** Which inline instances a write holds as stored, and which in place of a stored one. */
type InlineStanding = ReturnType<typeof instancesAgainstStored>;

/**
 * The schemas of the field groups `fields` reach, looked up once each, on the
 * write's own connection; none without a source, which leaves only the
 * instances `fields` hold directly to judge.
 */
async function resolveFieldGroupFields(
  fields: readonly FieldConfig[],
  source: FieldGroupFieldsSource | undefined,
  executor: unknown
): Promise<FieldGroupFieldsBySlug> {
  if (!source) return new Map<string, FieldConfig[]>();
  return resolveComponentFieldMap(
    [...fields],
    lookupOncePerFieldGroup({
      getComponentFields: slug => source.getComponentFields(slug, executor),
    })
  );
}

/**
 * What reading an entity's stored field-group instances asks of the
 * field-group service: the one read that answers it, so this judgment and an
 * ordinary read describe the same stored document.
 */
export interface StoredFieldGroupSource {
  populateComponentData(params: {
    entry: Record<string, unknown>;
    parentTable: string;
    fields: FieldConfig[];
    depth?: number;
    strict?: boolean;
    executor?: unknown;
    locale?: string;
  }): Promise<Record<string, unknown>>;
}

/**
 * `stored` with the field-group instances the entity holds in their own
 * tables.
 *
 * The parent row does not carry them, so a stored document assembled from it
 * alone describes an entity with no field groups at all — and an update that
 * removes an instance would be judged against nothing. Read at `depth: 0`, as
 * every other write-path read of them is: an expanded relationship would put a
 * whole related row where an id belongs.
 *
 * Read only where a field group's rules can judge an instance against it
 * (`fieldGroupRulesAskStored`), so an installation that declares none pays no
 * query.
 */
export async function withStoredFieldGroups(params: {
  stored: Record<string, unknown>;
  parentTable: string;
  fields: readonly FieldConfig[];
  source: StoredFieldGroupSource | undefined;
  access: FieldGroupWriteAccess;
  executor?: unknown;
  /** The language to read them in: the write's own, or the default. */
  locale?: string;
}): Promise<Record<string, unknown>> {
  if (params.access.overrideAccess) return params.stored;
  if (!params.source) return params.stored;
  if (!fieldGroupRulesAskStored()) return params.stored;
  return params.source.populateComponentData({
    entry: { ...params.stored },
    parentTable: params.parentTable,
    fields: [...params.fields],
    depth: 0,
    strict: true,
    executor: params.executor,
    locale: params.locale,
  });
}

/** `access` with a grants resolver, read on the write's own connection. */
function withGrants(
  access: FieldGroupWriteAccess,
  executor: unknown
): FieldGroupWriteAccess {
  return {
    ...access,
    grants:
      access.grants ??
      callerAccessGrants(
        access.user,
        access.authenticatedScope,
        executor,
        access.visitor
      ),
  };
}

/**
 * Remove, in place, every field of EVERY field-group instance in `document`
 * that the writer may not set, by that field group's own rules: the ones in
 * their own tables as well as the inline ones.
 *
 * For a promotion, which folds a pending change into the live row and judges
 * the whole document it is about to write before anything is saved, so a
 * denied value can be refused or kept at its live value rather than reaching
 * a save. The schemas are the ones the promotion already resolved; nothing is
 * looked up.
 */
export async function applyFieldGroupWriteAccessToDocument(params: {
  document: Record<string, unknown>;
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  /**
   * The live document. An instance in its own table that live does not hold
   * is new, and judged as the save will write it: as a create.
   */
  live: Record<string, unknown>;
}): Promise<void> {
  if (params.access.overrideAccess) return;
  if (
    !anyFieldGroupHasAccessRule("update") &&
    !anyFieldGroupHasAccessRule("create")
  ) {
    return;
  }
  await judgeFieldGroupInstances({
    data: params.document,
    fields: params.fields,
    fieldGroupFields: params.fieldGroupFields,
    operation: "update",
    access: params.access,
    inlineOnly: false,
    existing: await storedInstanceKeys(
      params.live,
      params.fields,
      params.fieldGroupFields
    ),
    against: againstStored(
      params.document,
      params.live,
      params.fields,
      params.fieldGroupFields
    ),
  });
}

/**
 * A held draft's values of the entity's own fields, in place: each one the writer may not set
 * (`applyRules`), a whole field or one inside a container, is kept at what the draft replaces,
 * the previous draft or the live document. `names` are the fields the save wrote; a field it left
 * out is as it was.
 */
export async function keepDeniedInDraft(params: {
  draft: Record<string, unknown>;
  replaces: Record<string, unknown>;
  names: readonly string[];
  /** Whether any rule can deny the writer a value (`judgesStoredValues`). */
  judged: boolean;
  /**
   * The entity's own field rules, in place, handed `replaces` as the entry the rules read the
   * document over (`applyFieldWriteAccess`'s `entry`): a rule reading a field the save leaves
   * alone reads the value the held change keeps there.
   */
  applyRules: (
    document: Record<string, unknown>,
    entry: Record<string, unknown>
  ) => Promise<void>;
  /** What the schema says of each field (`shapeDefinitionsIn`), so each instance is told by its field. */
  definitions: ShapeDefinitions;
  /** Where `replaces` is a waiting change: what the save's first pass put back from live. */
  putBack?: PutBackFromLive;
}): Promise<void> {
  if (!params.judged) return;
  const pick = (document: Record<string, unknown>) =>
    Object.fromEntries(
      params.names
        .filter(name => Object.hasOwn(document, name))
        .map(name => [name, document[name]])
    );
  // Named against the live document, where the pass before put its rows back, so a waiting
  // change's row of another kind is never taken for one of them.
  const apart = (document: Record<string, unknown>) =>
    params.putBack === undefined
      ? document
      : namedApart(document, params.putBack.live, params.definitions);
  const update = detachData(apart(pick(params.draft)));
  const stored = detachData(apart(pick(params.replaces)));
  const settled =
    params.putBack && takePutBackFromPending(update, stored, params.putBack);
  const { kept } = await keepDeniedAtStored({
    update,
    stored,
    applyRules: document => params.applyRules(document, params.replaces),
    settled,
    definitions: params.definitions,
  });
  // A field the rules deny whole is left out of `kept`: it stays as the change it replaces holds
  // it, or absent where that holds none, rather than as the save sent it.
  for (const name of Object.keys(update)) {
    if (Object.hasOwn(kept, name)) continue;
    if (Object.hasOwn(params.replaces, name)) {
      params.draft[name] = detachData(params.replaces[name]);
    } else {
      delete params.draft[name];
    }
  }
  Object.assign(params.draft, kept);
}

/**
 * A pending change's shared part as a cleanup leaves it, `cleaned`, in place, with each value the
 * caller may not change kept as `stored` holds it: the rules a save of it asks, the entity's own
 * `update` rules (`ownRules`) on a field and on a field inside a container, and its field groups'
 * own. `names` are the fields the cleanup changed.
 *
 * Judged against the part itself, not the live document a held save is judged against, since no
 * live document is at hand here: a cleanup only takes text out of an existing part and never
 * changes an instance's id, so it cannot bring a value in.
 */
export async function keepDeniedInCleanedPart(params: {
  cleaned: Record<string, unknown>;
  stored: Record<string, unknown>;
  names: readonly string[];
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  /** The entity's own rules, handed the part as stored as the entry they read a document over. */
  ownRules: (
    document: Record<string, unknown>,
    entry: Record<string, unknown>
  ) => Promise<void>;
}): Promise<void> {
  const { cleaned, stored, names } = params;
  // The whole part, so a rule reading another of its fields reads it as a save would; only the
  // fields the cleanup changed are taken back from what the rules leave.
  const { kept } = await keepDeniedAtStored({
    update: detachData(cleaned),
    stored: detachData(stored),
    applyRules: document => params.ownRules(document, stored),
    definitions: shapeDefinitionsIn(params.fields, slug =>
      params.fieldGroupFields.get(slug)
    ),
  });
  // A field the rules deny whole stays as it is stored.
  for (const name of names) {
    cleaned[name] = Object.hasOwn(kept, name) ? kept[name] : stored[name];
  }
  await keepDeniedFieldGroupsInDraft({
    draft: cleaned,
    replaces: stored,
    names,
    fields: params.fields,
    fieldGroupFields: params.fieldGroupFields,
    access: params.access,
  });
}

/**
 * A held draft's field-group values, judged as its publish will judge them,
 * in place: each value the writer may not set is kept at what the draft
 * replaces (the previous draft, or the live document).
 *
 * A held save writes no instance, so no save judges what it holds; judged
 * only by a pass over a copy, the draft would keep a denied value for a later
 * publisher who may write it to promote. `names` are the field-group fields
 * the save touched. Which instance is new, and judged as a create, is told
 * against the LIVE document (`live`), as the publish's save tells it: against
 * the previous draft, an instance that draft held without its id would be new
 * here and the stored one when the publish writes it. A removal is judged on
 * the live instance too, in every language, as the publish removes it.
 *
 * Against live, a change that clears a field and then sets it again is told
 * the field's one instance, judged by its update rules, where two saves made
 * at once would create it: stricter than those saves, and accepted so.
 */
export async function keepDeniedFieldGroupsInDraft(params: {
  draft: Record<string, unknown>;
  replaces: Record<string, unknown>;
  /**
   * The live document, which the publish's save writes over: what tells a
   * stored instance from a new one. Where none is given, as for a cleanup
   * that judges a part against itself, `replaces` tells them.
   */
  live?: Record<string, unknown>;
  names: readonly string[];
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  /**
   * The stored instances in each of the entity's languages, so a removal is
   * judged in every language it removes, as an update's is: a held draft
   * writes no translation, so what an instance holds in another language is
   * what the live rows hold there.
   */
  storedIn?: StoredFieldGroupsInLanguages;
  /**
   * The instances the update's own pass put back in place of a removal it refused
   * (`keepDeniedAtStoredOnUpdate`): held as the held change holds them, not as the live ones.
   */
  putBack?: InstancesPutBack;
}): Promise<void> {
  if (params.access.overrideAccess) return;
  const pick = (document: Record<string, unknown>) =>
    Object.fromEntries(
      params.names
        .filter(name => Object.prototype.hasOwnProperty.call(document, name))
        .map(name => [name, document[name]])
    );
  const replaced = pick(params.replaces);
  // The rows the publish's save writes over: what tells a stored instance from a new one, and
  // what a removal takes. Values are kept at what the change replaces.
  const live = params.live === undefined ? replaced : pick(params.live);
  const definitions = shapeDefinitionsIn(params.fields, slug =>
    params.fieldGroupFields.get(slug)
  );
  const stored = namedApart(replaced, live, definitions);
  // Named against the change it replaces too, where a row only that change holds is of another kind.
  const update = namedApart(
    namedApart(pick(params.draft), live, definitions),
    stored,
    definitions
  );
  if (
    !anyFieldGroupHasAccessRule("update") &&
    !anyFieldGroupHasAccessRule("create")
  ) {
    Object.assign(params.draft, update);
    return;
  }
  const existing = await storedInstanceKeys(
    live,
    params.fields,
    params.fieldGroupFields
  );
  if (params.putBack !== undefined && params.putBack.ids.size > 0) {
    heldWherePutBack(update, {
      putBack: params.putBack.ids,
      live,
      held: stored,
      fields: params.fields,
      fieldGroupFields: params.fieldGroupFields,
    });
  }
  if (params.putBack !== undefined) {
    inlineHeldWherePutBack(update, stored, params.putBack.inline);
  }
  // A draft that clears a field group, or drops a stored instance from a
  // list, removes it as an ordinary update would, and no save judges an
  // instance it is not sent: without this the removal is simply held, and a
  // later publisher allowed to write the protected child publishes it.
  if (anyFieldGroupHasAccessRule("update")) {
    await keepProtectedStoredInstances({
      data: update,
      // A removal removes the live instance, in every language: judged on it, as an instance the
      // change holds without its id would name no row whose translations could be read.
      stored: live,
      // Kept, it stays as the change holds it: what the change already edited in it is not undone.
      heldIn: stored,
      fields: params.fields,
      fieldGroupFields: params.fieldGroupFields,
      access: params.access,
      translations: params.storedIn
        ? translationsOf(
            params.storedIn,
            params.fields,
            params.fieldGroupFields
          )
        : undefined,
    });
  }
  const { kept } = await keepDeniedAtStored({
    update,
    stored,
    definitions,
    applyRules: document =>
      judgeFieldGroupInstances({
        data: document,
        fields: params.fields,
        fieldGroupFields: params.fieldGroupFields,
        operation: "update",
        access: params.access,
        inlineOnly: false,
        existing,
        // An inline instance told against the live document too, as the publish's save tells it.
        against: againstStored(
          document,
          live,
          params.fields,
          params.fieldGroupFields
        ),
      }),
    // An instance the draft puts in place of a field's one instance is held as the publish's
    // field-group save will write it, a new row: nothing of the instance it replaces is kept in
    // it, a value its create rules deny included.
    replacedAsNew: definitions,
    // One live holds is the live instance, kept at live's values, whatever the change it replaces
    // holds there.
    live,
  });
  for (const [name, value] of Object.entries(kept)) params.draft[name] = value;
}

/**
 * The instances `document` holds in their own tables, each by its identity,
 * to the id it is stored under; the one instance of a field that holds one,
 * of one field group or of several, has it under {@link singleInstanceKey}
 * and {@link oneInstanceKey} as well.
 */
async function storedInstanceKeys(
  document: Record<string, unknown>,
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug
): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  // Each stored instance's own identity, which the instances placed directly in
  // it name as their parent. The walk reaches an instance before what it holds.
  const identity = new WeakMap<object, string>();
  await forEachFieldGroupInstance(
    detachData(document),
    fields,
    fieldGroupFields,
    reached => {
      if (!reached.inline) recordStoredKey(keys, identity, reached);
      return Promise.resolve();
    },
    { declaredComponentDecides: true }
  );
  return keys;
}

/** What names a stored instance among those of every field group: its own and its id. */
const kindAndId = (slug: string, id: string) => JSON.stringify([slug, id]);

/**
 * Each instance `document` stores in a table of its own, by its field group and id
 * (`kindAndId`): what a save of one updates field by field.
 */
async function storedInstancesById(
  document: Record<string, unknown>,
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug
): Promise<Map<string, Record<string, unknown>>> {
  const instances = new Map<string, Record<string, unknown>>();
  await forEachFieldGroupInstance(
    detachData(document),
    fields,
    fieldGroupFields,
    reached => {
      const id = rowId(reached.instance);
      if (!reached.inline && id !== undefined) {
        instances.set(kindAndId(reached.slug, id), reached.instance);
      }
      return Promise.resolve();
    },
    { declaredComponentDecides: true }
  );
  return instances;
}

/**
 * Put back, in place, each stored instance an update removes (by clearing its
 * field or leaving it out of the list) that holds a value the writer may not
 * change: removing it would change that value, and its save never judges an
 * instance it is not sent. Put back with its id, it is updated in place, so
 * its denied values keep what they hold and its allowed ones are rewritten
 * as they are. A single field group's value is replaced in place by any value
 * sent, so only clearing it removes it.
 */
async function keepProtectedStoredInstances(params: {
  data: Record<string, unknown>;
  stored: Record<string, unknown>;
  /**
   * The document the change replaces, where it is a held change: an instance a removal keeps is
   * put back as this holds it, its live id kept, so the change's own edits to it stay and only
   * the values the rules keep are judged against what it replaces. Absent, as stored.
   */
  heldIn?: Record<string, unknown>;
  /** Where the id of each stored instance put back, at any depth, is recorded. */
  putBack?: Set<string>;
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  translations?: (id: string) => Promise<Record<string, unknown>[]>;
  /** See `keepDeniedAtStored`'s `idlessCopies`. */
  idlessCopies?: "refuse" | "keep";
  /**
   * The fields the rules leave in `data` as it will be written, its stored instances put back: one
   * they remove whole is not written, so it is never refused for its ids. Asked of the value the
   * save judges, so a rule reading what a field holds answers the id guard as it answers the save.
   * Absent, every field is.
   */
  written?: (data: Record<string, unknown>) => Promise<ReadonlySet<string>>;
  /**
   * Where the caller asks the verdict itself (the entity's own rules, with the create rules'
   * guard before these): each field's guard is handed here instead of asked.
   */
  guardsOut?: IdGuard[];
}): Promise<void> {
  // Each field's id guard waits until every field's stored instances are put back, then all ask one
  // verdict of the value as written.
  const guards: IdGuard[] = [];
  for (const field of directFieldGroupFields(params.fields)) {
    const guard = await keepProtectedInField(field, params);
    if (guard !== undefined) guards.push(guard);
  }
  if (params.guardsOut !== undefined) {
    params.guardsOut.push(...guards);
    return;
  }
  if (guards.length === 0) return;
  const written = await params.written?.(params.data);
  for (const guard of guards) guard(written);
}

/**
 * Put back, in place, each inline instance an update takes away (`instancesTakenAway`: a field
 * holding one that the update clears, or puts another instance in place of) that holds a value the
 * writer may not change, by its field group's update rules: removing it would change that value,
 * and no save of its own judges an instance stored inline. The inline counterpart of
 * {@link keepProtectedStoredInstances}: put back as stored, it is updated in place, its denied
 * values kept. An inline instance is stored in its container's column for the language that column
 * holds, so the stored document of the write's language is the one that holds it.
 */
async function keepProtectedInlineInstances(params: {
  data: Record<string, unknown>;
  stored: Record<string, unknown>;
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  /** Where each instance is put back is recorded here (`InstancesPutBack`'s `inline`). */
  putBack: Map<string, { several: boolean }>;
}): Promise<void> {
  const definitions = shapeDefinitionsIn(params.fields, slug =>
    params.fieldGroupFields.get(slug)
  );
  const { stored, taken } = instancesTakenAway(
    params.data,
    params.stored,
    definitions
  );
  if (taken.length === 0) return;
  // Each inline instance the stored document holds, by its field group.
  const slugOf = new WeakMap<object, string>();
  await forEachFieldGroupInstance(
    stored,
    params.fields,
    params.fieldGroupFields,
    reached => {
      if (reached.inline) slugOf.set(reached.instance, reached.slug);
      return Promise.resolve();
    },
    { declaredComponentDecides: true }
  );
  for (const place of taken) {
    const instance = instanceHeld(place.other);
    const within = place.within;
    if (!isRecord(instance) || !isRecord(within)) continue;
    const slug = slugOf.get(instance);
    if (slug === undefined) continue;
    // Judged as an inline instance is judged on a write: under no stored row id of its own.
    if (
      await holdsProtectedValue(instance, slug, { ...params, inline: true })
    ) {
      within[place.key] = detachData(place.other);
      params.putBack.set(place.path, {
        several: definitions.oneOfSeveral(place.at.owner, place.at.path),
      });
    }
  }
}

/**
 * `update` with each inline instance the update's own pass put back (`InstancesPutBack`'s
 * `inline`) as the held change holds it, where that change holds the same instance at that place:
 * the pass judged the removal against live and put back live's, which would undo what the held
 * change had already edited in it. One the held change does not hold there stays as live holds it.
 */
function inlineHeldWherePutBack(
  update: Record<string, unknown>,
  held: Record<string, unknown>,
  putBack: ReadonlyMap<string, { readonly several: boolean }>
): void {
  for (const [path, { several }] of putBack) {
    const place = placeAlong(update, held, path);
    if (place === undefined) continue;
    const kept = place.update[place.key];
    const heldValue = place.held[place.key];
    const heldOne = instanceHeld(heldValue);
    if (!isRecord(heldOne)) continue;
    // Of a field offering several field groups, only an instance of the same kind and id is the
    // one put back; a field of one field group holds one, whatever id it is held under.
    if (several && isAnother(heldValue, kept)) continue;
    place.update[place.key] = Array.isArray(kept)
      ? [detachData(heldOne)]
      : detachData(heldOne);
  }
}

/**
 * The record holding the field at `path` (a path `eachReplacedInstance` gives: named fields, and
 * rows by their place) in `update`, and the one at the same place in `held`, whose rows are paired
 * with the update's as a save pairs them (`rowPairing`). None where either does not hold it.
 */
function placeAlong(
  update: Record<string, unknown>,
  held: Record<string, unknown>,
  path: string
):
  | {
      update: Record<string, unknown>;
      held: Record<string, unknown>;
      key: string;
    }
  | undefined {
  const steps = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map(match =>
    match[2] === undefined ? match[1] : Number(match[2])
  );
  const key = steps.pop();
  if (typeof key !== "string") return undefined;
  let pair: readonly [unknown, unknown] | undefined = [update, held];
  for (const step of steps) {
    pair = pair && stepAlong(pair, step);
  }
  if (pair === undefined) return undefined;
  const [inUpdate, inHeld] = pair;
  return isRecord(inUpdate) && isRecord(inHeld)
    ? { update: inUpdate, held: inHeld, key }
    : undefined;
}

/**
 * One step of {@link placeAlong}: a named field of both records, or a row of both lists, the held
 * one paired with the update's as a save pairs them (`rowPairing`). None where either lacks it.
 */
function stepAlong(
  [inUpdate, inHeld]: readonly [unknown, unknown],
  step: string | number
): readonly [unknown, unknown] | undefined {
  if (typeof step === "string") {
    return isRecord(inUpdate) && isRecord(inHeld)
      ? [inUpdate[step], inHeld[step]]
      : undefined;
  }
  if (!Array.isArray(inUpdate) || !Array.isArray(inHeld)) return undefined;
  const at = rowPairing(inUpdate, inHeld)(step);
  return at === undefined ? undefined : [inUpdate[step], inHeld[at]];
}

/** A field's refusal of instances sent without ids, asked once the fields `written` are known. */
type IdGuard = (written: ReadonlySet<string> | undefined) => void;

/**
 * {@link keepProtectedStoredInstances} for one field: its stored instances put back, and those
 * held in them; returns its id guard where it could refuse, so a write that puts nothing back asks
 * the rules nothing more.
 */
async function keepProtectedInField(
  field: FieldConfig,
  params: Parameters<typeof keepProtectedStoredInstances>[0]
): Promise<IdGuard | undefined> {
  const name = nameOf(field);
  if (name === undefined) return undefined;
  const sent = params.data[name];
  const storedRows = rowsOf(params.stored[name]);
  if (sent === undefined || storedRows.length === 0) return undefined;
  const { many } = extractFieldGroupReferences(field);
  // Each row told by its field, as the write judges it (`fieldGroupOfInstance`).
  const slugOf = (row: Record<string, unknown>) =>
    fieldGroupOfInstance(field, row);
  // A field that is not repeatable holds one instance, as an object: a
  // dynamic zone too, whose block is judged by the type it is stored as.
  const holdsOne = (field as { repeatable?: unknown }).repeatable !== true;
  const kept = holdsOne
    ? await keptSingleInstance(
        many === undefined ? sent : instanceHeld(sent),
        { row: storedRows[0], slugOf, zone: many !== undefined },
        params
      )
    : await keptInstanceList(name, sent, storedRows, slugOf, params);
  if (kept !== undefined) {
    params.data[name] = putBackAsHeld(kept, storedRows, params, {
      name,
      holdsOne,
      slugOf,
    });
  }
  // Each kept instance's held self, so what is put back inside it is as the change holds it too.
  const heldRows = rowsOf(params.heldIn?.[name]);
  await keepProtectedNestedInstances(
    params,
    keptPairs(params.data[name], storedRows, {
      holdsOne,
      zone: many !== undefined,
      slugOf,
    }),
    {
      slugOf,
      heldOf: row => heldMatchOf(row, heldRows, { holdsOne, slugOf }),
    }
  );
  return kept !== undefined && !holdsOne && params.idlessCopies !== "keep"
    ? written =>
        refuseIdlessBesidePutBack(name, sent, kept, storedRows, {
          holdsOne,
          idlessCopies: params.idlessCopies,
          written,
        })
    : undefined;
}

/**
 * Refuse a resend of a field-group list whose ids were stripped (it names no stored instance)
 * where the create rules would strip a value from an instance it sends without an id: each is a
 * new instance, and would land blank where the instance it copies held a value.
 */
async function refuseBlankedIdlessInstances(params: {
  data: Record<string, unknown>;
  stored: Record<string, unknown>;
  fields: readonly FieldConfig[];
  source: FieldGroupFieldsSource | undefined;
  access: FieldGroupWriteAccess;
  executor?: unknown;
  /** The fields the entity's own rules leave in the update: only those are judged. */
  written: ReadonlySet<string>;
}): Promise<void> {
  const lists = directFieldGroupFields(params.fields).flatMap(field => {
    const name = nameOf(field);
    const sent = name === undefined ? undefined : params.data[name];
    if (name === undefined || !Array.isArray(sent)) return [];
    if (!params.written.has(name)) return [];
    // A field holding one instance takes one sent without an id for the stored one (`isStoredOne`),
    // as `refuseIdlessBesidePutBack` does: it is never a resend whose ids were stripped.
    if ((field as { repeatable?: unknown }).repeatable !== true) return [];
    const storedIds = new Set(rowsOf(params.stored[name]).map(row => row.id));
    const resend =
      storedIds.size > 0 &&
      !rowsOf(sent).some(row => storedIds.has(row.id)) &&
      rowsOf(sent).some(row => typeof row.id !== "string" || row.id === "");
    return resend ? [{ field, name, sent }] : [];
  });
  if (lists.length === 0) return;
  const fieldGroupFields = await resolveFieldGroupFields(
    params.fields,
    params.source,
    params.executor
  );
  for (const { field, name, sent } of lists) {
    const judged = detachData({ [name]: sent });
    await applyFieldGroupWriteAccessToDocument({
      document: judged,
      fields: [field],
      fieldGroupFields,
      access: withGrants(params.access, params.executor),
      live: params.stored,
    });
    const left = rowsOf(judged[name]);
    const blanked = rowsOf(sent).some(
      (row, index) =>
        (typeof row.id !== "string" || row.id === "") &&
        Object.entries(row).some(
          ([key, value]) =>
            value !== null &&
            value !== undefined &&
            JSON.stringify(left[index]?.[key]) !== JSON.stringify(value)
        )
    );
    if (blanked) refuseIdlessBesideKept(name, "blanked");
  }
}

/**
 * Instances sent without ids are new: where an update names no stored instance and a stored one its
 * writer may not remove is put back beside them (`kept`), the list would double, so the save is
 * refused and asked for the ids.
 */
function refuseIdlessBesidePutBack(
  name: string,
  sent: unknown,
  kept: unknown,
  storedRows: readonly Record<string, unknown>[],
  // A field holding one instance, a restore or a field rewrite (`"keep"`), and a field the entity's
  // own rules keep out of the write (not `written`), are never refused.
  how: {
    holdsOne: boolean;
    idlessCopies: "refuse" | "keep" | undefined;
    written: ReadonlySet<string> | undefined;
  }
): void {
  if (kept === undefined || how.holdsOne || how.idlessCopies === "keep") {
    return;
  }
  if (how.written !== undefined && !how.written.has(name)) return;
  const rows = rowsOf(sent);
  // Only a resend that names no stored instance at all: where the update carries some instances'
  // ids, one without an id is an instance it adds, as the editor adds one.
  const storedIds = new Set(storedRows.map(row => row.id));
  if (rows.some(row => storedIds.has(row.id))) return;
  if (rows.some(row => typeof row.id !== "string" || row.id === "")) {
    refuseIdlessBesideKept(name);
  }
}

/**
 * `kept`, the value a removal keeps, recorded in `params.putBack` by the id of each stored
 * instance it puts back, and as the held change holds them (`asHeld`).
 */
function putBackAsHeld(
  kept: unknown,
  storedRows: readonly Record<string, unknown>[],
  params: { heldIn?: Record<string, unknown>; putBack?: Set<string> },
  field: {
    name: string;
    holdsOne: boolean;
    slugOf: (row: Record<string, unknown>) => string | undefined;
  }
): unknown {
  for (const row of rowsOf(kept)) {
    if (storedRows.includes(row) && typeof row.id === "string") {
      params.putBack?.add(row.id);
    }
  }
  return asHeld(kept, params.heldIn?.[field.name], storedRows, field);
}

/**
 * `kept`, the value a removal keeps, with each stored instance it puts back as the held change
 * holds it: the held instance of that id, or, where the field holds one instance, its one of that
 * kind held without an id, under the stored id. In a list, a row held without an id is a new row.
 * An instance the change no longer holds is put back as stored.
 */
function asHeld(
  kept: unknown,
  heldValue: unknown,
  storedRows: readonly Record<string, unknown>[],
  field: {
    /** Whether the field holds one instance, whose one held without an id is the stored one. */
    holdsOne: boolean;
    slugOf: (row: Record<string, unknown>) => string | undefined;
  }
): unknown {
  const heldRows = rowsOf(heldValue);
  const held = (row: Record<string, unknown>): Record<string, unknown> => {
    if (!storedRows.includes(row)) return row;
    const same = heldMatchOf(row, heldRows, field);
    return same === undefined ? row : { ...same, id: row.id };
  };
  if (Array.isArray(kept)) {
    return kept.map(row => (isRecord(row) ? held(row) : row));
  }
  return isRecord(kept) ? held(kept) : kept;
}

/**
 * `update` with each stored instance the update's own pass put back (`putBack`), at any depth, as
 * the held change holds it instead of as live: that pass judges a removal against the live row,
 * before the draft exists, so it puts back the live instance and would undo what the held change
 * had already edited in it. What it holds in tables of its own is walked with its live and held
 * selves, so an instance put back inside one the writer kept is held too.
 */
function heldWherePutBack(
  update: Record<string, unknown>,
  documents: {
    putBack: ReadonlySet<string>;
    live: Record<string, unknown>;
    held: Record<string, unknown>;
    fields: readonly FieldConfig[];
    fieldGroupFields: FieldGroupFieldsBySlug;
  }
): void {
  for (const field of directFieldGroupFields(documents.fields)) {
    const name = nameOf(field);
    if (name === undefined || !Object.hasOwn(update, name)) continue;
    // Each row told by its field, as the write judges it (`fieldGroupOfInstance`).
    const slugOf = (row: Record<string, unknown>) =>
      fieldGroupOfInstance(field, row);
    const shape = {
      holdsOne: (field as { repeatable?: unknown }).repeatable !== true,
      slugOf,
    };
    const liveRows = rowsOf(documents.live[name]);
    const heldRows = rowsOf(documents.held[name]);
    const asHeldRow = (row: Record<string, unknown>) => {
      const held = heldMatchOf(row, heldRows, shape);
      const putBack =
        typeof row.id === "string" && documents.putBack.has(row.id);
      const out = putBack && held !== undefined ? { ...held, id: row.id } : row;
      const live = liveRows.find(stored => stored.id === row.id);
      const slug = slugOf(out);
      const inner =
        slug === undefined ? undefined : documents.fieldGroupFields.get(slug);
      if (live !== undefined && inner !== undefined) {
        heldWherePutBack(out, {
          ...documents,
          live,
          held: held ?? {},
          fields: inner,
        });
      }
      return out;
    };
    const value = update[name];
    update[name] = Array.isArray(value)
      ? value.map(row => (isRecord(row) ? asHeldRow(row) : row))
      : isRecord(value)
        ? asHeldRow(value)
        : value;
  }
}

/**
 * The held change's own instance for stored instance `row`: the held row under its id, or, where
 * the field holds one instance, its one held without an id, of `row`'s kind. In a list, a row held
 * without an id is a new row, and none is `row`'s.
 */
function heldMatchOf(
  row: Record<string, unknown>,
  heldRows: readonly Record<string, unknown>[],
  field: {
    holdsOne: boolean;
    slugOf: (row: Record<string, unknown>) => string | undefined;
  }
): Record<string, unknown> | undefined {
  const byId = heldRows.find(h => typeof h.id === "string" && h.id === row.id);
  if (byId !== undefined) return byId;
  const [only] = heldRows;
  return field.holdsOne &&
    heldRows.length === 1 &&
    namesNoInstance(only) &&
    field.slugOf(only) === field.slugOf(row)
    ? only
    : undefined;
}

/**
 * A stored instance the write keeps can still remove a field group placed directly in it, which
 * its save then deletes with every row below: each kept instance judged in turn, against its
 * stored self.
 */
async function keepProtectedNestedInstances(
  params: Parameters<typeof keepProtectedStoredInstances>[0],
  pairs: Array<[Record<string, unknown>, Record<string, unknown>]>,
  field: {
    slugOf: (row: Record<string, unknown>) => string | undefined;
    /** The held change's own instance for a stored one, which what it holds is put back as. */
    heldOf: (
      row: Record<string, unknown>
    ) => Record<string, unknown> | undefined;
  }
): Promise<void> {
  for (const [sentRow, storedRow] of pairs) {
    const slug = field.slugOf(storedRow);
    if (slug === undefined) continue;
    const inner = params.fieldGroupFields.get(slug);
    if (!inner) continue;
    await keepProtectedStoredInstances({
      ...params,
      data: sentRow,
      stored: storedRow,
      heldIn: field.heldOf(storedRow),
      fields: inner,
      // Its guards ask its own verdict, never the entity's.
      guardsOut: undefined,
      // The instance's own fields its field group's rules leave in it as it will be written, as the
      // entity's own rules decide them on the document: one they remove whole is not written, and
      // never refused for its ids. Absent on a restore or a field rewrite, which refuse nothing.
      written:
        params.idlessCopies === "keep"
          ? undefined
          : instance =>
              writtenByOwnRules(instance, storedRow, slug, params.access),
    });
  }
}

/**
 * The fields of `instance`, an instance of the field group `slug` written for the stored instance
 * `stored`, its own update rules leave in it: the instance's counterpart of the entity's own rules,
 * asked of the instance as it will be written, as the save asks them (`applyInstanceWriteRules`).
 * Told the stored instance's id, as the save is: a field's one instance pairs with the stored one
 * whatever id it is sent with, or none.
 */
async function writtenByOwnRules(
  instance: Record<string, unknown>,
  stored: Record<string, unknown>,
  slug: string,
  access: FieldGroupWriteAccess
): Promise<ReadonlySet<string>> {
  const left = detachData(instance);
  await applyFieldWriteAccess({
    kind: "fieldGroup",
    slug,
    data: left,
    operation: "update",
    user: access.user,
    authenticatedScope: access.authenticatedScope,
    overrideAccess: false,
    id: typeof stored.id === "string" ? stored.id : undefined,
    grants: access.grants,
  });
  return new Set(Object.keys(left));
}

/**
 * Each instance a write sends paired with the stored instance it updates in place: in a list by
 * id; the one value of a field holding one, which a single field group updates whatever id it is
 * sent with, and a single zone only when it names the stored block. Exported so a test can hold
 * the pairing of a repeated id, which every write's refusal of one (`refuseRepeatedInstanceIds`)
 * now stands in front of.
 */
export function keptPairs(
  value: unknown,
  storedRows: Record<string, unknown>[],
  shape: {
    holdsOne: boolean;
    zone: boolean;
    slugOf: (row: Record<string, unknown>) => string | undefined;
  }
): Array<[Record<string, unknown>, Record<string, unknown>]> {
  if (shape.holdsOne) {
    const [sent] = rowsOf(value);
    const row = storedRows[0];
    if (sent === undefined || row === undefined) return [];
    if (shape.zone && !isStoredBlock(sent, row, shape.slugOf)) return [];
    return [[sent, row]];
  }
  // By id and occurrence, as a list's rows pair everywhere: the first instance sent under an id is
  // the first stored one carrying it, and a repeat past them is a copy, a new instance, which
  // takes nothing of a stored one, a value its writer may not change least of all.
  const byId = new Map<string, Record<string, unknown>[]>();
  for (const row of storedRows) {
    if (typeof row.id !== "string") continue;
    byId.set(row.id, [...(byId.get(row.id) ?? []), row]);
  }
  const claimed = new Map<string, number>();
  return rowsOf(value).flatMap(sent => {
    if (typeof sent.id !== "string") return [];
    const occurrence = claimed.get(sent.id) ?? 0;
    claimed.set(sent.id, occurrence + 1);
    const row = byId.get(sent.id)?.[occurrence];
    return row === undefined
      ? []
      : [[sent, row] as [Record<string, unknown>, Record<string, unknown>]];
  });
}

/**
 * The value a field holding ONE instance keeps: the stored instance where the
 * write would remove it and it holds a value the writer may not change, and
 * nothing otherwise. A single field group's instance is replaced in place by
 * any instance sent, so only a clear removes it; a single dynamic zone's
 * block is also removed by a block that is not it (another id or type),
 * which the save adds in its place.
 */
async function keptSingleInstance(
  sent: unknown,
  stored: {
    row: Record<string, unknown> | undefined;
    slugOf: (row: Record<string, unknown>) => string | undefined;
    zone: boolean;
  },
  params: ProtectedInstanceParams
): Promise<unknown> {
  const { row, slugOf, zone } = stored;
  const slug = row ? slugOf(row) : undefined;
  if (row === undefined || slug === undefined) return undefined;
  const removes = sent === null || (zone && !isStoredBlock(sent, row, slugOf));
  if (!removes) return undefined;
  return (await holdsProtectedValue(row, slug, params)) ? row : undefined;
}

/** Whether `sent` is the stored block `row`: of its type, under its id or none (`isStoredOne`). */
function isStoredBlock(
  sent: unknown,
  row: Record<string, unknown>,
  slugOf: (row: Record<string, unknown>) => string | undefined
): boolean {
  if (sent === undefined) return true;
  if (sent === null || typeof sent !== "object" || Array.isArray(sent)) {
    return false;
  }
  const block = sent as Record<string, unknown>;
  return isStoredOne(block, slugOf(block), row, slugOf(row));
}

/**
 * The list a repeatable field or a dynamic zone keeps: the sent list with
 * each stored instance it drops that holds a value the writer may not change
 * put back at its stored place, or nothing when it drops none of them.
 */
async function keptInstanceList(
  field: string,
  sent: unknown,
  storedRows: Record<string, unknown>[],
  slugOf: (row: Record<string, unknown>) => string | undefined,
  params: ProtectedInstanceParams
): Promise<unknown> {
  const kept = Array.isArray(sent) ? [...(sent as unknown[])] : [];
  const sentKeys = new Set(
    rowsOf(kept).flatMap(row => {
      const slug = slugOf(row);
      return typeof row.id === "string" && slug
        ? [instanceKey("", field, slug, row.id)]
        : [];
    })
  );
  let changed = false;
  for (const [index, row] of storedRows.entries()) {
    const slug = slugOf(row);
    if (!slug || typeof row.id !== "string") continue;
    if (sentKeys.has(instanceKey("", field, slug, row.id))) continue;
    if (!(await holdsProtectedValue(row, slug, params))) continue;
    kept.splice(Math.min(index, kept.length), 0, row);
    changed = true;
  }
  return changed ? kept : undefined;
}

/** What judging a stored instance needs: the schemas, and who writes. */
interface ProtectedInstanceParams {
  fieldGroupFields: FieldGroupFieldsBySlug;
  access: FieldGroupWriteAccess;
  /**
   * The same stored instance, by id, in each language it is stored in;
   * absent where there is one language, or no way to read another.
   */
  translations?: (id: string) => Promise<Record<string, unknown>[]>;
  /**
   * Whether the instance is stored inline, in a container: its rules are told no row id of its
   * own, as a write of it tells them (`standingOf`).
   */
  inline?: boolean;
}

/**
 * Where an entity's stored field-group instances can be read in each of its
 * languages: the languages, and a read of the stored document in one.
 */
export interface StoredFieldGroupsInLanguages {
  locales: readonly string[];
  read: (locale: string) => Promise<Record<string, unknown>>;
}

/**
 * Each stored instance, by id, in every language `storedIn` names. Read on
 * first ask and once per language, so an update that removes no instance
 * reads nothing more.
 */
function translationsOf(
  storedIn: StoredFieldGroupsInLanguages,
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug
): (id: string) => Promise<Record<string, unknown>[]> {
  let byId: Promise<Map<string, Record<string, unknown>[]>> | undefined;
  const index = async () => {
    const found = new Map<string, Record<string, unknown>[]>();
    for (const locale of storedIn.locales) {
      indexStoredInstances(
        await storedIn.read(locale),
        fields,
        fieldGroupFields,
        found
      );
    }
    return found;
  };
  return async id => {
    byId ??= index();
    return (await byId).get(id) ?? [];
  };
}

/**
 * Each stored instance `level` holds in its field-group fields, by id, and each one placed directly
 * in those, at any depth: a row read back holds what is below it, so the walk ends with the data.
 */
function indexStoredInstances(
  level: Record<string, unknown>,
  fields: readonly FieldConfig[],
  fieldGroupFields: FieldGroupFieldsBySlug,
  found: Map<string, Record<string, unknown>[]>
): void {
  for (const field of directFieldGroupFields(fields)) {
    const name = nameOf(field);
    if (name === undefined) continue;
    for (const row of rowsOf(level[name])) {
      indexStoredInstance(row, field, fieldGroupFields, found);
    }
  }
}

/** {@link indexStoredInstances} for one stored instance of `field`, and what is placed in it. */
function indexStoredInstance(
  row: Record<string, unknown>,
  field: FieldConfig,
  fieldGroupFields: FieldGroupFieldsBySlug,
  found: Map<string, Record<string, unknown>[]>
): void {
  if (typeof row.id !== "string") return;
  found.set(row.id, [...(found.get(row.id) ?? []), row]);
  // Told by its field, as the write judges it (`fieldGroupOfInstance`).
  const slug = fieldGroupOfInstance(field, row);
  const inner = slug === undefined ? undefined : fieldGroupFields.get(slug);
  if (inner) indexStoredInstances(row, inner, fieldGroupFields, found);
}

/**
 * Whether a field group, or one placed directly in it at any depth, declares a password whose
 * update a rule judges: removing an instance removes what is placed directly in it too, and each
 * such password is read stripped, so the instance is protected instead. `seen` ends a definition
 * that places a field group inside itself.
 */
function fieldGroupJudgesAnUnreadPassword(
  slug: string,
  fieldGroupFields: FieldGroupFieldsBySlug,
  seen: Set<string> = new Set()
): boolean {
  if (seen.has(slug)) return false;
  seen.add(slug);
  const inner = fieldGroupFields.get(slug);
  if (!inner) return false;
  if (judgesAnUnreadPassword(inner, getFieldFunctions("fieldGroup", slug))) {
    return true;
  }
  return directFieldGroupFields(inner).some(field => {
    const { single, many } = extractFieldGroupReferences(field);
    return [...(single === undefined ? [] : [single]), ...(many ?? [])].some(
      next => fieldGroupJudgesAnUnreadPassword(next, fieldGroupFields, seen)
    );
  });
}

/**
 * Whether a stored instance holds a value the writer may not change, by its
 * field group's update rules and those of the field groups it holds, inline or
 * placed directly in it, which a removal takes with it.
 */
async function holdsProtectedValue(
  row: Record<string, unknown>,
  slug: string,
  params: ProtectedInstanceParams
): Promise<boolean> {
  if (await holdsProtectedValueHere(row, slug, params)) return true;
  // Removing an instance removes it in every language, so a value it holds
  // only in another language counts as one it holds.
  if (!params.translations || typeof row.id !== "string") return false;
  for (const translated of await params.translations(row.id)) {
    if (await holdsProtectedValueHere(translated, slug, params)) return true;
  }
  return false;
}

/**
 * Whether `fields` declare a password whose update a rule judges, at any
 * depth, by `fns`, the functions registered for those fields. A stored value
 * is read with its password hashes stripped, so such a rule could only be
 * asked about a value it was not given; the instance is protected instead.
 */
function judgesAnUnreadPassword(
  fields: readonly FieldConfig[],
  fns: Record<string, FieldFunctions> | undefined
): boolean {
  return fields.some(field => {
    const name = nameOf(field);
    const sub = subFieldsOf(field);
    // A layout container keeps its fields on the level it sits on.
    if (name === undefined) return judgesAnUnreadPassword(sub ?? [], fns);
    if ((field as { type?: unknown }).type === "password") {
      return fns?.[name]?.access?.update !== undefined;
    }
    return (
      sub !== undefined && judgesAnUnreadPassword(sub, fns?.[name]?.fields)
    );
  });
}

/** {@link holdsProtectedValue} for one language's view of the instance. */
async function holdsProtectedValueHere(
  row: Record<string, unknown>,
  slug: string,
  params: ProtectedInstanceParams
): Promise<boolean> {
  const inner = params.fieldGroupFields.get(slug);
  if (fieldGroupJudgesAnUnreadPassword(slug, params.fieldGroupFields)) {
    return true;
  }
  const inline = params.inline === true;
  // The rules judge the instance as it is stored, so a rule reading an empty sibling reads it as it
  // is: one held inline whole; one in its own table without its own empty fields, the columns it
  // does not hold. A copy all the way down, since the rules remove from its containers, and the
  // row itself may be kept and written back.
  const held = detachData(
    inline
      ? row
      : Object.fromEntries(
          Object.entries(row).filter(
            ([, value]) => value !== null && value !== undefined
          )
        )
  );
  const probe = detachData(held);
  const { access } = params;
  await applyFieldWriteAccess({
    kind: "fieldGroup",
    slug,
    data: probe,
    operation: "update",
    user: access.user,
    authenticatedScope: access.authenticatedScope,
    overrideAccess: false,
    id:
      params.inline !== true && typeof row.id === "string" ? row.id : undefined,
    grants: access.grants,
    // The instance itself: a value refused here stays as it holds it.
    entry: held,
  });
  if (inner) {
    await judgeFieldGroupInstances({
      data: probe,
      fields: inner,
      fieldGroupFields: params.fieldGroupFields,
      operation: "update",
      access,
      inlineOnly: false,
    });
  }
  // One held inline is compared on what it holds, at every depth, an instance it holds included:
  // an empty field has no value a removal could change.
  return inline
    ? JSON.stringify(withoutEmpty(probe)) !== JSON.stringify(withoutEmpty(held))
    : JSON.stringify(probe) !== JSON.stringify(held);
}

/**
 * Whether `fields` hold a field-group field at any depth: directly, or in a
 * group, repeater or layout container. A field group's rules can judge only a
 * document that holds one.
 */
export function reachesFieldGroup(fields: readonly FieldConfig[]): boolean {
  let found = false;
  walkFieldsOnce(fields, field => {
    if (found || isFieldGroupField(field)) {
      found = true;
      return undefined;
    }
    return subFieldsOf(field);
  });
  return found;
}

/**
 * The field-group fields directly on a document, through its layout containers. A field group's
 * own fields are such a document too, so every walk over the field groups stored as rows beneath
 * an instance (its write, read and delete) asks this as well.
 */
export function directFieldGroupFields(
  fields: readonly FieldConfig[]
): FieldConfig[] {
  const found: FieldConfig[] = [];
  walkFieldsOnce(fields, field => {
    if (nameOf(field) === undefined) return subFieldsOf(field);
    if (isFieldGroupField(field)) found.push(field);
    return undefined;
  });
  return found;
}

/**
 * Visit each field `fields` reach once, through the fields `visit` returns
 * for each: a field reached twice, as a container shared by two places or
 * one that reaches itself, is visited the first time only.
 */
function walkFieldsOnce(
  fields: readonly FieldConfig[],
  visit: (field: FieldConfig) => readonly FieldConfig[] | undefined
): void {
  const seen = new WeakSet<object>();
  const pending = [...fields];
  while (pending.length > 0) {
    const field = pending.pop()!;
    if (seen.has(field)) continue;
    seen.add(field);
    pending.push(...(visit(field) ?? []));
  }
}

/**
 * Whether an instance the walk reaches is new, and the stored id it is
 * judged with: one in its own table is new where `existing` does not hold
 * it, by its id or as its field's one instance, as the save tells; one held
 * inline is created with the instance it is held in. `created` collects the
 * new instances in their own tables, which the walk reaches before what they
 * hold.
 */
function standingOf(
  reached: FieldGroupInstanceVisit,
  existing: ReadonlyMap<string, string> | undefined,
  seen: {
    created: WeakSet<object>;
    replaced: WeakSet<object>;
    identity: WeakMap<object, string>;
  },
  against: InlineStanding | undefined
): { isNew: boolean; storedId: string | undefined; asUpdateToo: boolean } {
  const { instance, inline, outer } = reached;
  if (inline) {
    // Told against the stored document where the write has one: an inline instance it does not
    // hold at that place as the same instance (`instancesAgainstStored`) is created by the write,
    // a row or an instance it adds, or one put in place of the stored one.
    const placed = against !== undefined && !against.same.has(instance);
    // One the stored document was told nothing of (`known`), held in a container given as JSON
    // text or in a shape the definitions do not place, has no standing to tell: created, and
    // judged by its update rules as well, so neither rule is skipped. Strict on purpose.
    const unknown = against !== undefined && !against.known.has(instance);
    return {
      isNew: (outer !== undefined && seen.created.has(outer)) || placed,
      storedId: undefined,
      // Held in an instance put in place of the stored one, or put in place of one itself:
      // created, and judged by its update rules as well, as the stored instance's values are, so
      // a value set once and then kept from the writer is not set by replacing an instance where
      // it is empty.
      asUpdateToo:
        unknown ||
        (outer !== undefined && seen.replaced.has(outer)) ||
        against?.replaced.has(instance) === true,
    };
  }
  const { match, newRow, parent } = rowStanding(
    reached,
    existing,
    seen.identity
  );
  // An instance put in place of a field's one stored instance, of another field group too, stands
  // in for it: judged by its update rules as well as its create rules, or a value its update rule
  // keeps from this writer could be put there by replacing the instance, and back.
  const replacesTheOne =
    reached.alone &&
    parent !== undefined &&
    existing?.has(oneInstanceKey(parent, reached.field)) === true;
  // A new row all the same: what it holds inline is created with it, as the save creates it.
  if (newRow) seen.created.add(instance);
  // Put in place of the stored instance, or placed at any depth in one that was: a new row judged
  // by its create rules and, as what the stored one held is, by its update rules too. One rule for
  // the instance, what it holds inline, and the field groups stored in tables of their own in it.
  const asUpdateToo =
    newRow &&
    (replacesTheOne || (outer !== undefined && seen.replaced.has(outer)));
  if (asUpdateToo) seen.replaced.add(instance);
  return { isNew: newRow, storedId: match?.id, asUpdateToo };
}

/**
 * Whether a field group's own fields declare a default anywhere `applyFieldDefaults` fills one: a
 * constant its stored definition keeps, or a function only the live config holds (a named group's
 * or repeater's children under its registry entry's own `fields`).
 */
function declaresDefault(slug: string, own: readonly FieldConfig[]): boolean {
  return (
    anyDeclaresDefault(
      Object.values(getFieldFunctions("fieldGroup", slug) ?? {})
    ) || anyDeclaresDefault([...own])
  );
}

/** Whether any of `items`, or any of their `fields` at any depth, declares a default. */
function anyDeclaresDefault(items: unknown[]): boolean {
  const pending = [...items];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    if (typeof item !== "object" || item === null) continue;
    const { defaultValue, fields: inner } = item as {
      defaultValue?: unknown;
      fields?: unknown;
    };
    if (defaultValue !== undefined) return true;
    // A list of fields in a stored definition; fields by name in the registry.
    if (typeof inner === "object" && inner !== null) {
      pending.push(...Object.values(inner));
    }
  }
  return false;
}

/**
 * A copy of `document` in which each field-group instance the save will write as a new row holds
 * its field group's declared defaults, as that save gives them; a stored row is left as it is
 * kept, where a default never stands in for what it holds. Told from a stored one against
 * `stored`, the live document, by the save's own rule (`rowStanding`).
 *
 * For a check that judges a document before the save that writes it: judged without them, a
 * required field with a default refuses an instance the save would complete.
 */
export async function withNewRowDefaults(params: {
  document: Record<string, unknown>;
  /** The live document's field groups, read only where a field group declares a default. */
  stored: () => Promise<Record<string, unknown>>;
  fields: readonly FieldConfig[];
  fieldGroupFields: ReadonlyMap<string, readonly FieldConfig[]>;
  /**
   * Where the document is the shared part going live alone: each field group's fields kept per
   * language. Its new rows hold each of those values as `null`, which its write leaves unset, so
   * the save fills a declared default there; here too. A translated field with no default keeps
   * its `null`, and a required one is refused; a shared value held `null` stays `null`.
   */
  translatedOf?: (slug: string) => Promise<ReadonlySet<string> | undefined>;
}): Promise<Record<string, unknown>> {
  const { fields, fieldGroupFields } = params;
  // With no default to fill, every instance is judged as it is, new or stored.
  if (
    ![...fieldGroupFields].some(([slug, own]) => declaresDefault(slug, own))
  ) {
    return params.document;
  }
  const existing = await storedInstanceKeys(
    await params.stored(),
    fields,
    fieldGroupFields
  );
  const filled = detachData(params.document);
  const identity = new WeakMap<object, string>();
  await forEachFieldGroupInstance(
    filled,
    fields,
    fieldGroupFields,
    async reached => {
      // One held inline is judged with its defaults wherever it is judged.
      if (reached.inline) return;
      const own = fieldGroupFields.get(reached.slug);
      if (own && rowStanding(reached, existing, identity).newRow) {
        const functions = getFieldFunctions("fieldGroup", reached.slug);
        const translated = await params.translatedOf?.(reached.slug);
        if (translated) {
          unsetNullsWithDefaults(reached.instance, own, functions, translated);
        }
        applyFieldDefaults(reached.instance, own, functions);
      }
    },
    { declaredComponentDecides: true }
  );
  return filled;
}

/**
 * `instance` less each value of `translated` that is `null` where its field declares a default, so
 * the default fills it (`applyFieldDefaults` fills only an absent key).
 */
function unsetNullsWithDefaults(
  instance: Record<string, unknown>,
  own: readonly FieldConfig[],
  functions: ReturnType<typeof getFieldFunctions>,
  translated: ReadonlySet<string>
): void {
  for (const field of own) {
    const name = (field as { name?: unknown }).name;
    if (typeof name !== "string" || !translated.has(name)) continue;
    if (instance[name] !== null) continue;
    const declared =
      (field as { defaultValue?: unknown }).defaultValue ??
      functions?.[name]?.defaultValue;
    if (declared !== undefined) delete instance[name];
  }
}

/** The one judgment both passes make, over the instances the walk reaches. */
async function judgeFieldGroupInstances(params: {
  data: Record<string, unknown>;
  fields: readonly FieldConfig[];
  fieldGroupFields: FieldGroupFieldsBySlug;
  operation: "create" | "update";
  access: FieldGroupWriteAccess;
  inlineOnly: boolean;
  /**
   * The instances already stored in their own tables
   * (`storedInstanceKeys`). Given, one in its own table that is not among
   * them is new, and judged as a create; an inline one has no row of its own,
   * and is created with the instance it is held in when that one is new.
   */
  existing?: ReadonlyMap<string, string>;
  /**
   * The stored instances in their own tables, by field group and id (`storedInstancesById`).
   * Given, an update of one is read over it, as its own save reads it.
   */
  storedInstances?: ReadonlyMap<string, Record<string, unknown>>;
  /**
   * The stored instance each inline instance is (`againstStored`'s `same`), which an inline update
   * keeps a refused value from: none for an instance the write creates or puts in place of another.
   */
  storedInline?: WeakMap<object, Record<string, unknown>>;
  /**
   * How each instance stands against the stored document (`againstStored`). Given, an inline one
   * the stored document does not hold at its place is created too; absent, an inline one not
   * created with its outer instance takes `operation`, the document's.
   */
  against?: InlineStanding;
  /**
   * Given, each instance is judged as it was sent and left so, and it is told where one sends a
   * field its rules refuse, otherwise than its writer is shown it, by the field's place in it.
   */
  told?: {
    refused: ReturnType<typeof toldByPlace>;
    shown: (at: ReachedInstance) => Promise<Record<string, unknown> | null>;
  };
}): Promise<void> {
  const { access, existing, against, told } = params;
  const seen = {
    created: new WeakSet<object>(),
    replaced: new WeakSet<object>(),
    identity: new WeakMap<object, string>(),
  };
  await forEachFieldGroupInstance(
    params.data,
    params.fields,
    params.fieldGroupFields,
    async reached => {
      const { instance, slug, inline } = reached;
      const { isNew, storedId, asUpdateToo } = standingOf(
        reached,
        existing,
        seen,
        against
      );
      const heldInline = inline
        ? params.storedInline?.get(instance)
        : undefined;
      if (params.inlineOnly && !inline) return;
      const stored =
        storedId === undefined
          ? undefined
          : params.storedInstances?.get(kindAndId(slug, storedId));
      const judge = async (operation: "create" | "update") => {
        const write = {
          kind: "fieldGroup" as const,
          slug,
          data: told ? detachData(instance) : instance,
          operation,
          user: access.user,
          authenticatedScope: access.authenticatedScope,
          overrideAccess: false,
          // The stored instance's id, so an id-dependent rule is told what the
          // save will tell it. Only one verified against the live document is
          // named: a new instance is stored under an id of its own, so the one
          // it was sent with is the client's, and an inline instance has no row
          // of its own to name.
          id: storedId,
          grants: access.grants,
          ...(operation === "update" && stored !== undefined
            ? { entry: stored }
            : {}),
          ...(operation === "update" && heldInline !== undefined
            ? { entry: heldInline, entryWrittenWhole: true }
            : {}),
        };
        if (!told) return applyFieldWriteAccess(write);
        const refused = await fieldWritesRefused(write, async () =>
          isNew || operation === "create"
            ? "none"
            : told.shown({ instance, inline, slug, storedId })
        );
        if (refused.length > 0) told.refused(reached, refused);
      };
      await judge(isNew ? "create" : params.operation);
      if (asUpdateToo) await judge("update");
    },
    // A write's value is live, so a single field group's instance is judged by
    // the field group its field declares, whatever type it claims.
    { declaredComponentDecides: true }
  );
}
