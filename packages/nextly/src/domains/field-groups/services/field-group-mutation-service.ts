import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import type {
  SelectOptions,
  SupportedDialect,
  SqlParam,
  TransactionContext,
  WhereClause,
} from "@nextlyhq/adapter-drizzle/types";

import {
  storedLanguageFor,
  type RuleLanguage,
} from "../../../auth/access/rule-language";
import type { AuthenticatedScope } from "../../../auth/authenticated-scope";
import type { FieldConfig } from "../../../collections/fields/types";
import type { FieldGroupFieldConfig } from "../../../collections/fields/types/component";
import { isVirtualField } from "../../../collections/fields/virtual";
import { toDbError } from "../../../database/errors";
import { lockingReads } from "../../../database/locking-reads";
import { missingSchemaObject } from "../../../database/missing-column";
// Database failures cross this boundary through `NextlyError.fromDatabaseError`,
// and rethrow guards use `NextlyError.is(...)` so an error travelling through
// the shim keeps its original type.
import { NextlyError } from "../../../errors";
import type { PluginStoredValue } from "../../../plugins/contributions";
import type { DynamicFieldGroupRecord } from "../../../schemas/dynamic-field-groups/types";
import { STORAGE_FORMAT } from "../../../schemas/storage-format";
import type { FieldGroupRegistryService } from "../../../services/field-groups/field-group-registry-service";
import { BaseService } from "../../../shared/base-service";
import { decimalTextAsNumbers } from "../../../shared/lib/decimal-text";
import {
  keepDeniedAtStored,
  type ShapeDefinitions,
  type UnreadValues,
} from "../../../shared/lib/denied-change";
import {
  droppedFields,
  droppedWith,
  holdsJudgedField,
  sendsTranslatedJudged,
  storedDocument,
  watchedContainers,
} from "../../../shared/lib/dropped-container-fields";
import {
  distinctIssues,
  isNotAnEntryWrite,
  NOT_AN_ENTRY_WRITE,
  refusedOnlyForRequired,
  untouchedOptionalInstance,
  validateDroppedFields,
  validateEntryData,
  type EntryWriteContext,
  type JudgedEntryWrite,
  type NotAnEntryWrite,
  type ValidationIssue,
} from "../../../shared/lib/entry-validation";
import { applyFieldDefaults } from "../../../shared/lib/field-defaults";
import {
  applyFieldWriteAccess,
  attachFieldValidators,
  callerAccessGrants,
  fieldRuleTarget,
  getFieldFunctions,
  hasFieldAccessRule,
  readableWithoutEntry,
  type CallerGrants,
  type VisitorGrantsLoader,
} from "../../../shared/lib/field-level-registry";
import {
  coerceDateFieldsToDate,
  normalizeRelationshipFields,
} from "../../../shared/lib/field-transform";
import { fieldWriteCaller } from "../../../shared/lib/field-write-caller";
import { toJsonColumnValue } from "../../../shared/lib/json-column-value";
import {
  carryStoredPasswords,
  type FieldGroupReach,
  hashPasswordFieldValues,
  NO_FIELD_GROUPS,
  reachesPasswordField,
  storedPasswordValues,
} from "../../../shared/lib/password-fields";
import { isPlainObject } from "../../../shared/lib/plain-copy";
import {
  assignRepeaterRowIds,
  reachesRepeaterField,
  type MalformedRowIds,
  type RowIdOptions,
} from "../../../shared/lib/repeater-row-ids";
import {
  issuesTheReaderMaySee,
  UNREADABLE_FIELD_ISSUE,
} from "../../../shared/lib/unreadable-field-issues";
import type { Logger } from "../../../shared/types";
import { isUuid } from "../../collections/services/collection-id";
import { changedPaths } from "../../data/restore-write/changed-paths";
import {
  COMPANION_LOCALE_COLUMN,
  COMPANION_PARENT_COLUMN,
} from "../../i18n/companion-columns";
import {
  fillCompanionFields,
  type LocalizedFieldRef,
} from "../../i18n/companion-join";
import type { SanitizedLocalizationConfig } from "../../i18n/config/types";
import {
  type LocalizationSource,
  localizationNow,
} from "../../i18n/localization-source";
import { storesPerLanguage } from "../../i18n/per-language-storage";
import { resolveRequestedLocale } from "../../i18n/resolve-locale";
import {
  buildCompanionSchema,
  pruneOverlaysOfRemovedRows,
  type SharedStructureWritten,
  splitLocalizedWrite,
  upsertCompanionRow,
  withStructuresBefore,
} from "../../i18n/runtime/companion-io";
import {
  cachedCompanionReadiness,
  companionNotReadyMessage,
  resolveCompanionReadiness,
  type CompanionReadiness,
} from "../../i18n/runtime/companion-readiness";
import { withComponentShapes } from "../../i18n/runtime/component-shapes";
import {
  assembleSharedStructure,
  overlayOf,
  type SharedStructureShape,
} from "../../i18n/shared-structure";
import { fieldsStoredOnRow } from "../../schema/services/field-column-descriptor";
import { shapeDefinitionsIn } from "../../versions/draft-save";
import {
  containedComponentResolver,
  type ComponentFieldResolver,
} from "../../versions/tag-component-types";
import {
  applyInlineFieldGroupWriteAccess,
  directFieldGroupFields,
  unreadBy,
} from "../field-group-write-access";
import type { FieldGroupFieldsSource } from "../live-read-access";
import {
  raiseIfMoved,
  refusalAfterFollowing,
  refusingMovedStorage,
} from "../migration/moved-storage";
import {
  instanceHeld,
  nameStoredInstance,
  refuseNonObjects,
  typeWritten,
} from "../one-instance";
import { refuseRepeatedInstanceIds } from "../repeated-instance-ids";
import {
  isFieldGroupFieldType,
  withResolvedFieldGroupReferences,
} from "../storage/field-group-field-type";
import { readFieldGroupType } from "../storage/field-group-type-key";

import {
  idsByTable,
  instancesBySlug,
  keptIdsOf,
  listKept,
  listLeftOut,
  storedBySlug,
  zoneKept,
  zoneLeftOut,
  type KeptInstance,
  type RemovedInstance,
  type StoredLanguage,
} from "./field-group-left-out";
import { registeredComponentColumns } from "./field-group-table-provisioning";
import {
  COMPONENT_META_KEYS,
  componentFieldHasColumn,
  toSnakeCase,
  shouldTreatAsJson,
  type ComponentRow,
  type ComponentInstanceData,
} from "./field-group-utils";
import { INSTANCE_ORDER, instanceKey } from "./instance-query";
import { translatedFieldNames } from "./translated-field-names";
import { usableGivenInstanceId } from "./usable-given-instance-id";

/**
 * Who a field-group write is made as, for the write rules declared on the
 * field groups' own fields: the same caller, trust and grants the parent
 * entry's own fields are judged with.
 *
 * Required of every write rather than optional, so a door that saves field
 * groups cannot leave it out and have them saved unjudged: trusted server code
 * says so with `overrideAccess: true`.
 */
export interface FieldGroupWriteAccess {
  /** True for trusted server code, which writes every field. */
  overrideAccess: boolean;
  user?: Record<string, unknown>;
  /** A scoped API key's own grants, which its rules are judged by. */
  authenticatedScope?: AuthenticatedScope;
  /** The parent write's grants resolver, shared so roles are read once. */
  grants?: () => Promise<CallerGrants>;
  /**
   * Where a visitor's Public grants are read when no `grants` is handed in:
   * the parent service's, so its gate and these rules read one Public role.
   */
  visitor?: VisitorGrantsLoader;
}

/**
 * The access a write made as `caller` hands its field-group save: the one
 * spelling of it, so every door states trust, user and key scope alike.
 *
 * `visitor` is the writing service's own Public-grants loader. A service over
 * a database of its own passes it, so a visitor's field-group rules read the
 * Public role that database records, as its gate does, rather than the
 * process's, which may be unset or another instance's.
 */
export function fieldGroupWriteAccessOf(
  caller: {
    overrideAccess?: boolean;
    user?: Record<string, unknown>;
    authenticatedScope?: AuthenticatedScope;
  },
  visitor?: VisitorGrantsLoader
): FieldGroupWriteAccess {
  return {
    overrideAccess: caller.overrideAccess === true,
    user: caller.user,
    authenticatedScope: caller.authenticatedScope,
    visitor,
  };
}

/**
 * Parameters for saving component data as part of a parent entry operation.
 */
export interface SaveComponentDataParams {
  /** UUID of the parent entry */
  parentId: string;

  /** Database table name of the parent entity (e.g., 'dc_pages', 'single_homepage') */
  parentTable: string;

  /** Field definitions of the parent entity (to detect component fields) */
  fields: FieldConfig[];

  /** The full data object from the parent entry (contains component field values) */
  data: Record<string, unknown>;

  /**
   * i18n: write locale. When set and an embedded component is localized, its translatable
   * field values are written to the component's companion `_locales` row for this locale
   * (shared fields still go to the main comp_ row). Threaded from the parent entity's write.
   */
  locale?: string;

  /**
   * The parent write's request context, forwarded to the field validators that run on each
   * component instance. Carries `user` when the write is authenticated.
   *
   * A component instance is validated by its own pass, in its own service, against its own
   * field set — the parent entry's validation never reaches inside it. Without this the
   * instance pass runs with an empty context, so a field rule that reads `req.user` cannot
   * tell an authenticated write from an anonymous one and accepts both.
   *
   * The whole record rather than a bare `user`: it is what the validator receives, so
   * anything else the parent write puts on its request travels with it.
   */
  req?: Record<string, unknown>;

  /**
   * The host write's context, for a field type inside an instance that reads
   * through it, as a blocks field does to judge its composition against the
   * component library: the host's entry, operation and connection. A read of
   * the host entry itself is refused ({@link instanceWriteOf}).
   */
  write: EntryWriteContext | NotAnEntryWrite;

  /**
   * Whether the values in `data` are the row's own, carried by an assembled
   * document (a promotion, a go-live merge) rather than sent by this write's
   * caller: the instance pass then leaves a legacy stored fraction alone, as
   * the entry gate judged it. Absent for a caller's own write, whose values
   * the whole-number floor judges like any other.
   */
  assembledFromStorage?: boolean;

  /**
   * Filled with the path of each field whose new instance nobody filled in was left absent:
   * required fields it leaves empty were all that refused it (`judgeOneInstance`). A field of this
   * level by its name; one placed directly in a field's one instance, a level down, as
   * `field.inner` (the validate-only write only). A held change asks the validate-only write for
   * these, judged with the held write's own caller, language and context, and leaves exactly them
   * out.
   */
  absent?: Set<string>;

  /** Who the write is made as; see {@link FieldGroupWriteAccess}. */
  access: FieldGroupWriteAccess;

  /**
   * A restore's write, which stores each instance exactly as given or refuses
   * it: a new instance is stored under the id it was given (a UUID), so every
   * language of a restored document writes the same instances and each keeps
   * the id it had; it takes no defaults; and a value its writer may not set,
   * or a password a write would store as its hash, is refused by name rather
   * than dropped or hashed. Absent for every other write.
   */
  exact?: boolean;

  /**
   * The component `fields` belongs to, where the level is an instance's: its
   * placements' read rules are its own, asked on a removal (`writeNested`).
   * Absent at the entry's own level, whose rules are the host write's entity's.
   */
  componentSlug?: string;

  /**
   * See `assignRepeaterRowIds`'s `malformedIds`: `"keep"` for a write restoring a version, which
   * writes the row ids the version holds, as the entry's own rows keep theirs, and `"renew"` for a
   * copy's. A restore's write (`exact`) keeps them too.
   */
  malformedIds?: MalformedRowIds;

  /**
   * See `assignRepeaterRowIds`'s `alsoHeld`: the row ids a held change being published carries, its
   * instances' included, which the publish writes as the system's own.
   */
  heldRowIds?: () => ReadonlySet<string>;

  /**
   * The companions of what this write removes that its preflight found not there yet, the values
   * still on their field groups' own tables (`pre-migration`), as
   * {@link FieldGroupMutationService.assertLocalizedFieldGroupsWritable} answers them. That verdict
   * is never remembered, and inside the transaction it can't be asked, so the write is handed it:
   * a removal of such a field group is judged from its own rows, which hold every language it has.
   * A companion named nowhere is one this write never judged, and its removal is refused.
   */
  preMigrationCompanions?: ReadonlySet<string>;

  /**
   * The write of the part every language shares, on its own: each instance's
   * shared values and its structures are stored, and no language's text. A
   * text this write holds, or leaves out, inside a group or a repeater says
   * nothing about the one a language keeps there. Absent for every other
   * write, in which a text left out of a group or a row it sends is emptied.
   */
  sharedPartAlone?: boolean;

  /**
   * A publish's record of the ids its pending changes gave new instances and the ids those
   * instances were stored under, shared by each write the publish makes (the shared part's and
   * every language's) and by nothing else. Each language's held change names a new instance by
   * the id it was given; where that id cannot be kept (another document's instance holds it, or
   * the instance replaces a field's one stored instance), the first write stores the instance
   * under a new id and records it here, and every later write of the publish finds it under that
   * id, so the instance is one, carrying every language's text. Held in memory for the one
   * publish: never stored.
   */
  givenIds?: Map<string, string>;
  /**
   * With {@link sharedPartAlone}: whether a language's change goes live in the same publish,
   * carrying the text of the instances the shared part lays down. Left out, it is taken to; `false`
   * where the shared part is published with no language, so a new instance's required translated
   * field is judged here, as nothing else will give it.
   */
  languageGoesWith?: boolean;
}

/** What a field's one instance is saved with, pooled or in a transaction. */
interface SingleInstanceSave {
  parentId: string;
  parentTable: string;
  fieldName: string;
  /** The field holding the instance, which says whether an untouched one counts as absent. */
  placedBy: FieldGroupFieldConfig;
  /** See {@link SaveComponentDataParams.absent}. */
  absent?: Set<string>;
  componentSlug: string;
  data: ComponentInstanceData;
  locale?: string;
  req?: Record<string, unknown>;
  /** See {@link SaveComponentDataParams.write}. */
  write: EntryWriteContext | NotAnEntryWrite;
  /** See {@link SaveComponentDataParams.assembledFromStorage}. */
  assembledFromStorage?: boolean;
}

/**
 * Parameters for deleting all component data when a parent entry is removed.
 */
/**
 * The instance a level down is written beneath: its row's id, the table it is a row of, its field
 * group's fields, and its value, which holds the field groups placed directly in it.
 */
interface NestedParent {
  /** Absent for an instance judged but not stored. */
  id: string | undefined;
  tableName: string;
  fields: FieldConfig[];
  data: Record<string, unknown>;
  /** The component the fields belong to, for its placements' read rules. */
  slug?: string;
}

/** What a write carries down unchanged from one level to the next. */
type NestedWriteParams = Pick<
  SaveComponentDataParams,
  | "locale"
  | "req"
  | "write"
  | "assembledFromStorage"
  | "componentSlug"
  | "absent"
>;

/**
 * One placement a removed instance is stored beneath: the component it hangs
 * from, and the field of it that holds it. A removal asks each placement's
 * read rule with the levels above it, so a refusal names nothing of a
 * placement the writer may not read.
 */
interface RemovedPlacement {
  slug: string;
  placement: string;
}

/** What the cascading delete reads and deletes through: the transaction, or the pooled adapter. */
interface RowStore {
  select<T>(table: string, options: SelectOptions): Promise<T[]>;
  delete(table: string, where: WhereClause): Promise<unknown>;
}

/** Ids per `IN (...)` list, well below every driver's bind-parameter limit. */
const NESTED_ID_CHUNK = 500;

export interface DeleteComponentDataParams {
  parentId: string;
  parentTable: string;
  fields: FieldConfig[];
  /**
   * Fail on a delete the database refused, rather than log it and go on: a
   * restore clears an entry's field groups to put its own in their place, and
   * one left behind would stand beside them. Absent for every other delete.
   */
  strict?: boolean;
}

/**
 * Parameters for {@link FieldGroupMutationService.clearRestoreTargetInTransaction}.
 */
export interface RestoreTargetParams {
  parentId: string;
  parentTable: string;
  fields: FieldConfig[];
  /**
   * Each language's restored document, whose field-group values the restore
   * writes next: the instances it keeps are the ones these hold.
   */
  documents: readonly Record<string, unknown>[];
}

/**
 * One instance a document holds, by where it sits: the table of its field
 * group, its id, and the field of the parent row it fills.
 */
interface HeldInstance {
  tableName: string;
  id: string;
  parentTable: string;
  parentId: string;
  parentField: string;
}

/** The key one instance's place is matched by, held and restored alike. */
function instancePlace(instance: HeldInstance): string {
  return [
    instance.tableName,
    instance.id,
    instance.parentTable,
    instance.parentId,
    instance.parentField,
  ].join("\u0000");
}

/**
 * One component write's scope, for what is read deep inside it.
 *
 * Preparing an instance reads the schemas of the components nested in it. Inside a transaction
 * that read must use the transaction's own connection, `executor`: a pooled read while the
 * transaction holds the only connection waits on itself. `nested` keeps the schemas this write has
 * resolved, by the outer component's fields, so the rows of a repeatable component, which share
 * one schema, resolve it once rather than once each; scoped to the write, so a schema edited
 * between writes is read afresh. Each entry point binds a scope once, so the save paths beneath
 * it, which mirror their pooled twins, need not each carry it.
 */
interface WriteScope {
  executor: unknown;
  /** Who the write is made as, for each instance's own field rules. */
  access: FieldGroupWriteAccess;
  nested: Map<
    readonly FieldConfig[],
    Promise<ComponentFieldResolver | undefined>
  >;
  /**
   * The stored rows this write has read, by table and id (`storedKey`): an
   * update of one is judged against what its container columns hold, since
   * each is written whole. By table too, since two field groups' tables may
   * each hold a row under the same id.
   */
  stored: Map<string, ComponentRow>;
  /** The language the write is made in, for a translated container's row. */
  locale?: string;
  /** A read on the write's own connection: the pool's, or its transaction's. */
  select: (
    tableName: string,
    options: SelectOptions
  ) => Promise<Record<string, unknown>[]>;
  /** A restore's write: see {@link SaveComponentDataParams.exact}. */
  exact?: boolean;
  /**
   * The field-group placements this write sits under, the entry's field first
   * and each level's field after it. A removal asks each placement's read
   * rule, so a refusal about what the write removes names nothing of a
   * placement the writer may not read (`removedInstanceIssues`).
   */
  placements: string[];
  /**
   * The entity each placement of `placements` is declared on, level by level:
   * the entry's own at the root, and each component's a level down. A
   * placement's read rule is asked of the entity that declares it.
   */
  placementEntities: {
    kind: "collection" | "single" | "fieldGroup";
    slug: string;
  }[];
  /** See {@link SaveComponentDataParams.malformedIds}. */
  malformedIds?: MalformedRowIds;
  /** See {@link SaveComponentDataParams.heldRowIds}. */
  heldRowIds?: () => ReadonlySet<string>;
  /** See {@link SaveComponentDataParams.preMigrationCompanions}. */
  preMigrationCompanions?: ReadonlySet<string>;
  /** See {@link SaveComponentDataParams.sharedPartAlone}. */
  sharedPartAlone?: boolean;
  /** See {@link SaveComponentDataParams.givenIds}. */
  givenIds?: Map<string, string>;
  /** See {@link SaveComponentDataParams.languageGoesWith}. */
  languageGoesWith?: boolean;
  /**
   * Whether the instances written are placed, at any depth, in one put in place of a field's one
   * stored instance: each it creates stands in for what the stored one held, and is judged by its
   * field group's update rules as well as its create rules (`asUnderReplacement`).
   */
  underReplacement?: boolean;
  /**
   * The instances the list or zone being saved keeps, by field group: their
   * translations are read together, once, the first time one of them is
   * judged against the languages it is stored in (`translationsOf`).
   */
  keptTranslations?: Map<string, KeptTranslations>;
}

/** How {@link FieldGroupMutationService.storedInstance} reads a stored instance's translations. */
interface StoredRead {
  /**
   * Every translated value, a plain one included, as a field rule reads them;
   * otherwise only where a container is translated, which is all the
   * restoring of containers reads.
   */
  everyTranslated?: boolean;
  /**
   * Its row in the write's language, taken from the one read of the
   * translations the list or zone being saved keeps (`translationsOf`), as
   * its drops are judged: read alone otherwise.
   */
  kept?: boolean;
}

/** A list's or a zone's kept instances of one field group; see `WriteScope.keptTranslations`. */
interface KeptTranslations {
  /** Those not judged yet. */
  pending: Set<string>;
  /** Their companion rows by instance, once the first of them asked. */
  read?: Map<string, Record<string, unknown>[]>;
}

const writeScope = new AsyncLocalStorage<WriteScope>();

/** A stored field group's slug, table and fields, as the registry lists them on a connection. */
type StoredDefinition = Awaited<
  ReturnType<FieldGroupRegistryService["getAllDefinitionsOn"]>
>[number];

/**
 * The fields of each instance this write created that took their declared default, by name. The
 * write of the shared part alone stores no language's text, but a new instance's translated
 * defaults are its own, not any language's edit: they go in the default language, as a direct
 * save writes them, or the instance would go live with none.
 */
const defaultedFields = new WeakMap<object, ReadonlySet<string>>();

/**
 * Of an instance's translated values, by column, those its own declared defaults gave it in this
 * write (`defaultedFields`): none for an instance the write did not create.
 */
function defaultedTextOf(
  companion: Record<string, unknown>,
  localizedFields: readonly { name: string; column: string }[],
  defaulted: ReadonlySet<string> | undefined
): Record<string, unknown> {
  if (defaulted === undefined || defaulted.size === 0) return {};
  return Object.fromEntries(
    localizedFields
      .filter(
        field =>
          defaulted.has(field.name) && Object.hasOwn(companion, field.column)
      )
      .map(field => [field.column, companion[field.column]])
  );
}

/**
 * `work`, the write of what an instance holds in tables of its own, with every instance it creates
 * judged by its update rules too where that instance `replaced` a field's one stored instance, or
 * stands in one that did: a value its update rule keeps from the writer cannot be put there by
 * replacing the instance holding it.
 */
function asUnderReplacement<T>(
  replaced: boolean,
  work: () => Promise<T>
): Promise<T> {
  const scope = writeScope.getStore();
  if (!replaced || scope === undefined || scope.underReplacement === true) {
    return work();
  }
  return writeScope.run({ ...scope, underReplacement: true }, work);
}

/**
 * `instance`, a new one the shared part alone writes, less each translated value it holds empty:
 * that part holds no text, so an empty one is no value given (`textLeft`, none elsewhere).
 */
function withoutEmptyText(
  instance: Record<string, unknown>,
  textLeft: { localizedFieldNames?: ReadonlySet<string> }
): void {
  for (const name of textLeft.localizedFieldNames ?? []) {
    if (instance[name] === null || instance[name] === undefined) {
      delete instance[name];
    }
  }
}

/**
 * The operation an instance's field rules are asked about besides `mode`, the one it is written
 * as: `rulesAs` where the save path names one, and "update" for a row created under a replacement
 * (`asUnderReplacement`), which stands in for what the stored instance held. A restore's write
 * judges each instance as it writes it.
 */
function rulesModeOf(
  mode: "create" | "update",
  rulesAs: "update" | undefined
): "create" | "update" {
  const scope = writeScope.getStore();
  if (scope?.exact === true) return mode;
  if (rulesAs !== undefined) return rulesAs;
  return scope?.underReplacement === true && mode === "create"
    ? "update"
    : mode;
}

/**
 * How one instance is judged: as the save path asks, or, in a restore's write
 * ({@link SaveComponentDataParams.exact}), by whether the target holds it.
 *
 * An instance the target holds at this place under the id it is given is
 * written over in place, an update, which the restore judged before it wrote
 * anything, against the document the target holds, by the update path's own
 * pass (`keepDeniedAtStoredOnUpdate` and `keepDeniedInstanceValuesAtHeld`),
 * refusing each value that update would keep as held. Its write rules are not
 * run again here (`rules` false): run as a create's, they would refuse what
 * the update allows. Any other instance is one the restore makes, judged as a
 * create. Each is validated whole, as made, since a restore writes it whole.
 */
function judgingOf(
  mode: "create" | "update",
  storedId: string | undefined,
  /** The id the instance was given. */
  givenId: unknown
): {
  mode: "create" | "update";
  storedId: string | undefined;
  rules: boolean;
} {
  if (writeScope.getStore()?.exact !== true) {
    return { mode, storedId, rules: true };
  }
  const held =
    mode === "update" && storedId !== undefined && storedId === givenId;
  return { mode: "create", storedId: undefined, rules: !held };
}

/**
 * How this write treats a row id no text keeps (`assignRepeaterRowIds`'s options): a restore's
 * write (`exact`) and a write restoring a version keep every one, a copy renews one, and any other
 * write refuses one its writer introduced; a publish counts its held change's ids as stored.
 */
function rowIdOptionsInScope(): RowIdOptions {
  const scope = writeScope.getStore();
  return {
    malformedIds:
      scope?.exact === true ? "keep" : (scope?.malformedIds ?? "refuse"),
    alsoHeld: scope?.heldRowIds,
  };
}

/**
 * Refuse, in a restore's write ({@link SaveComponentDataParams.exact}), an
 * instance id that is given but is no UUID: the write keeps only a UUID
 * (`keptInstanceId`) and would store the instance under another id, and each
 * language would make up its own.
 */
function refuseUnkeptInstanceId(instance: ComponentInstanceData): void {
  if (writeScope.getStore()?.exact !== true) return;
  const given = instance.id;
  if (given === undefined || given === null || isUuid(given)) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "id",
        code: "INVALID",
        message:
          "A field group instance's id must be a UUID: a restore keeps the id it is given.",
      },
    ],
  });
}

/**
 * Run `pass` over `instance`; in a restore's write
 * ({@link SaveComponentDataParams.exact}), refuse by path every value it was
 * given that the pass changed, since a restore stores what it was given. A key
 * the pass only added (a repeater row's id) changes nothing given.
 */
async function refusingSilentChanges<T>(
  instance: ComponentInstanceData,
  refusal: { code: string; message: string },
  pass: () => Promise<T>
): Promise<T> {
  if (writeScope.getStore()?.exact !== true) return pass();
  const given = structuredClone(instance);
  const result = await pass();
  const changed = changedPaths(given, instance);
  if (changed.length > 0) {
    throw NextlyError.validation({
      errors: changed.map(path => ({ path, ...refusal })),
    });
  }
  return result;
}

/**
 * The id a new instance is stored under in a restore's write
 * ({@link SaveComponentDataParams.exact}), or in the write of the shared part
 * alone: the one it was given, where that is a UUID, so every language writes
 * the same instance and the instance keeps the id it had. Undefined otherwise,
 * for a new id.
 */
function keptInstanceId(given: unknown): string | undefined {
  const scope = writeScope.getStore();
  // The shared part alone lays down a new instance's structure for each language to write its
  // text onto: under the id the held change gave it, so every language finds it.
  return (scope?.exact === true || scope?.sharedPartAlone === true) &&
    isUuid(given)
    ? given
    : undefined;
}

/** The field an instance is placed in: its parent's row and table, and the field's name. */
interface InstanceOwner {
  parentId: string;
  parentTable: string;
  fieldName: string;
}

/**
 * The key a publish records a given id under (`givenIds`): with the field it was given in, so the
 * same id copied into two fields stands for two instances, each with its own stored id.
 */
function givenIdKey(owner: InstanceOwner, given: string): string {
  return JSON.stringify([
    owner.parentTable,
    owner.parentId,
    owner.fieldName,
    given,
  ]);
}

/**
 * `instance`'s id, made the one an earlier write of the same publish stored it under where it
 * recorded one for the id given (`givenIds`), so this write finds that instance rather than making
 * another. Only a field group instance's own id is read here: an `id` inside its values (a JSON
 * field's, a repeater row's) is the content's and stays as sent.
 */
function withRecordedId(
  instance: ComponentInstanceData,
  owner: InstanceOwner
): string | undefined {
  const given = instance.id;
  if (typeof given !== "string") return given ?? undefined;
  const recorded = writeScope
    .getStore()
    ?.givenIds?.get(givenIdKey(owner, given));
  if (recorded === undefined) return given;
  instance.id = recorded;
  return recorded;
}

/**
 * Every instance of `instances` under the id an earlier write of the same publish stored it
 * under (`withRecordedId`), before the write judges what it leaves out: a later language's save
 * sends the id first given, and read as that, the instance the first write stored would be
 * judged removed although this write keeps it. An entry that is no instance (a cleared one-block
 * zone's `null`) holds no id and is passed over, as the write passes it over.
 */
function withRecordedIds(
  instances: readonly ComponentInstanceData[],
  owner: InstanceOwner
): void {
  for (const instance of instances as readonly unknown[]) {
    if (typeof instance !== "object" || instance === null) continue;
    withRecordedId(instance as ComponentInstanceData, owner);
  }
}

function newWriteScope(
  executor: unknown,
  access: FieldGroupWriteAccess,
  connection: Pick<
    WriteScope,
    | "locale"
    | "select"
    | "exact"
    | "malformedIds"
    | "heldRowIds"
    | "preMigrationCompanions"
    | "sharedPartAlone"
    | "givenIds"
    | "languageGoesWith"
  >
): WriteScope {
  // One grants resolver for the whole write, read on its own connection, so
  // every instance it judges reads the caller's roles once.
  const grants =
    access.grants ??
    callerAccessGrants(
      access.user,
      access.authenticatedScope,
      executor,
      access.visitor
    );
  return {
    executor,
    access: { ...access, grants },
    nested: new Map(),
    stored: new Map(),
    placements: [],
    placementEntities: [],
    ...connection,
  };
}

/**
 * What a write takes of one field-group field's stored instances, and those
 * it keeps, each a level whose own field groups it may take from in turn.
 */
interface LevelChange {
  removed: RemovedInstance[];
  kept: KeptInstance[];
}

/** One parent of a level of the removal discovery: its own fields, as sent. */
interface DiscoveryParent {
  parentId: string;
  parentTable: string;
  fields: FieldConfig[];
  data: Record<string, unknown>;
}

/**
 * The stored rows one parent of a discovery level holds in one field, in their
 * stored order, as the level read them together (`levelRowsOf`).
 */
type LevelRows = (
  tableName: string,
  parentId: string,
  parentTable: string,
  fieldName: string,
  /**
   * Read as a clear reads them (`heldInstancesRows`): a read that failed
   * refuses, rather than answering none.
   */
  strict?: boolean
) => Promise<ComponentRow[]>;

/**
 * One table a discovery level read: its rows filed by parent and field, the
 * refusal of a table that was moved, or the failure of any other read.
 */
type LevelTable =
  | { rows: Map<string, ComponentRow[]> }
  | { refused: Error }
  | { failed: Error };

/** What a discovery level reads of one field-group table beneath one parent table. */
interface LevelRead {
  tableName: string;
  parentTable: string;
  parentIds: Set<string>;
  fieldNames: Set<string>;
}

/** A level read's key: a field-group table, beneath one parent table. */
function levelKey(tableName: string, parentTable: string): string {
  return JSON.stringify([tableName, parentTable]);
}

/** Where a level read files a row: its parent and the parent's field. */
function heldPlace(parentId: string, fieldName: string): string {
  return JSON.stringify([parentId, fieldName]);
}

/**
 * Every row of `read.tableName` beneath one of `read.parentIds` in
 * `read.parentTable`, in one of `read.fieldNames`, in their stored order: in
 * chunks of {@link NESTED_ID_CHUNK} ids, on the pool.
 */
async function rowsHeldAll(
  store: RowStore,
  read: LevelRead
): Promise<ComponentRow[]> {
  const ids = [...read.parentIds];
  const found: ComponentRow[] = [];
  for (let at = 0; at < ids.length; at += NESTED_ID_CHUNK) {
    found.push(
      ...(await store.select<ComponentRow>(read.tableName, {
        where: {
          and: [
            {
              column: STORAGE_FORMAT.columns.parentTable,
              op: "=",
              value: read.parentTable,
            },
            {
              column: STORAGE_FORMAT.columns.parentField,
              op: "IN",
              value: [...read.fieldNames],
            },
            {
              column: STORAGE_FORMAT.columns.parentId,
              op: "IN",
              value: ids.slice(at, at + NESTED_ID_CHUNK),
            },
          ],
        },
        orderBy: INSTANCE_ORDER,
      }))
    );
  }
  return found;
}

/** `rows` by where a level read files each: its parent and the parent's field. */
function filedByPlace(rows: ComponentRow[]): Map<string, ComponentRow[]> {
  const byPlace = new Map<string, ComponentRow[]>();
  for (const row of rows) {
    const place = heldPlace(
      String(row[STORAGE_FORMAT.columns.parentId]),
      String(row[STORAGE_FORMAT.columns.parentField])
    );
    byPlace.set(place, [...(byPlace.get(place) ?? []), row]);
  }
  return byPlace;
}

/** A kept instance as a level of the removal discovery: its own fields, as sent. */
function keptLevel(kept: KeptInstance): DiscoveryParent {
  return {
    parentId: kept.storedId,
    parentTable: kept.tableName,
    fields: kept.fields,
    data: kept.sent,
  };
}

/** `rows` of `tableName`, each noted on the current write's scope by its table and id. */
function rememberStored(
  rows: ComponentRow[],
  tableName: string
): ComponentRow[] {
  const stored = writeScope.getStore()?.stored;
  for (const row of rows) stored?.set(storedKey(tableName, row.id), row);
  return rows;
}

/** Where `WriteScope.stored` keeps a row: its table and its id. */
function storedKey(tableName: string, id: string): string {
  return JSON.stringify([tableName, id]);
}

/**
 * The container fields (groups and repeaters) of a stored instance's values, by
 * field name and opened, or nothing when it holds none.
 */
function storedContainers(
  instance: Record<string, unknown>,
  fields: readonly FieldConfig[]
): Record<string, unknown> | undefined {
  const found: Record<string, unknown> = {};
  // A named group or repeater inside a group with no name is a column of this row too
  // (`fieldsStoredOnRow`), so its stored value is found as one beside the group is.
  for (const field of fieldsStoredOnRow(fields)) {
    const name = containerName(field);
    if (name === undefined) continue;
    const value = parsedColumn(instance[name]);
    if (value !== undefined) found[name] = value;
  }
  return Object.keys(found).length > 0 ? found : undefined;
}

/**
 * Every value an instance's own row holds of `fields`, by field name, as a row read through its
 * registered table has them: a container opened from its JSON column, any other value as stored, a
 * null as null, as a read of it serves them.
 */
function storedFieldValues(
  row: Record<string, unknown> | undefined,
  fields: readonly FieldConfig[]
): Record<string, unknown> {
  const found: Record<string, unknown> = {};
  if (!row) return found;
  for (const field of fieldsStoredOnRow(fields)) {
    const name = (field as { name?: unknown }).name;
    if (typeof name !== "string") continue;
    const column = row[name];
    const value =
      column === null || containerName(field) === undefined
        ? column
        : parsedColumn(column);
    if (value !== undefined) found[name] = value;
  }
  return found;
}

/** A field's name where it is a group or repeater, which holds fields. */
function containerName(field: FieldConfig): string | undefined {
  const { name, fields } = field as { name?: unknown; fields?: unknown };
  return typeof name === "string" && Array.isArray(fields) ? name : undefined;
}

/** A JSON column's value as a container, or nothing where it holds none. */
function parsedColumn(value: unknown): unknown {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return parsed !== null && typeof parsed === "object" ? parsed : undefined;
}

/**
 * Where the password walk follows the field groups an instance holds inline:
 * the resolver of their fields, or none where its containers hold none.
 */
function reachOf(nested: ComponentFieldResolver | undefined): FieldGroupReach {
  return nested ? { fieldsOf: nested } : NO_FIELD_GROUPS;
}

/**
 * Judge `instance` with its container columns' denied children kept at their
 * stored values, in place: a container column is written whole, so a denied
 * child removed from the update would be erased from the row, where a denied
 * top-level field keeps its value by not being written. A child the writer may
 * not read, and sends none of, keeps its stored value too.
 */
async function keepContainersAtStored(
  instance: Record<string, unknown>,
  stored: Record<string, unknown>,
  judge: (data: Record<string, unknown>) => Promise<void>,
  unread: UnreadValues | undefined,
  /** What the schema says of the instance's fields, so each instance in them is told by its field. */
  definitions: ShapeDefinitions
): Promise<void> {
  const { kept } = await keepDeniedAtStored({
    update: instance,
    stored,
    applyRules: judge,
    unread,
    definitions,
  });
  for (const key of Object.keys(instance)) delete instance[key];
  Object.assign(instance, kept);
}

function isFieldGroupField(field: FieldConfig): field is FieldGroupFieldConfig {
  return isFieldGroupFieldType(field.type);
}

/** A field's stored instances by id, each with the table it is stored in. */
function storedById(
  byTable: ReadonlyMap<string, readonly ComponentRow[]>
): Map<string, { row: ComponentRow; tableName: string }> {
  return new Map(
    [...byTable].flatMap(([tableName, rows]) =>
      rows.map(row => [row.id, { row, tableName }] as const)
    )
  );
}

/**
 * The component instances a dynamic-zone payload actually contains.
 *
 * A repeatable zone sends an array; a non-repeatable one — the supported default — sends a
 * single object, or the list of one a read gives it in (`instanceHeld`). The pre-transaction check and the write itself both need this answer, and
 * mirroring the normalisation by hand in each is what let them drift: the check read a
 * non-repeatable object as "no instances", so that slug's readiness was never resolved, and the
 * write then went looking for a companion table from inside the transaction. That is precisely
 * the failure the check exists to prevent.
 *
 * Deriving it once means the two cannot disagree about what a payload holds.
 */
function resolveZoneInstances(
  field: FieldGroupFieldConfig,
  value: unknown
): ComponentInstanceData[] {
  const raw = field.repeatable ? value : [instanceHeld(value)];
  return Array.isArray(raw) ? (raw as ComponentInstanceData[]) : [];
}

/**
 * The field groups a field's present value writes, each with the instance it writes when that is
 * an object: what the preflight judges, read as `saveComponentData` dispatches it.
 *
 * Its precedence is mirrored exactly: a field carrying both `components` and `component` is
 * written as a dynamic zone, so deciding `component` first here would judge a type the write never
 * touches. For a zone the type travels per instance, so the PAYLOAD decides what is written, not
 * the field's list of permitted types; walking that list instead would refuse a good save whenever
 * some other permitted type happened to be missing its companion. Each type is read through the
 * same reader the write uses: an instance the write recognises but this did not would skip the
 * check and fail later, inside the transaction or at the driver. A single field group is judged
 * whatever its value's shape, as before; only an object holds field groups of its own.
 */
function instancesWrittenBy(
  field: FieldGroupFieldConfig,
  value: unknown
): { slug: string; instance: Record<string, unknown> | undefined }[] {
  const written: {
    slug: string;
    instance: Record<string, unknown> | undefined;
  }[] = [];
  const objectOrNone = (item: unknown) =>
    isPlainObject(item) ? item : undefined;
  if (field.components && field.components.length > 0) {
    for (const instance of resolveZoneInstances(field, value)) {
      const type = readFieldGroupType(instance);
      if (type !== undefined && field.components.includes(type)) {
        written.push({ slug: type, instance: objectOrNone(instance) });
      }
    }
  } else if (field.component) {
    const instances = resolveZoneInstances(field, value);
    if (instances.length === 0) {
      written.push({ slug: field.component, instance: undefined });
    }
    for (const instance of instances) {
      written.push({ slug: field.component, instance: objectOrNone(instance) });
    }
  }
  return written;
}

/**
 * What an instance's validation names as its write: the host write seen
 * through {@link instanceWriteOf}, or no entry write where its caller
 * deliberately makes none. A caller the compiler did not check, naming
 * neither, hands the instance's types neither, and a type judging who writes
 * refuses it.
 */
function instanceValidationWrite(
  write: EntryWriteContext | NotAnEntryWrite,
  componentFields: readonly FieldConfig[]
): { write: JudgedEntryWrite | NotAnEntryWrite } {
  // Handed on as it came, missing, past the type it was declared with:
  // validation reads a missing write as naming neither, and a type judging
  // who writes refuses it.
  const unchecked = write as typeof write | undefined;
  if (unchecked === undefined) return { write: unchecked as never };
  if (isNotAnEntryWrite(write)) return { write: NOT_AN_ENTRY_WRITE };
  return {
    write: instanceWriteOf(
      write,
      new Set(
        componentFields.flatMap(field =>
          typeof field.name === "string" ? [field.name] : []
        )
      ),
      writeScope.getStore()?.access,
      writeScope.getStore()?.executor
    ),
  };
}

/** An instance's drop judgement, narrowed to the update it judges. */
type JudgeableDropTarget = {
  mode: "update";
  slug: string;
  storedId: string;
  nested: ComponentFieldResolver | undefined;
  req: Record<string, unknown>;
  write: EntryWriteContext;
};

/**
 * The write an instance's dropped containers are judged in, where the
 * instance updates a stored one and its write is an entry write; nowhere
 * otherwise.
 */
function judgeableDropTarget(at: {
  mode: "create" | "update";
  slug: string | undefined;
  storedId: string | undefined;
  nested: ComponentFieldResolver | undefined;
  req: Record<string, unknown>;
  write: EntryWriteContext | NotAnEntryWrite;
}): JudgeableDropTarget | undefined {
  const host = at.write as EntryWriteContext | NotAnEntryWrite | undefined;
  if (
    at.mode !== "update" ||
    at.slug === undefined ||
    at.storedId === undefined ||
    host === undefined ||
    isNotAnEntryWrite(host)
  ) {
    return undefined;
  }
  return {
    mode: at.mode,
    slug: at.slug,
    storedId: at.storedId,
    nested: at.nested,
    req: at.req,
    write: host,
  };
}

/** The named containers `values` holds, as the stored reader hands them. */
function heldContainers(
  values: Record<string, unknown>,
  names: readonly string[]
): ReadonlyMap<string, PluginStoredValue> {
  return new Map(
    names.flatMap(name =>
      Object.hasOwn(values, name)
        ? [[name, { kind: "value" as const, value: values[name] }] as const]
        : []
    )
  );
}

/**
 * `instance` as the write of the shared part alone stores it, against one
 * stored form of it: each container `shapes` names, its sent structure and
 * shared values with the text `stored` holds for each row it keeps laid back
 * over them, as that write keeps it. A row it removes takes its text, and is
 * judged dropped as before; a text it does not send is not.
 */
function withKeptText(
  instance: ComponentInstanceData,
  stored: Record<string, unknown>,
  shapes: ReadonlyMap<string, SharedStructureShape>
): ComponentInstanceData {
  const judged: ComponentInstanceData = { ...instance };
  for (const [name, shape] of shapes) {
    if (instance[name] === undefined || !Object.hasOwn(instance, name)) {
      continue;
    }
    judged[name] = assembleSharedStructure(
      instance[name],
      [overlayOf(stored[name], shape)],
      shape
    );
  }
  return judged;
}

/**
 * The drops one stored form of the instance judges, as the writer may see
 * them: in another language only what the update removes.
 */
async function variantDropIssues(
  instance: ComponentInstanceData,
  fields: FieldConfig[],
  at: {
    nested: ComponentFieldResolver | undefined;
    req: Record<string, unknown>;
    write: EntryWriteContext;
  },
  values: Record<string, unknown>,
  locale: string | undefined,
  names: readonly string[],
  ownHeld: ReadonlyMap<string, PluginStoredValue> | undefined
): Promise<ValidationIssue[]> {
  const held = heldContainers(values, names);
  const dropped = droppedFields(
    instance,
    fields,
    held,
    at.nested,
    locale === undefined ? undefined : ownHeld
  );
  return validateDroppedFields(
    // In another language only what the update removes is taken.
    locale === undefined ? dropped : dropped.filter(d => d.structural),
    {
      mode: "update",
      req: at.req,
      ...(at.nested === undefined ? {} : { componentFields: at.nested }),
      ...instanceValidationWrite(at.write, fields),
    },
    instance,
    storedDocument(held),
    locale
  );
}

/**
 * The host write's context as a field inside one of its field-group
 * instances sees it: the same entry, operation, language, payload, connection
 * and library reads, except a read of the host's own field named as one of
 * the instance's.
 *
 * A stored read names a top-level field of the entry it reads, so a field of
 * the instance reading its own baseline that way would reach the host's own
 * field of the same name: another value, of another document, already written
 * in this transaction. A lock judged against that could pass a change the
 * instance's own value never allowed. So that read answers that nothing is
 * stored, which is true of the instance: the field judges against its starting
 * value alone, failing closed. Refusing the read instead would fail every save
 * of a field group holding a locked block, since a failed stored read fails
 * the write. A read of any other field of the host is the host's own read.
 */
export function instanceWriteOf(
  host: EntryWriteContext,
  /** The instance's own field names: the reads that would mistake the host's. */
  ownFields: ReadonlySet<string>,
  /**
   * Who the instance's write is made as: the access the entry's write hands
   * its field-group save, so a validator inside the instance is told the
   * caller the entry's own fields are, from the same grants.
   */
  access?: FieldGroupWriteAccess,
  /**
   * The connection the instance is written on: the host write's transaction,
   * where `caller.can` is answered, or none on a pooled write.
   */
  executor?: unknown
): JudgedEntryWrite {
  return {
    ...host,
    // The access the entry's write hands its field-group save, else the
    // caller the host write names. A write that names neither is judged as
    // one nobody signed in makes, refused whatever only some callers may
    // change, never let through as trusted.
    caller:
      access === undefined
        ? (host.caller ?? fieldWriteCaller({}, executor))
        : fieldWriteCaller(access, executor),
    inFieldGroup: true,
    readStored: (allowedType, target) =>
      ownFields.has(topLevelName(target.field)) && readsTheHost(host, target)
        ? Promise.resolve({ kind: "absent" as const })
        : host.readStored(allowedType, target),
    // The same rule for each entry read: the host's own entry is left out of
    // the read, so its answer holds nothing for it, and every other entry is
    // the host's own read.
    readStoredOf: (allowedType, target) =>
      host.readStoredOf(
        allowedType,
        ownFields.has(topLevelName(target.field)) &&
          host.kind === "collection" &&
          target.collection === host.slug
          ? { ...target, ids: target.ids.filter(id => id !== host.id) }
          : target
      ),
  };
}

/**
 * The top-level field a stored read's field path starts at: `settings` for
 * `settings.content`, `rows` for `rows[0].content`, the name itself for a
 * top-level field. A field nested in an instance's group or repeater reads
 * by such a path, and it is still the instance's own.
 */
function topLevelName(path: string): string {
  return path.split(/[.[]/, 1)[0] ?? path;
}

/**
 * Whether a stored read names the host document itself: the same collection
 * entry by id, or the same single, which has one document and is named by its
 * slug alone.
 */
function readsTheHost(
  host: EntryWriteContext,
  target: Parameters<EntryWriteContext["readStored"]>[1]
): boolean {
  if (host.kind === "single") {
    return "single" in target && target.single === host.slug;
  }
  return (
    host.id !== undefined &&
    "collection" in target &&
    target.collection === host.slug &&
    target.id === host.id
  );
}

export class FieldGroupMutationService extends BaseService {
  private readonly registryService: FieldGroupRegistryService;

  /** The site's languages as they are now: the source may be the language registry. */
  private get localization(): SanitizedLocalizationConfig | undefined {
    return localizationNow(this.localizationSource);
  }

  constructor(
    adapter: DrizzleAdapter,
    logger: Logger,
    registryService: FieldGroupRegistryService,
    // i18n: when set and an embedded component is localized, translatable field values are
    // routed to the component's companion `comp_<slug>_locales` row for the write locale.
    private readonly localizationSource?: LocalizationSource
  ) {
    super(adapter, logger);
    // Its lookups follow a registry the storage migration moved under this process.
    this.registryService = registryService;
  }

  /**
   * i18n: split a component instance's write into the values that stay on the main comp_
   * table (shared) and the translatable values that belong on the companion row. Returns the
   * companion schema (or null when the component isn't localized) plus the split payloads.
   * The caller writes `main` to the instance row and, after it has the instance id, upserts
   * the companion via {@link upsertLocalizedComponent}.
   */
  private async splitLocalizedComponent(
    meta: DynamicFieldGroupRecord,
    data: Record<string, unknown>,
    locale: string | undefined,
    // Present only on the in-transaction path. Both members travel together by design:
    // inside a transaction the companion's existence must ALREADY be known, because asking
    // again means probing a possibly-absent relation, and on PostgreSQL that aborts the
    // whole transaction. Omitted on the pooled path, which is free to probe.
    tx?: {
      adapter: {
        dialect: SupportedDialect;
        executeQuery<T = unknown>(
          sql: string,
          params?: unknown[]
        ): Promise<T[]>;
      };
      /** The transaction's own handle, which a container's component shape is read on. */
      executor?: unknown;
    }
  ): Promise<{
    schema: ReturnType<typeof buildCompanionSchema>;
    main: Record<string, unknown>;
    companion: Record<string, unknown>;
    /**
     * The structures of the repeaters and groups keeping one structure in every language, as
     * `main` puts them on the row, which every language's overlay is pruned against.
     */
    sharedStructures: SharedStructureWritten[];
    /** Whether the companion physically exists, so callers can reuse it without re-probing. */
    companionExists: boolean;
  }> {
    if (!this.localization || !storesPerLanguage(meta)) {
      return {
        schema: null,
        main: data,
        companion: {},
        sharedStructures: [],
        companionExists: false,
      };
    }
    const schema = buildCompanionSchema({
      slug: meta.slug,
      tableName: meta.tableName,
      fields: meta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: false,
    });
    if (!schema)
      return {
        schema: null,
        main: data,
        companion: {},
        sharedStructures: [],
        companionExists: false,
      };
    // Resolve existence BEFORE splitting. Splitting first and then discovering the
    // companion is absent strands the translatable values: they leave the main payload
    // and the upsert that would have taken them is skipped, so the write reports success
    // having saved nothing. Resolving here also means any refusal is raised before the
    // caller opens its transaction, so it leaves exactly as raised rather than through
    // the adapter's error classification, which rewraps anything that is not already a
    // `DatabaseError`.
    //
    // Inside a transaction the answer is READ, never resolved. Resolving issues a query, and a
    // query against a missing relation aborts the entire transaction on PostgreSQL — after which
    // the fallback write that follows dies with `current transaction is aborted`.
    //
    // An unknown answer there means "not usable", never "provisioned". The two are not equally
    // safe to guess wrong: not-usable takes the fallback, which writes to the main table and fails
    // loudly there if the columns are gone, whereas guessing provisioned splits the values out and
    // upserts into a table that may not exist — reintroducing the abort this avoids.
    // `assertLocalizedFieldGroupsWritable` has already resolved every slug this payload writes, so
    // an unknown answer here also means the two paths have drifted.
    const readiness = tx
      ? cachedCompanionReadiness(this.adapter, schema.companionTableName)
      : await resolveCompanionReadiness(this.adapter, {
          companionTableName: schema.companionTableName,
          mainTableName: meta.tableName,
          localizedColumns: schema.localizedFields.map(f => f.column),
        });
    const companionExists = readiness === "ready";
    if (!companionExists) {
      const writeLocale = resolveRequestedLocale(this.localization, locale);
      if (writeLocale !== this.localization.defaultLocale) {
        throw NextlyError.conflict({
          reason: "state",
          message: companionNotReadyMessage("field group"),
          logContext: {
            cause: "localized-write-without-companion",
            fieldGroupTable: schema.companionTableName,
            locale: writeLocale,
          },
        });
      }
      // Default language keeps the pre-companion fallback — but only where it can
      // actually work. A field group whose main `comp_*` table never had these
      // columns (localized from creation, or already migrated) would otherwise take
      // this branch and hand the values to a table with nowhere to put them, which
      // fails at the driver as a 500. Refusing turns that into an answer the caller
      // can act on.
      // `broken` is the state where the fallback has nowhere to land. Only the pooled path can
      // reach that verdict: inside a parent transaction readiness is whatever was resolved before
      // it opened, and that pass has already refused this payload if the fallback was impossible.
      if (readiness === "broken") {
        throw NextlyError.conflict({
          reason: "state",
          message: companionNotReadyMessage("field group"),
          logContext: {
            cause: "localized-write-without-companion",
            fieldGroupTable: schema.companionTableName,
            locale: writeLocale,
          },
        });
      }
      return {
        schema: null,
        main: data,
        companion: {},
        sharedStructures: [],
        companionExists,
      };
    }
    // A container placing a component is split by its component's fields, read on the write's
    // own handle (`withComponentShapes`), as a collection's and a Single's write are: split by
    // its own text alone, the component's text would stay in the shared structure, and a save in
    // one language would overwrite what every language reads. The shapes go back with the schema,
    // so what the caller prunes and reads goes by them too.
    const localizedFields = await withComponentShapes(
      schema.localizedFields,
      tx?.executor
    );
    const shaped = { ...schema, localizedFields };
    const { main, companion, sharedStructures } = splitLocalizedWrite(
      data,
      localizedFields,
      "name"
    );
    // The main row goes through serializeComponentRow, but the companion is upserted directly.
    // Serialize the companion values the same way so a JSON-backed localized field (richText/
    // group/json) is JSON-stringified and a Date is stored as text, not written as a raw object.
    // The shared part alone writes no language's text: only a new instance's own defaults, which
    // go in the default language (`defaultedFields`).
    const written =
      writeScope.getStore()?.sharedPartAlone === true
        ? defaultedTextOf(companion, localizedFields, defaultedFields.get(data))
        : companion;
    return {
      schema: shaped,
      main,
      companion: this.serializeCompanionValues(written, shaped, meta.fields),
      sharedStructures,
      companionExists,
    };
  }

  /**
   * Validation options that leave a translated field's `required` to the languages, where the
   * write is of the shared part alone (`sharedPartAlone`), which stores no text; none otherwise.
   */
  private async textLeftToLanguages(slug: string | undefined): Promise<
    | {
        localizedFieldNames: ReadonlySet<string>;
        enforceLocalizedRequired: false;
      }
    | Record<string, never>
  > {
    const scope = writeScope.getStore();
    if (scope?.sharedPartAlone !== true || !this.localization || !slug) {
      return {};
    }
    const meta = await this.registryService.getComponent(slug, scope.executor);
    const names = translatedFieldNames(meta, this.adapter.dialect);
    return names
      ? { localizedFieldNames: names, enforceLocalizedRequired: false }
      : {};
  }

  /**
   * Serialize a localized component's companion payload (keyed by snake_case column) so its
   * values match the storage form serializeComponentRow produces for the main row: object
   * values for JSON-backed fields become JSON strings; Date values become ISO strings.
   */
  private serializeCompanionValues(
    companion: Record<string, unknown>,
    schema: NonNullable<ReturnType<typeof buildCompanionSchema>>,
    fields: FieldConfig[]
  ): Record<string, unknown> {
    const fieldByColumn = new Map<string, FieldConfig>();
    for (const lf of schema.localizedFields) {
      const field = fields.find(f => "name" in f && f.name === lf.name);
      if (field) fieldByColumn.set(lf.column, field);
    }
    const out: Record<string, unknown> = {};
    for (const [column, value] of Object.entries(companion)) {
      const field = fieldByColumn.get(column);
      if (value instanceof Date) {
        out[column] = value.toISOString();
      } else if (field && shouldTreatAsJson(field)) {
        // Same encoder as the main row: a companion holds the localized subset
        // of the same fields, so a scalar JSON document has to be written the
        // same way on both sides or a translation reads back differently from
        // the value it was translated from.
        out[column] = toJsonColumnValue(decimalTextAsNumbers(value, field));
      } else {
        out[column] = value;
      }
    }
    return out;
  }

  /**
   * i18n: upsert a component instance's translatable values into its companion for `locale`.
   * The write goes through `writeAdapter` so both the direct adapter and a transaction
   * context (which exposes the same `dialect` + raw `execute`) are supported.
   */
  private async upsertLocalizedComponent(
    schema: NonNullable<ReturnType<typeof buildCompanionSchema>>,
    instanceId: string,
    companionData: Record<string, unknown>,
    locale: string | undefined,
    writeAdapter: {
      dialect: SupportedDialect;
      executeQuery<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
    } = this.adapter,
    overlays?: {
      /** The structures the write put on the instance's row. */
      written: readonly SharedStructureWritten[];
      /** The instance's row before the write, which tells an instance inside that changed type. */
      before?: Readonly<Record<string, unknown>>;
      /** The write's transaction; left out, the pool. */
      tx?: TransactionContext;
    }
  ): Promise<void> {
    const writeLocale =
      Object.keys(companionData).length > 0
        ? resolveRequestedLocale(this.localization!, locale)
        : undefined;
    if (writeLocale !== undefined) {
      await upsertCompanionRow(
        writeAdapter,
        schema.companionTableName,
        instanceId,
        writeLocale,
        companionData
      );
    }
    // A repeater's or group's structure is one for every language, so the translations of the rows
    // the write removed go from every language's overlay with it, as a collection's do.
    if (overlays && overlays.written.length > 0) {
      await pruneOverlaysOfRemovedRows(
        overlays.tx ?? {
          getDrizzle: <T = unknown>() => this.adapter.getDrizzle<T>(),
          execute: <T = unknown>(sql: string, params?: SqlParam[]) =>
            this.adapter.executeQuery<T>(sql, params),
        },
        this.adapter.dialect,
        {
          companionTable: schema.table,
          companionTableName: schema.companionTableName,
          parentId: instanceId,
          written: withStructuresBefore(overlays.written, overlays.before),
          writtenLocales: writeLocale === undefined ? [] : [writeLocale],
        }
      );
    }
  }

  /** Wrap a transaction context as a companion write adapter (raw execute within the tx). */
  private txWriteAdapter(tx: TransactionContext): {
    dialect: SupportedDialect;
    executeQuery<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  } {
    return {
      dialect: this.adapter.dialect,
      executeQuery: <T = unknown>(sql: string, params?: unknown[]) =>
        tx.execute<T>(sql, params as never),
    };
  }

  /**
   * Walk a payload's field-group fields with their references resolved.
   *
   * Both save paths — pooled and in-transaction — iterate the same fields the
   * same way: resolve the references at the boundary (a migrated definition
   * carries them under `fieldGroup` / `fieldGroups`, which the readers below
   * do not open), skip an absent value, clear on null, and hand a present
   * value to the path's own write. One iteration is what keeps the two paths
   * from drifting about what a payload holds.
   */
  private async eachFieldGroupWrite(
    fields: FieldConfig[],
    data: Record<string, unknown>,
    handlers: {
      clear: (field: FieldGroupFieldConfig) => Promise<void>;
      save: (field: FieldGroupFieldConfig, fieldData: unknown) => Promise<void>;
    }
  ): Promise<void> {
    for (const f of this.storedFieldGroupFields(fields)) {
      const fieldData = data[f.name];

      if (fieldData === undefined) continue;
      // The placement is on the chain for as long as its write runs, so a
      // removal it asks about knows where it sits (`refuseRemovedInstances`).
      const scope = writeScope.getStore();
      scope?.placements.push(f.name);
      try {
        // On update, null means "clear this field" — delete existing instances
        if (fieldData === null) {
          await handlers.clear(f);
          continue;
        }
        refuseNonObjects(f, fieldData);
        await handlers.save(f, fieldData);
      } finally {
        scope?.placements.pop();
      }
    }
  }

  /**
   * Save component data for all component fields of a parent entry.
   */
  async saveComponentData(params: SaveComponentDataParams): Promise<void> {
    // A pooled write reads pooled; the scope still shares what it resolves; see `writeScope`.
    const connection = {
      locale: params.locale,
      select: (tableName: string, options: SelectOptions) =>
        this.adapter.select<Record<string, unknown>>(tableName, options),
      malformedIds: params.malformedIds,
      heldRowIds: params.heldRowIds,
    };
    await writeScope.run(
      newWriteScope(undefined, params.access, connection),
      () => this.writeFieldGroupsPooled(params)
    );
  }

  /**
   * {@link writeFieldGroupsInTx} for the pooled write: one level's field groups, an entry's or,
   * a level down, an instance's, inside the write scope the entry's write opened.
   */
  private async writeFieldGroupsPooled(
    params: Omit<SaveComponentDataParams, "access">
  ): Promise<void> {
    const { parentId, parentTable, fields, data, locale, req, write } = params;
    const { assembledFromStorage, absent } = params;
    // The level's entity is on the chain for as long as the level writes, so
    // a removal here can ask every placement above it by its own entity.
    const scope = writeScope.getStore();
    scope?.placementEntities.push(
      params.componentSlug !== undefined
        ? { kind: "fieldGroup", slug: params.componentSlug }
        : write === undefined || isNotAnEntryWrite(write)
          ? { kind: "collection", slug: "" }
          : { kind: write.kind, slug: write.slug }
    );
    try {
      await this.eachFieldGroupWrite(fields, data, {
        clear: async f => {
          await this.refuseClearing(write, f, { parentId, parentTable }, req);
          await this.deleteFieldComponentData(parentId, parentTable, f.name, f);
        },
        save: async (f, fieldData) => {
          if (f.components && f.components.length > 0) {
            await this.saveMultiComponents({
              parentId,
              parentTable,
              fieldName: f.name,
              field: f,
              data: fieldData,
              locale,
              req,
              write,
              assembledFromStorage,
              absent,
            });
          } else if (f.component) {
            if (f.repeatable) {
              await this.saveRepeatableComponents({
                parentId,
                parentTable,
                fieldName: f.name,
                componentSlug: f.component,
                data: fieldData,
                locale,
                req,
                write,
                assembledFromStorage,
              });
            } else {
              await this.saveSingleComponent({
                parentId,
                parentTable,
                fieldName: f.name,
                placedBy: f,
                componentSlug: f.component,
                data: fieldData as ComponentInstanceData,
                locale,
                req,
                write,
                assembledFromStorage,
                absent,
              });
            }
          }
        },
      });
    } finally {
      scope?.placementEntities.pop();
    }
  }

  /**
   * Answer, BEFORE the caller opens its transaction, whether every localized field group in
   * this payload can actually be written.
   *
   * Two reasons it cannot wait until the write itself. The probes borrow a connection from the
   * pool, so running them inside the parent transaction waits for a connection that cannot be
   * released until that transaction finishes; and answering here keeps a refusal exactly as
   * raised, rather than passing it through the adapter's error classification on the way out of
   * a transaction callback, which rewraps anything that is not already a `DatabaseError`.
   *
   * Idempotent and read-only — it resolves readiness and writes nothing to the database.
   *
   * Returns nothing. What it leaves behind is a resolved readiness verdict for every field-group
   * type this payload writes, which the in-transaction path then reads rather than asking for. An
   * explicit map used to carry that answer through three services and every intermediate helper;
   * the verdict is the same fact, kept where the question is asked.
   *
   * `parentId` and `parentTable` name the stored entity the payload writes, when there is one:
   * given them, the removals the write would make are discovered here too, and the companions of
   * everything they take resolved beside the payload's own (`warmRemovalReadiness`) — a component
   * no current definition places is reached only through stored rows, and inside the transaction
   * there is no asking. A create has no stored entity yet and so removes nothing; the warm-only
   * callers pass neither.
   *
   * Answers the companions of what the write removes found not there yet, their values still on
   * their field groups' own tables: a verdict never remembered, so the caller hands it to the write
   * in its transaction (`SaveComponentDataParams.preMigrationCompanions`). None where it removes
   * nothing.
   */
  async assertLocalizedFieldGroupsWritable(
    params: Pick<SaveComponentDataParams, "fields" | "data" | "locale"> &
      Partial<Pick<SaveComponentDataParams, "parentId" | "parentTable">>
  ): Promise<ReadonlySet<string>> {
    if (!this.localization) return new Set();
    await this.preflightLocalizedLevel(params.fields, params.data, {
      locale: params.locale,
      warmed: new Set(),
      judged: new Set(),
    });
    if (params.parentId === undefined || params.parentTable === undefined) {
      return new Set();
    }
    return this.warmRemovalReadiness({
      parentId: params.parentId,
      parentTable: params.parentTable,
      fields: params.fields,
      data: params.data,
    });
  }

  /**
   * One level of {@link assertLocalizedFieldGroupsWritable}: an entry's field groups or, a level
   * down, those placed directly in an instance the payload writes. The write reaches those inside
   * its transaction the same way, where a readiness verdict can only be read, so each level's is
   * resolved here, before it opens.
   */
  private async preflightLocalizedLevel(
    fields: readonly FieldConfig[],
    data: Record<string, unknown>,
    seen: {
      locale: string | undefined;
      /** Field groups whose readiness, and that of all beneath them, is resolved. */
      warmed: Set<string>;
      /** Field groups the payload writes, judged once each. */
      judged: Set<string>;
    }
  ): Promise<void> {
    // The same fields the write walks, references resolved the same way, virtual ones left out:
    // nothing is written for those, so they have no companion to be ready.
    for (const f of this.storedFieldGroupFields(fields)) {
      // Warming comes FIRST, before the payload is consulted at all. A snapshot reads every
      // component the entity holds, at every depth, not the ones this save happens to mention,
      // and it reads them through the caller's transaction where readiness can only be read and
      // never resolved. A field omitted from the payload entirely is the commonest way to reach
      // that state, so skipping it here would leave its components with no verdict and their
      // translated values missing from the durable record.
      //
      // Warming is not refusing. The refusal below still walks only what the payload writes,
      // because a permitted type whose companion is missing must not fail a save that never
      // mentions it.
      for (const permitted of f.components ?? [f.component]) {
        if (typeof permitted !== "string") continue;
        await this.warmReadinessBeneath(permitted, seen.warmed);
      }

      const value = data[f.name];
      if (value === undefined || value === null) continue;
      for (const { slug, instance } of instancesWrittenBy(f, value)) {
        const meta = await this.registryService.getComponentBySlug(slug);
        if (!meta) continue;
        if (!seen.judged.has(slug)) {
          seen.judged.add(slug);
          // Reuse the same split the write performs: it raises the 409 when the companion is
          // missing and the fallback is unavailable, which is exactly the decision needed here —
          // and on the pooled adapter, outside any transaction. Resolving it here is also what
          // the write inside the transaction reads back, so it never has to ask a question that
          // would abort the transaction to answer.
          if (storesPerLanguage(meta)) {
            await this.splitLocalizedComponent(meta, {}, seen.locale);
          }
        }
        // The field groups placed directly in this instance are written a level down, inside the
        // same transaction: judged the same way, from what this instance holds.
        if (instance !== undefined) {
          await this.preflightLocalizedLevel(meta.fields, instance, seen);
        }
      }
    }
  }

  /**
   * Resolve `slug`'s companion readiness and that of every field group placed directly beneath it,
   * at any depth, without judging any. Each is resolved once; a cycle among stored definitions
   * ends at one already resolved.
   */
  private async warmReadinessBeneath(
    slug: string,
    warmed: Set<string>
  ): Promise<void> {
    if (warmed.has(slug)) return;
    warmed.add(slug);
    await this.resolveComponentReadiness(slug);
    const meta = await this.registryService.getComponentBySlug(slug);
    if (!meta) return;
    for (const f of this.storedFieldGroupFields(meta.fields)) {
      for (const permitted of f.components ?? [f.component]) {
        if (typeof permitted !== "string") continue;
        await this.warmReadinessBeneath(permitted, warmed);
      }
    }
  }

  /**
   * Resolve one field group's companion readiness on the pooled connection, without judging it.
   *
   * Warming only: the caller decides what an unusable companion means, and for a type this write
   * does not touch the answer is simply "nothing to do". What matters is that the verdict exists
   * before a transaction opens, because inside one it can only be read.
   *
   * Answers the companion and its verdict, or nothing for a field group with no companion to be
   * ready.
   */
  private async resolveComponentReadiness(
    slug: string
  ): Promise<
    { companionTableName: string; readiness: CompanionReadiness } | undefined
  > {
    const meta = await this.registryService.getComponentBySlug(slug);
    const schema = meta ? this.companionSchemaOf(meta) : undefined;
    if (!meta || !schema) return undefined;
    const readiness = await this.resolveReadinessOf(meta, schema);
    return { companionTableName: schema.companionTableName, readiness };
  }

  /** A field group's companion schema, or none where it keeps no companion: not kept per language. */
  private companionSchemaOf(
    meta: DynamicFieldGroupRecord
  ): NonNullable<ReturnType<typeof buildCompanionSchema>> | undefined {
    if (!storesPerLanguage(meta)) return undefined;
    return (
      buildCompanionSchema({
        slug: meta.slug,
        tableName: meta.tableName,
        fields: meta.fields as { name: string; type: string }[],
        dialect: this.adapter.dialect,
        status: false,
      }) ?? undefined
    );
  }

  /** {@link resolveCompanionReadiness} for a field group's companion, on the pool. */
  private resolveReadinessOf(
    meta: DynamicFieldGroupRecord,
    schema: NonNullable<ReturnType<typeof buildCompanionSchema>>
  ): Promise<CompanionReadiness> {
    return resolveCompanionReadiness(this.adapter, {
      companionTableName: schema.companionTableName,
      mainTableName: meta.tableName,
      localizedColumns: schema.localizedFields.map(f => f.column),
    });
  }

  async saveComponentDataInTransaction(
    tx: TransactionContext,
    params: SaveComponentDataParams,
    /**
     * Prepare and validate every instance exactly as the write would, and
     * write nothing: see {@link validateComponentDataInTransaction}.
     */
    validateOnly = false
  ): Promise<void> {
    // The caller's transaction is already open here, so this method reads
    // through it and never through the pool: the discovery of what this write
    // removes, and the resolving of its companions' readiness, ran before the
    // transaction did, in the caller's preflight
    // ({@link assertLocalizedFieldGroupsWritable}). The judgment inside reads
    // a verdict rather than asking for one — and where none was resolved, it
    // refuses the write rather than passing a removal of values it never saw
    // (`storedLanguagesOf`).
    // Every read made beneath this write goes through the transaction's own connection; see
    // `writeScope`.
    const connection = {
      locale: params.locale,
      select: (tableName: string, options: SelectOptions) =>
        tx.select<Record<string, unknown>>(tableName, options),
      exact: params.exact === true,
      malformedIds: params.malformedIds,
      heldRowIds: params.heldRowIds,
      preMigrationCompanions: params.preMigrationCompanions,
      sharedPartAlone: params.sharedPartAlone === true,
      ...(params.givenIds === undefined ? {} : { givenIds: params.givenIds }),
      languageGoesWith: params.languageGoesWith !== false,
    };
    await writeScope.run(
      newWriteScope(tx.getDrizzle(), params.access, connection),
      () =>
        refusingMovedStorage({
          adapter: this.adapter,
          rows: this.registryService,
          executor: tx.getDrizzle(),
          work: () => this.writeFieldGroupsInTx(tx, params, validateOnly),
        })
    );
  }

  /**
   * Resolve, on the pool, the companion readiness of every field group whose
   * stored instances this write removes: a field cleared, a list or zone
   * reduced, and everything stored beneath the instances they take, at every
   * depth, wherever the definitions place them now. Their translations are
   * judged inside the transaction, whose readiness is otherwise read and
   * never resolved (`readyCompanion`); a cold worker holds no verdict for a
   * component no current definition places, and without one here its
   * translated values would be taken without judgment. A read error during
   * the discovery propagates, and the write is refused rather than judged on
   * a fraction of what it removes.
   *
   * Runs only from the pre-transaction preflight
   * ({@link assertLocalizedFieldGroupsWritable}): every read here borrows a
   * connection from the pool, and taken while the caller's transaction is
   * open they would wait for the one connection it holds.
   *
   * Answers the companions found not there yet, their values on their field
   * groups' own tables (`pre-migration`): see
   * `SaveComponentDataParams.preMigrationCompanions`.
   */
  private async warmRemovalReadiness(params: {
    parentId: string;
    parentTable: string;
    fields: FieldConfig[];
    data: Record<string, unknown>;
  }): Promise<ReadonlySet<string>> {
    const preMigration = new Set<string>();
    const removed = await this.removedInstancesOf(params);
    if (removed.length === 0) return preMigration;
    for (const slug of await this.removedSlugsBeneath(removed)) {
      const resolved = await this.resolveComponentReadiness(slug);
      if (resolved?.readiness === "pre-migration") {
        preMigration.add(resolved.companionTableName);
      }
    }
    return preMigration;
  }

  /**
   * The stored instances this payload takes, at every level it writes: each
   * field-group field the payload names is read against the rows its parent
   * holds — a cleared field by every row it holds, a zone or a repeatable by
   * the rows its sent value leaves out — and each instance it keeps is read
   * the same way a level down, with what it sends for it, as the write
   * inside the transaction clears and reduces its fields. What remains — a
   * stored descendant of a removed instance — is collected by the depth walk
   * beneath (`removedSlugsBeneath`).
   *
   * A level at a time: the rows every instance of a level holds are read
   * together, by table (`levelRowsOf`), so a list keeping N instances is read
   * beneath in one read, not N.
   */
  private async removedInstancesOf(
    top: DiscoveryParent
  ): Promise<RemovedInstance[]> {
    const removed: RemovedInstance[] = [];
    let level: DiscoveryParent[] = [top];
    while (level.length > 0) {
      const rowsAt = await this.levelRowsOf(level);
      const next: DiscoveryParent[] = [];
      for (const params of level) {
        const parent = {
          parentId: params.parentId,
          parentTable: params.parentTable,
        };
        for (const field of this.storedFieldGroupFields(params.fields)) {
          const value = params.data[field.name];
          if (value === undefined) continue;
          const change = await this.fieldRemovalsOf(
            field,
            value,
            parent,
            rowsAt
          );
          removed.push(...change.removed);
          next.push(...change.kept.map(keptLevel));
        }
      }
      level = next;
    }
    return removed;
  }

  /**
   * The stored rows each instance of one discovery level holds in the fields
   * its write sends or clears, read together: one read per field-group table
   * and parent table for the whole level, in chunks of ids. Answered by
   * parent and field, as one parent's read answers it: a read that fails is
   * refused where its table was moved, refused too where a clear reads it
   * (`heldInstancesRows`), and answered empty otherwise
   * (`getExistingInstances`).
   */
  private async levelRowsOf(
    level: readonly DiscoveryParent[]
  ): Promise<LevelRows> {
    const tables = new Map<string, LevelTable>();
    for (const [key, read] of await this.levelReadsOf(level)) {
      tables.set(key, await this.levelTableRows(read));
    }
    return (tableName, parentId, parentTable, fieldName, strict) => {
      const table = tables.get(levelKey(tableName, parentTable));
      if (table === undefined) return Promise.resolve([]);
      // Refused as that parent's own read would refuse it.
      if ("refused" in table) return Promise.reject(table.refused);
      if ("failed" in table) {
        return strict ? Promise.reject(table.failed) : Promise.resolve([]);
      }
      return Promise.resolve(
        table.rows.get(heldPlace(parentId, fieldName)) ?? []
      );
    };
  }

  /**
   * What one discovery level reads, by field-group table and parent table:
   * the parents beneath which, and the fields they send (`tablesReadFor`).
   */
  private async levelReadsOf(
    level: readonly DiscoveryParent[]
  ): Promise<Map<string, LevelRead>> {
    const asked = new Map<string, LevelRead>();
    for (const parent of level) {
      for (const field of this.storedFieldGroupFields(parent.fields)) {
        const value = parent.data[field.name];
        if (value === undefined) continue;
        for (const tableName of await this.tablesReadFor(field, value)) {
          const key = levelKey(tableName, parent.parentTable);
          const read = asked.get(key) ?? {
            tableName,
            parentTable: parent.parentTable,
            parentIds: new Set<string>(),
            fieldNames: new Set<string>(),
          };
          read.parentIds.add(parent.parentId);
          read.fieldNames.add(field.name);
          asked.set(key, read);
        }
      }
    }
    return asked;
  }

  /**
   * One table's rows a discovery level reads, filed by parent and field
   * (`heldPlace`); or, where the read fails, the refusal of a table that was
   * moved, or the failure itself, which each parent's read answers as its
   * own read would (`levelRowsOf`).
   */
  private async levelTableRows(read: LevelRead): Promise<LevelTable> {
    try {
      return {
        rows: filedByPlace(
          rememberStored(await rowsHeldAll(this.adapter, read), read.tableName)
        ),
      };
    } catch (error) {
      try {
        // A moved table still holds its instances.
        await raiseIfMoved({ adapter: this.adapter, error });
      } catch (moved) {
        return { refused: moved as Error };
      }
      this.logger.debug("Could not query component table", {
        tableName: read.tableName,
        error: error instanceof Error ? error.message : String(error),
      });
      return { failed: error as Error };
    }
  }

  /**
   * The field-group tables the discovery reads for one field a level sends
   * (`fieldRemovalsOf`): every type a cleared field may hold, every type a
   * zone places, a list's own, and a single instance's only where its value
   * sends a field group of its own.
   */
  private async tablesReadFor(
    field: FieldGroupFieldConfig,
    value: unknown
  ): Promise<string[]> {
    // As a clear reads them (`instancesHeldBy`): a type that can't be
    // resolved refuses the write.
    if (value === null) {
      return this.tablesOf(this.getComponentSlugs(field), "refuse");
    }
    // Left unread, as the zone's own discovery leaves it (`zoneRemovalsOf`).
    if (field.components && field.components.length > 0) {
      return this.tablesOf(field.components, "skip");
    }
    if (!field.component) return [];
    const meta = await this.registryService.getComponent(field.component);
    if (field.repeatable) return [meta.tableName];
    const writesBeneath =
      isPlainObject(value) &&
      this.storedFieldGroupFields(meta.fields).some(
        inner => value[inner.name] !== undefined
      );
    return writesBeneath ? [meta.tableName] : [];
  }

  /**
   * The tables of the field groups `slugs` names, in their order; one that
   * can't be resolved refuses the read (`refuse`) or is left out (`skip`).
   */
  private async tablesOf(
    slugs: readonly string[],
    unresolved: "refuse" | "skip"
  ): Promise<string[]> {
    const tables: string[] = [];
    for (const slug of slugs) {
      try {
        tables.push((await this.registryService.getComponent(slug)).tableName);
      } catch (error) {
        if (unresolved === "refuse") throw error;
      }
    }
    return tables;
  }

  /**
   * What one field the payload names takes from its parent, and the stored
   * instances it keeps: a cleared field takes every row it holds, a zone or
   * a repeatable the rows its sent value leaves out, and a single-instance
   * field nothing — a value sent for one is written onto the only row it
   * holds, which it keeps. A virtual field takes nothing.
   */
  private async fieldRemovalsOf(
    field: FieldGroupFieldConfig,
    value: unknown,
    parent: { parentId: string; parentTable: string },
    rowsAt: LevelRows
  ): Promise<LevelChange> {
    if (value === null) {
      return { removed: await this.clearedOf(field, parent, rowsAt), kept: [] };
    }
    if (field.components && field.components.length > 0) {
      const sent = resolveZoneInstances(field, value);
      return this.zoneRemovalsOf(field, sent, parent, rowsAt);
    }
    if (!field.component) return { removed: [], kept: [] };
    if (!field.repeatable) {
      return {
        removed: [],
        kept: await this.oneKept(field, field.component, value, parent, rowsAt),
      };
    }
    const sent = Array.isArray(value) ? value : [value];
    return this.listRemovalsOf(field, field.component, sent, parent, rowsAt);
  }

  /**
   * The stored instances a cleared field takes from its parent, of every
   * type it may hold, as {@link instancesHeldBy} finds them: from the
   * level's one read, strictly, so a read that failed refuses the clear
   * rather than passing it as a removal of nothing.
   */
  private async clearedOf(
    field: FieldGroupFieldConfig,
    parent: { parentId: string; parentTable: string },
    rowsAt: LevelRows
  ): Promise<RemovedInstance[]> {
    const held: RemovedInstance[] = [];
    for (const slug of this.getComponentSlugs(field)) {
      const meta = await this.registryService.getComponent(slug);
      const rows = await rowsAt(
        meta.tableName,
        parent.parentId,
        parent.parentTable,
        field.name,
        true
      );
      for (const row of rows) {
        held.push({
          slug,
          fields: meta.fields,
          row,
          tableName: meta.tableName,
        });
      }
    }
    return held;
  }

  /**
   * The stored instance a field holding one keeps, whatever id the value
   * sent for it names (`saveSingleComponentInTx`): read only where that value
   * sends something for a field group of its own, the only way it could take
   * anything a level down.
   */
  private async oneKept(
    field: FieldGroupFieldConfig,
    componentSlug: string,
    value: unknown,
    parent: { parentId: string; parentTable: string },
    rowsAt: LevelRows
  ): Promise<KeptInstance[]> {
    if (!isPlainObject(value)) return [];
    const meta = await this.registryService.getComponent(componentSlug);
    const writesBeneath = this.storedFieldGroupFields(meta.fields).some(
      inner => value[inner.name] !== undefined
    );
    if (!writesBeneath) return [];
    const [row] = await rowsAt(
      meta.tableName,
      parent.parentId,
      parent.parentTable,
      field.name
    );
    return row === undefined
      ? []
      : [
          {
            storedId: String(row.id),
            tableName: meta.tableName,
            fields: meta.fields,
            sent: value,
          },
        ];
  }

  /**
   * The rows a zone's sent value leaves out, across every component the
   * field may place: each placed type's stored rows read against what is
   * sent. A component whose table cannot be read is judged inside the write
   * as it always was; the discovery here only warms.
   */
  private async zoneRemovalsOf(
    field: FieldGroupFieldConfig,
    sent: ComponentInstanceData[],
    parent: { parentId: string; parentTable: string },
    rowsAt: LevelRows
  ): Promise<LevelChange> {
    const existingByTable = new Map<string, ComponentRow[]>();
    const metaCache = new Map<string, DynamicFieldGroupRecord>();
    for (const slug of field.components ?? []) {
      try {
        const meta = await this.registryService.getComponent(slug);
        metaCache.set(slug, meta);
        const rows = await rowsAt(
          meta.tableName,
          parent.parentId,
          parent.parentTable,
          field.name
        );
        if (rows.length > 0) existingByTable.set(meta.tableName, rows);
      } catch {
        // A component whose table cannot be read is judged inside the
        // write as it always was; the discovery here only warms.
      }
    }
    const stored = storedById(existingByTable);
    const holdsOne = field.repeatable !== true;
    return {
      removed: zoneLeftOut(stored, metaCache, sent, holdsOne),
      kept: zoneKept(stored, metaCache, sent, holdsOne),
    };
  }

  /**
   * The rows a repeatable field's sent value leaves out, and those it keeps:
   * the rows its parent holds, read against the instances sent.
   */
  private async listRemovalsOf(
    field: FieldGroupFieldConfig,
    componentSlug: string,
    componentData: readonly unknown[],
    parent: { parentId: string; parentTable: string },
    rowsAt: LevelRows
  ): Promise<LevelChange> {
    const meta = await this.registryService.getComponent(componentSlug);
    const existing = await rowsAt(
      meta.tableName,
      parent.parentId,
      parent.parentTable,
      field.name
    );
    const list = {
      slug: meta.slug,
      fields: meta.fields,
      tableName: meta.tableName,
    };
    return {
      removed: listLeftOut(existing, componentData, list),
      kept: listKept(existing, componentData, list),
    };
  }

  /**
   * The field groups of everything a removal takes: `removed`'s own slugs,
   * and, a stored level at a time beneath them until a level adds nothing,
   * each descendant's — wherever the definitions place them now, since a
   * component no current definition places is reached only through stored
   * rows: the payload walk warms what the definitions still name.
   */
  private async removedSlugsBeneath(
    removed: readonly RemovedInstance[]
  ): Promise<Set<string>> {
    const listed = await this.registryService.getAllDefinitionsOn(undefined);
    const slugs = new Set<string>();
    const seen = new Set(
      removed.map(r => `${r.tableName}:${String(r.row.id)}`)
    );
    for (const held of removed) slugs.add(held.slug);
    // Beneath the removed ones, and beneath those, until a level adds
    // nothing: each depth's slugs are resolved with the level above them,
    // before the transaction can ask for their translations.
    let level: RemovedInstance[] = [...removed];
    for (let depth = 0; level.length > 0 && depth < 32; depth += 1) {
      const beneath = await this.storedBeneath(level, listed, undefined);
      const next: RemovedInstance[] = [];
      for (const held of beneath) {
        const key = `${held.tableName}:${String(held.row.id)}`;
        slugs.add(held.slug);
        if (seen.has(key)) continue;
        seen.add(key);
        next.push(held);
      }
      level = next;
    }
    return slugs;
  }

  /**
   * One level's field groups written on the transaction: an entry's own, or, a level down, the
   * ones placed directly in an instance's fields, whose parent is that instance. Runs inside the
   * write scope the entry's write opened, so every level is judged by the same caller.
   */
  private async writeFieldGroupsInTx(
    tx: TransactionContext,
    params: Omit<SaveComponentDataParams, "access">,
    validateOnly: boolean
  ): Promise<void> {
    const { parentId, parentTable, fields, data, locale, req, write } = params;
    const { assembledFromStorage, absent } = params;
    // The level's entity is on the chain for as long as the level writes, so
    // a removal here can ask every placement above it by its own entity.
    const scope = writeScope.getStore();
    scope?.placementEntities.push(
      params.componentSlug !== undefined
        ? { kind: "fieldGroup", slug: params.componentSlug }
        : write === undefined || isNotAnEntryWrite(write)
          ? { kind: "collection", slug: "" }
          : { kind: write.kind, slug: write.slug }
    );
    try {
      await this.eachFieldGroupWrite(fields, data, {
        clear: async f => {
          // What the cleared instances held is judged as dropped; nothing else
          // of a clear is validated.
          await this.refuseClearing(
            write,
            f,
            { parentId, parentTable },
            req,
            tx
          );
          if (validateOnly) return;
          await this.deleteFieldComponentDataInTx(
            tx,
            parentId,
            parentTable,
            f.name,
            f
          );
        },
        save: async (f, fieldData) => {
          if (f.components && f.components.length > 0) {
            await this.saveMultiComponentsInTx(
              tx,
              {
                parentId,
                parentTable,
                fieldName: f.name,
                field: f,
                data: fieldData,
                locale,
                req,
                write,
                assembledFromStorage,
                absent,
              },
              validateOnly
            );
          } else if (f.component) {
            if (f.repeatable) {
              await this.saveRepeatableComponentsInTx(
                tx,
                {
                  parentId,
                  parentTable,
                  fieldName: f.name,
                  componentSlug: f.component,
                  data: fieldData,
                  locale,
                  req,
                  write,
                  assembledFromStorage,
                  absent,
                },
                validateOnly
              );
            } else {
              await this.saveSingleComponentInTx(
                tx,
                {
                  parentId,
                  parentTable,
                  fieldName: f.name,
                  placedBy: f,
                  componentSlug: f.component,
                  data: fieldData as ComponentInstanceData,
                  locale,
                  req,
                  write,
                  assembledFromStorage,
                  absent,
                },
                validateOnly
              );
            }
          }
        },
      });
    } finally {
      scope?.placementEntities.pop();
    }
  }

  /**
   * Validates component values the way {@link saveComponentDataInTransaction}
   * would before writing them, and writes nothing: the same walk over the
   * fields, the same create-or-update decision against the rows that exist,
   * and the same per-instance validation, so a value refused here is the
   * value the write would refuse, with the same issues. Runs on a copy, so
   * the defaults, normalised references and hashed passwords preparation
   * applies never reach the caller's values.
   */
  async validateComponentDataInTransaction(
    tx: TransactionContext,
    params: SaveComponentDataParams
  ): Promise<void> {
    await this.saveComponentDataInTransaction(
      tx,
      { ...params, data: structuredClone(params.data) },
      true
    );
  }

  /**
   * Delete all component data for a parent entry.
   */
  async deleteComponentData(params: DeleteComponentDataParams): Promise<void> {
    const { parentId, parentTable, fields } = params;

    // Resolved as the save paths resolve them: the row cleanup finds the tables through the
    // field's slugs, which a migrated definition carries under fieldGroup / fieldGroups —
    // unresolved, every nested row the entry owns would be orphaned here.
    for (const f of this.storedFieldGroupFields(fields)) {
      await this.deleteFieldComponentData(parentId, parentTable, f.name, f);
    }
  }

  async deleteComponentDataInTransaction(
    tx: TransactionContext,
    params: DeleteComponentDataParams
  ): Promise<void> {
    const { parentId, parentTable, fields } = params;

    // Same fields, resolved the same way, as the pooled delete path above.
    await refusingMovedStorage({
      adapter: this.adapter,
      rows: this.registryService,
      executor: tx.getDrizzle(),
      work: async () => {
        for (const f of this.storedFieldGroupFields(fields)) {
          await this.deleteFieldComponentDataInTx(
            tx,
            parentId,
            parentTable,
            f.name,
            f,
            params.strict === true
          );
        }
      },
    });
  }

  /**
   * Make a document's field groups ready for a restore to write its own over
   * them in place ({@link SaveComponentDataParams.exact}), before it writes:
   * every instance the document holds that no restored document holds at the
   * same place (the same field of the same parent, as the same field group,
   * under the same id) is removed, with the field groups placed in it, at
   * every depth, and its translations; and each kept instance's rows in the
   * languages the site configures are removed, which the write puts back from
   * the documents. A kept instance keeps its row, which the write updates, and
   * its rows in a language the site no longer configures, which a restore
   * neither writes nor removes.
   *
   * What it removes is read through a locking view (`lockingReads`): on MySQL
   * a plain read answers from the transaction's snapshot, and would miss an
   * instance a save committed since, which would then stand beside the
   * restored ones.
   */
  async clearRestoreTargetInTransaction(
    tx: TransactionContext,
    params: RestoreTargetParams
  ): Promise<void> {
    await refusingMovedStorage({
      adapter: this.adapter,
      rows: this.registryService,
      executor: tx.getDrizzle(),
      work: async () => {
        const read = lockingReads(tx, this.adapter.dialect);
        try {
          const restored = await this.restoredInstancePlaces(tx, params);
          const held: HeldInstance[] = [];
          for (const field of this.storedFieldGroupFields(params.fields)) {
            for (const slug of this.getComponentSlugs(field)) {
              const meta = await this.registryService.getComponent(
                slug,
                tx.getDrizzle()
              );
              const rows = await read.select<{ id: string }>(meta.tableName, {
                where: this.whereAnd(
                  instanceKey(params.parentId, params.parentTable, field.name)
                ),
                columns: ["id"],
              });
              for (const row of rows) {
                held.push({
                  tableName: meta.tableName,
                  id: row.id,
                  parentTable: params.parentTable,
                  parentId: params.parentId,
                  parentField: field.name,
                });
              }
            }
          }
          await this.keepRestoredInstances(
            { tx, read },
            held,
            restored,
            new Set()
          );
        } catch (error) {
          // As in a strict delete: rows under a moved table are not gone, and
          // one left behind would stand beside the restored ones.
          await raiseIfMoved({
            adapter: this.adapter,
            error,
            executor: tx.getDrizzle(),
          });
          throw this.mappedFailure(error);
        }
      },
    });
  }

  /**
   * The place of every instance the restored documents hold under an id, at
   * every depth, with its field group's record: what a restore keeps of the
   * instances a document holds.
   */
  private async restoredInstancePlaces(
    tx: TransactionContext,
    params: RestoreTargetParams
  ): Promise<Map<string, DynamicFieldGroupRecord>> {
    const places = new Map<string, DynamicFieldGroupRecord>();
    const records = new Map<string, DynamicFieldGroupRecord>();
    const recordOf = async (slug: string) => {
      const found =
        records.get(slug) ??
        (await this.registryService.getComponent(slug, tx.getDrizzle()));
      records.set(slug, found);
      return found;
    };
    const walk = async (
      fields: FieldConfig[],
      data: Record<string, unknown>,
      parent: { table: string; id: string }
    ): Promise<void> => {
      for (const field of this.storedFieldGroupFields(fields)) {
        const value = data[field.name];
        if (value === undefined || value === null) continue;
        for (const { slug, instance } of instancesWrittenBy(field, value)) {
          if (instance === undefined || !isUuid(instance.id)) continue;
          const meta = await recordOf(slug);
          places.set(
            instancePlace({
              tableName: meta.tableName,
              id: instance.id,
              parentTable: parent.table,
              parentId: parent.id,
              parentField: field.name,
            }),
            meta
          );
          await walk(meta.fields, instance, {
            table: meta.tableName,
            id: instance.id,
          });
        }
      }
    };
    for (const document of params.documents) {
      await walk(params.fields, document, {
        table: params.parentTable,
        id: params.parentId,
      });
    }
    return places;
  }

  /**
   * One level of {@link clearRestoreTargetInTransaction}: of the instances
   * `held`, each the restored documents do not hold at its place removed, as
   * a write removes an instance, and each they do hold kept, with its rows in
   * the site's languages removed; then the rows beneath the kept ones, read in
   * every field group's table as the cascading delete reads them. Every read
   * of the rows goes through `on.read`, the transaction's locking view; the
   * field groups' registry is read on the transaction itself. `reached` keeps
   * a row named as its own ancestor, which only a damaged table holds, from
   * being followed for ever.
   */
  private async keepRestoredInstances(
    on: { tx: TransactionContext; read: TransactionContext },
    held: readonly HeldInstance[],
    restored: ReadonlyMap<string, DynamicFieldGroupRecord>,
    reached: Set<string>,
    listed?: readonly string[]
  ): Promise<void> {
    const fresh = held.filter(
      instance => !reached.has(`${instance.tableName}:${instance.id}`)
    );
    if (fresh.length === 0) return;
    const removed = new Map<string, string[]>();
    const kept = new Map<
      string,
      { meta: DynamicFieldGroupRecord; ids: string[] }
    >();
    for (const instance of fresh) {
      reached.add(`${instance.tableName}:${instance.id}`);
      const meta = restored.get(instancePlace(instance));
      if (meta === undefined) {
        removed.set(instance.tableName, [
          ...(removed.get(instance.tableName) ?? []),
          instance.id,
        ]);
      } else {
        const entry = kept.get(instance.tableName) ?? { meta, ids: [] };
        entry.ids.push(instance.id);
        kept.set(instance.tableName, entry);
      }
    }
    const executor = on.tx.getDrizzle();
    for (const [tableName, ids] of removed) {
      await this.deleteRemovedFrom(on.read, executor, {
        tableName,
        removed: ids,
      });
    }
    if (kept.size === 0) return;
    const tables =
      listed ?? (await this.registryService.getAllTableNames(executor));
    const beneath: HeldInstance[] = [];
    for (const [tableName, { meta, ids }] of kept) {
      await this.clearConfiguredTranslations(on.tx, meta, ids);
      for (const childTable of tables) {
        for (let at = 0; at < ids.length; at += NESTED_ID_CHUNK) {
          const rows = await this.placedRowsBeneath(on.read, childTable, {
            tableName,
            ids: ids.slice(at, at + NESTED_ID_CHUNK),
          });
          for (const row of rows) {
            beneath.push({
              tableName: childTable,
              id: row.id,
              parentTable: tableName,
              parentId: row[STORAGE_FORMAT.columns.parentId],
              parentField: row[STORAGE_FORMAT.columns.parentField],
            });
          }
        }
      }
    }
    await this.keepRestoredInstances(on, beneath, restored, reached, tables);
  }

  /**
   * The rows of `table` placed beneath the instances `parent.ids` of
   * `parent.tableName`, with the field of the parent each fills; none for a
   * table this running instance has not registered, as in `rowsBeneath`.
   */
  private async placedRowsBeneath(
    read: TransactionContext,
    table: string,
    parent: { tableName: string; ids: readonly string[] }
  ): Promise<Pick<ComponentRow, "id" | "_parent_id" | "_parent_field">[]> {
    try {
      return await read.select(table, {
        where: {
          and: [
            {
              column: STORAGE_FORMAT.columns.parentTable,
              op: "=",
              value: parent.tableName,
            },
            {
              column: STORAGE_FORMAT.columns.parentId,
              op: "IN",
              value: [...parent.ids],
            },
          ],
        },
        columns: [
          "id",
          STORAGE_FORMAT.columns.parentId,
          STORAGE_FORMAT.columns.parentField,
        ],
      });
    } catch (error) {
      if (isUnregisteredTable(error)) return [];
      throw error;
    }
  }

  /**
   * Remove the rows the instances `ids` of `meta` hold in the languages the
   * site configures, which a restore writes afresh; a row in a language it no
   * longer configures stays. Only where the write itself would write them:
   * a field group kept in every language alike, or one whose translations'
   * table is not ready, holds none.
   */
  private async clearConfiguredTranslations(
    tx: TransactionContext,
    meta: DynamicFieldGroupRecord,
    ids: readonly string[]
  ): Promise<void> {
    const configured = (this.localization?.locales ?? []).map(
      locale => locale.code
    );
    if (configured.length === 0 || !storesPerLanguage(meta)) return;
    const schema = buildCompanionSchema({
      slug: meta.slug,
      tableName: meta.tableName,
      fields: meta.fields as { name: string; type: string }[],
      dialect: this.adapter.dialect,
      status: false,
    });
    if (!schema) return;
    if (
      cachedCompanionReadiness(this.adapter, schema.companionTableName) !==
      "ready"
    ) {
      return;
    }
    for (let at = 0; at < ids.length; at += NESTED_ID_CHUNK) {
      await tx.delete(schema.companionTableName, {
        and: [
          {
            column: COMPANION_PARENT_COLUMN,
            op: "IN",
            value: ids.slice(at, at + NESTED_ID_CHUNK),
          },
          { column: COMPANION_LOCALE_COLUMN, op: "IN", value: configured },
        ],
      });
    }
  }

  private async saveSingleComponent(params: SingleInstanceSave): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      componentSlug,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;

    try {
      const componentMeta =
        await this.registryService.getComponent(componentSlug);
      const tableName = componentMeta.tableName;
      const componentFields = componentMeta.fields;

      const existing = await this.getExistingInstances(
        tableName,
        parentId,
        parentTable,
        fieldName
      );
      // Hash/prepare password fields on `data` BEFORE splitting: splitLocalizedComponent
      // copies `main`/`companion` from `data` by value, so hashing after the split would
      // leave the pre-hash plaintext in `main` and write it to the comp_ row.
      // The row this field's single instance is, whatever id is sent.
      const written = await this.judgeOneInstance(
        params,
        componentMeta,
        existing[0]?.id
      );
      if (!written) return;

      // i18n: split translatable values out of the main comp_ write — they live on the
      // companion. `main === data` when the component isn't localized (unchanged path).
      const { schema, main, companion, sharedStructures } =
        await this.splitLocalizedComponent(componentMeta, data, locale);

      let instanceId: string;
      if (existing.length > 0) {
        instanceId = existing[0].id;
        const updateData = this.updatedRow(main, componentFields, tableName);

        await this.adapter.update(
          tableName,
          updateData,
          this.whereEq("id", instanceId),
          { returning: ["id"] }
        );

        this.logger.debug("Updated single component instance", {
          componentSlug,
          parentId,
          fieldName,
          rowId: instanceId,
        });
      } else {
        const row = this.buildInsertRow({
          data: main,
          componentFields,
          tableName,
          parentId,
          parentTable,
          fieldName,
          order: 0,
          componentType: null,
        });
        instanceId = row.id as string;

        await this.adapter.insert(tableName, row, { returning: ["id"] });

        this.logger.debug("Created single component instance", {
          componentSlug,
          parentId,
          fieldName,
        });
      }

      // i18n: upsert the instance's translatable values into its companion for the locale.
      if (schema) {
        await this.upsertLocalizedComponent(
          schema,
          instanceId,
          companion,
          locale,
          this.adapter,
          { written: sharedStructures, before: existing[0] }
        );
      }
      // The field groups placed directly in it, as rows whose parent is this one.
      await this.writeNestedPooled(
        {
          id: instanceId,
          tableName,
          slug: componentSlug,
          fields: componentFields,
          data,
        },
        {
          locale,
          req,
          write: params.write,
          assembledFromStorage,
          componentSlug,
        }
      );
    } catch (error) {
      throw await this.saveFailure(error);
    }
  }

  private async saveSingleComponentInTx(
    tx: TransactionContext,
    params: SingleInstanceSave,
    /** Prepare and validate only; write nothing. */
    validateOnly = false
  ): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      componentSlug,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;

    try {
      // On the transaction's own connection: a pooled registry read while the
      // caller's transaction holds the only connection waits on itself.
      const componentMeta = await this.registryService.getComponent(
        componentSlug,
        tx.getDrizzle()
      );
      const tableName = componentMeta.tableName;
      const componentFields = componentMeta.fields;

      const existing = await this.getExistingInstancesInTx(
        tx,
        tableName,
        parentId,
        parentTable,
        fieldName
      );
      // Hash/prepare password fields on `data` BEFORE splitting: splitLocalizedComponent
      // copies `main`/`companion` from `data` by value, so hashing after the split would
      // leave the pre-hash plaintext in `main` and write it to the comp_ row.
      // The row this field's single instance is, whatever id is sent.
      const written = await this.judgeOneInstance(
        params,
        componentMeta,
        existing[0]?.id
      );
      if (!written) return;
      const nested = {
        tableName,
        slug: componentSlug,
        fields: componentFields,
        data,
      };
      // Validation only: the instance, and the field groups placed directly in it, have been
      // judged as the write would judge them, and nothing is stored.
      if (validateOnly) {
        await this.judgeNestedInTx(
          tx,
          { ...nested, id: existing[0]?.id },
          {
            locale,
            req,
            write: params.write,
            assembledFromStorage,
            componentSlug,
          },
          { absent: params.absent, under: fieldName }
        );
        return;
      }

      // i18n: split translatable values out of the main comp_ write (companion-owned).
      const { schema, main, companion, sharedStructures } =
        await this.splitLocalizedComponent(
          componentMeta,
          data,
          locale,
          // Never probe from in here: the answer was resolved before this transaction
          // opened, because asking now would mean querying a possibly-absent relation,
          // and on PostgreSQL that aborts the transaction outright.
          { adapter: this.txWriteAdapter(tx), executor: tx.getDrizzle() }
        );

      let instanceId: string;
      if (existing.length > 0) {
        instanceId = existing[0].id;
        const updateData = this.restoredWhole(
          this.updatedRow(main, componentFields, tableName),
          componentFields,
          tableName
        );

        await tx.update(tableName, updateData, this.whereEq("id", instanceId), {
          returning: ["id"],
        });
      } else {
        const row = this.buildInsertRow({
          data: main,
          id: await this.newInstanceId(tx, tableName, data.id, {
            owner: { parentId, parentTable, fieldName },
          }),
          componentFields,
          tableName,
          parentId,
          parentTable,
          fieldName,
          order: 0,
          componentType: null,
        });
        instanceId = row.id as string;

        await tx.insert(tableName, row, { returning: ["id"] });
      }

      // i18n: upsert the translatable values into the companion within the transaction.
      if (schema) {
        await this.upsertLocalizedComponent(
          schema,
          instanceId,
          companion,
          locale,
          this.txWriteAdapter(tx),
          { written: sharedStructures, before: existing[0], tx }
        );
      }
      // The field groups placed directly in it, as rows whose parent is this one.
      await this.writeNestedInTx(
        tx,
        { ...nested, id: instanceId },
        {
          locale,
          req,
          write: params.write,
          assembledFromStorage,
          componentSlug,
        },
        false
      );
    } catch (error) {
      throw this.mappedFailure(error);
    }
  }

  // Uses diff-based approach: updates by id, inserts new rows for
  // instances without id, deletes rows not present in incoming data.
  private async saveRepeatableComponents(params: {
    parentId: string;
    parentTable: string;
    fieldName: string;
    componentSlug: string;
    data: unknown;
    locale?: string;
    req?: Record<string, unknown>;
    /** See {@link SaveComponentDataParams.write}. */
    write: EntryWriteContext | NotAnEntryWrite;
    /** See {@link SaveComponentDataParams.assembledFromStorage}. */
    assembledFromStorage?: boolean;
  }): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      componentSlug,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;

    if (!Array.isArray(data)) {
      this.logger.warn("Repeatable component data is not an array", {
        fieldName,
        componentSlug,
      });
      return;
    }

    // Put back however the save ends; see `holdKeptTranslations`.
    let releaseKept = () => {};
    try {
      const componentMeta =
        await this.registryService.getComponent(componentSlug);
      const tableName = componentMeta.tableName;
      const componentFields = componentMeta.fields;

      const existing = await this.getExistingInstances(
        tableName,
        parentId,
        parentTable,
        fieldName
      );
      const existingMap = this.buildRowMap(existing);
      const incomingIds = new Set<string>();

      const instances = data as ComponentInstanceData[];
      refuseRepeatedInstanceIds(instances, fieldName);
      withRecordedIds(instances, { parentId, parentTable, fieldName });
      // The instances the write leaves out, judged before anything is
      // written, so a refused removal stores nothing.
      const leftOut = listLeftOut(existing, instances, {
        slug: componentSlug,
        fields: componentFields,
        tableName,
      });
      await this.refuseRemovedInstances(params.write, leftOut, req);
      // The instances it keeps: their translations are read together as
      // each is judged.
      releaseKept = holdKeptTranslations(
        keptIdsOf(new Map([[componentMeta.slug, existing]]), leftOut)
      );
      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        const instanceId = withRecordedId(instance, {
          parentId,
          parentTable,
          fieldName,
        });
        // Prepare BEFORE splitting: splitLocalizedComponent copies `main` and
        // `companion` out of the instance by value when the field group is
        // localized, so a default filled in, a relationship normalized or a
        // password hashed after the split stays on the instance and never
        // reaches the rows this write stores.
        await this.prepareInstanceForWrite(
          instance,
          componentFields,
          instanceId && existingMap.has(instanceId) ? "update" : "create",
          req,
          componentMeta.slug,
          // The stored row an existing instance is, for its stored passwords.
          instanceId && existingMap.has(instanceId) ? instanceId : undefined,
          // The host write, seen through `instanceWriteOf`, as the write in a
          // transaction hands it: a validator judging by it is not left blind.
          params.write,
          assembledFromStorage
        );

        // i18n: split translatable values out per instance (companion-owned). The
        // diff-by-id update keeps the instance id stable, so companion rows for OTHER
        // locales survive a re-save in one locale.
        const { schema, main, companion, sharedStructures } =
          await this.splitLocalizedComponent(componentMeta, instance, locale);

        const existingRow =
          instanceId && existingMap.has(instanceId)
            ? { id: instanceId, tableName }
            : undefined;
        if (existingRow) incomingIds.add(existingRow.id);
        // The row this instance was written as, which the field groups placed in it name as parent.
        const written = await this.writeInstanceRow(this.adapter, undefined, {
          existing: existingRow,
          tableName,
          split: { schema, main, companion, sharedStructures },
          componentFields,
          parent: { parentId, parentTable, fieldName },
          order: i,
          componentType: null,
          locale,
        });
        // The data as the write left it names the row each instance is stored as:
        // one it added carries the id it was given here.
        instance.id = written.id;
        await this.writeNestedPooled(
          {
            ...written,
            slug: componentSlug,
            fields: componentFields,
            data: instance,
          },
          {
            locale,
            req,
            write: params.write,
            assembledFromStorage,
            componentSlug,
          }
        );
      }

      await this.deleteRemovedInstances(tableName, existingMap, incomingIds);

      this.logger.debug("Saved repeatable component instances", {
        componentSlug,
        parentId,
        fieldName,
        count: instances.length,
      });
    } catch (error) {
      throw await this.saveFailure(error);
    } finally {
      releaseKept();
    }
  }

  private async saveRepeatableComponentsInTx(
    tx: TransactionContext,
    params: {
      parentId: string;
      parentTable: string;
      fieldName: string;
      componentSlug: string;
      data: unknown;
      locale?: string;
      req?: Record<string, unknown>;
      write: EntryWriteContext | NotAnEntryWrite;
      /** See {@link SaveComponentDataParams.assembledFromStorage}. */
      assembledFromStorage?: boolean;
      /** See {@link SaveComponentDataParams.absent}. */
      absent?: Set<string>;
    },
    /** Prepare and validate only; write nothing. */
    validateOnly = false
  ): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      componentSlug,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;

    if (!Array.isArray(data)) {
      this.logger.warn("Repeatable component data is not an array", {
        fieldName,
        componentSlug,
      });
      return;
    }

    // Put back however the save ends; see `holdKeptTranslations`.
    let releaseKept = () => {};
    try {
      // On the transaction's own connection, as in the single-instance save.
      const componentMeta = await this.registryService.getComponent(
        componentSlug,
        tx.getDrizzle()
      );
      const tableName = componentMeta.tableName;
      const componentFields = componentMeta.fields;

      const existing = await this.getExistingInstancesInTx(
        tx,
        tableName,
        parentId,
        parentTable,
        fieldName
      );
      const existingMap = this.buildRowMap(existing);
      const incomingIds = new Set<string>();

      const instances = data as ComponentInstanceData[];
      refuseRepeatedInstanceIds(instances, fieldName);
      withRecordedIds(instances, { parentId, parentTable, fieldName });
      // The instances the write leaves out, judged before anything is
      // written, so a refused removal stores nothing.
      const leftOut = listLeftOut(existing, instances, {
        slug: componentSlug,
        fields: componentFields,
        tableName,
      });
      await this.refuseRemovedInstances(params.write, leftOut, req, tx);
      // The instances it keeps: their translations are read together as
      // each is judged.
      releaseKept = holdKeptTranslations(
        keptIdsOf(new Map([[componentMeta.slug, existing]]), leftOut)
      );
      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        const instanceId = withRecordedId(instance, {
          parentId,
          parentTable,
          fieldName,
        });
        // Prepare BEFORE splitting: splitLocalizedComponent copies `main` and
        // `companion` out of the instance by value when the field group is
        // localized, so a default filled in, a relationship normalized or a
        // password hashed after the split stays on the instance and never
        // reaches the rows this write stores.
        await this.prepareInstanceForWrite(
          instance,
          componentFields,
          instanceId && existingMap.has(instanceId) ? "update" : "create",
          req,
          componentMeta.slug,
          // The stored row an existing instance is, for its stored passwords.
          instanceId && existingMap.has(instanceId) ? instanceId : undefined,
          params.write,
          assembledFromStorage
        );
        const nested = {
          tableName,
          slug: componentSlug,
          fields: componentFields,
          data: instance,
        };
        const carried = {
          locale,
          req,
          write: params.write,
          assembledFromStorage,
          componentSlug,
        };
        // Validation only: judge every instance, and the field groups placed directly in it, store
        // none.
        if (validateOnly) {
          await this.judgeNestedInTx(
            tx,
            {
              ...nested,
              id:
                instanceId && existingMap.has(instanceId)
                  ? instanceId
                  : undefined,
            },
            carried,
            // Each instance of the list named by its place.
            { absent: params.absent, under: `${fieldName}.${i}` }
          );
          continue;
        }

        // i18n: split translatable values out (companion-owned) per instance.
        const { schema, main, companion, sharedStructures } =
          await this.splitLocalizedComponent(
            componentMeta,
            instance,
            locale,
            // Never probe from in here: the answer was resolved before this transaction
            // opened, because asking now would mean querying a possibly-absent relation,
            // and on PostgreSQL that aborts the transaction outright.
            { adapter: this.txWriteAdapter(tx), executor: tx.getDrizzle() }
          );

        const existingRow =
          instanceId && existingMap.has(instanceId)
            ? { id: instanceId, tableName }
            : undefined;
        if (existingRow) incomingIds.add(existingRow.id);
        // The row this instance was written as, which the field groups placed in it name as parent.
        const written = await this.writeInstanceRow(
          tx,
          this.txWriteAdapter(tx),
          {
            existing: existingRow,
            givenId: instanceId,
            tableName,
            split: { schema, main, companion, sharedStructures },
            componentFields,
            parent: { parentId, parentTable, fieldName },
            order: i,
            componentType: null,
            locale,
            tx,
          }
        );
        // The data as the write left it names the row each instance is stored as:
        // one it added carries the id it was given here.
        instance.id = written.id;
        await this.writeNestedInTx(
          tx,
          { ...nested, ...written },
          carried,
          false
        );
      }

      // Validation only: nothing was stored, so nothing is removed either.
      if (validateOnly) return;
      await this.deleteRemovedInstancesInTx(
        tx,
        tableName,
        existingMap,
        incomingIds
      );
    } catch (error) {
      throw this.mappedFailure(error);
    } finally {
      releaseKept();
    }
  }

  // Each instance specifies its component type via `_componentType`.
  // Instances may span multiple component data tables. Uses diff-based
  // approach across all referenced tables.
  private async saveMultiComponents(params: {
    parentId: string;
    parentTable: string;
    fieldName: string;
    field: FieldGroupFieldConfig;
    data: unknown;
    locale?: string;
    req?: Record<string, unknown>;
    /** See {@link SaveComponentDataParams.write}. */
    write: EntryWriteContext | NotAnEntryWrite;
    /** See {@link SaveComponentDataParams.assembledFromStorage}. */
    assembledFromStorage?: boolean;
    /** See {@link SaveComponentDataParams.absent}. */
    absent?: Set<string>;
  }): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      field,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;
    const allowedSlugs = field.components ?? [];

    // Shared with the pre-transaction check, so the two cannot disagree about which
    // instances this payload holds.
    const instances = resolveZoneInstances(field, data);
    refuseRepeatedInstanceIds(instances, fieldName);

    if (instances.length === 0 && data !== null && data !== undefined) {
      this.logger.warn("Multi-component data is not an array", { fieldName });
      return;
    }

    // Put back however the save ends; see `holdKeptTranslations`.
    let releaseKept = () => {};
    try {
      const existingByTable = new Map<string, ComponentRow[]>();
      const metaCache = new Map<string, DynamicFieldGroupRecord>();

      for (const slug of allowedSlugs) {
        try {
          const meta = await this.registryService.getComponent(slug);
          metaCache.set(slug, meta);

          const rows = await this.getExistingInstances(
            meta.tableName,
            parentId,
            parentTable,
            fieldName
          );
          if (rows.length > 0) {
            existingByTable.set(meta.tableName, rows);
          }
        } catch (error) {
          // Component may not exist yet (pending migration) — skip
          this.logger.debug(
            "Could not load component for multi-component field",
            {
              slug,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }

      const globalExistingMap = storedById(existingByTable);
      withRecordedIds(instances, { parentId, parentTable, fieldName });
      // The instances the write leaves out, judged before anything is
      // written, so a refused removal stores nothing.
      const leftOut = zoneLeftOut(
        globalExistingMap,
        metaCache,
        instances,
        field.repeatable !== true
      );
      await this.refuseRemovedInstances(params.write, leftOut, req);
      // The instances it keeps: their translations are read together as
      // each is judged.
      releaseKept = holdKeptTranslations(
        keptIdsOf(storedBySlug(metaCache, existingByTable), leftOut)
      );

      const incomingIds = new Set<string>();

      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        const componentType = await typeWritten(
          { field, fieldName, instance, index: i, logger: this.logger },
          async slug => {
            const meta = await this.registryService.getComponentBySlug(slug);
            return meta
              ? this.getExistingInstances(
                  meta.tableName,
                  parentId,
                  parentTable,
                  fieldName
                )
              : [];
          }
        );
        if (componentType === undefined) continue;

        const prepared = await this.prepareZoneBlock({
          field,
          owner: { parentId, parentTable, fieldName },
          // The host write, as the write in a transaction hands it.
          write: params.write,
          instance,
          componentType,
          metaCache,
          globalExistingMap,
          req,
          assembledFromStorage,
          absent: params.absent,
        });
        if (!prepared) continue;
        const { meta, componentFields, instanceId, existingEntry } = prepared;

        // i18n: split translatable values out per instance using its own component meta.
        const { schema, main, companion, sharedStructures } =
          await this.splitLocalizedComponent(meta, instance, locale);

        const existingRow =
          instanceId && existingEntry
            ? { id: instanceId, tableName: existingEntry.tableName }
            : undefined;
        if (existingRow) incomingIds.add(existingRow.id);
        // The row this instance was written as, which the field groups placed in it name as parent.
        const written = await this.writeInstanceRow(this.adapter, undefined, {
          existing: existingRow,
          tableName: meta.tableName,
          split: { schema, main, companion, sharedStructures },
          componentFields,
          parent: { parentId, parentTable, fieldName },
          order: i,
          componentType,
          locale,
        });
        // The data as the write left it names the row each instance is stored as:
        // one it added carries the id it was given here.
        instance.id = written.id;
        await asUnderReplacement(prepared.replacesTheOne, () =>
          this.writeNestedPooled(
            {
              ...written,
              slug: componentType,
              fields: componentFields,
              data: instance,
            },
            {
              locale,
              req,
              write: params.write,
              assembledFromStorage,
              componentSlug: componentType,
            }
          )
        );
      }

      await this.deleteRemovedZoneInstances(
        this.adapter,
        undefined,
        globalExistingMap,
        incomingIds
      );

      this.logger.debug("Saved multi-component instances", {
        parentId,
        fieldName,
        count: instances.length,
      });
    } catch (error) {
      throw await this.saveFailure(error);
    } finally {
      releaseKept();
    }
  }

  private async saveMultiComponentsInTx(
    tx: TransactionContext,
    params: {
      parentId: string;
      parentTable: string;
      fieldName: string;
      field: FieldGroupFieldConfig;
      data: unknown;
      locale?: string;
      req?: Record<string, unknown>;
      write: EntryWriteContext | NotAnEntryWrite;
      /** See {@link SaveComponentDataParams.assembledFromStorage}. */
      assembledFromStorage?: boolean;
      /** See {@link SaveComponentDataParams.absent}. */
      absent?: Set<string>;
    },
    /** Prepare and validate only; write nothing. */
    validateOnly = false
  ): Promise<void> {
    const {
      parentId,
      parentTable,
      fieldName,
      field,
      data,
      locale,
      req,
      assembledFromStorage,
    } = params;
    const allowedSlugs = field.components ?? [];

    // Shared with the pre-transaction check, so the two cannot disagree about which
    // instances this payload holds.
    const instances = resolveZoneInstances(field, data);
    refuseRepeatedInstanceIds(instances, fieldName);

    if (instances.length === 0 && data !== null && data !== undefined) {
      this.logger.warn("Multi-component data is not an array", { fieldName });
      return;
    }

    // Put back however the save ends; see `holdKeptTranslations`.
    let releaseKept = () => {};
    try {
      const existingByTable = new Map<string, ComponentRow[]>();
      const metaCache = new Map<string, DynamicFieldGroupRecord>();

      for (const slug of allowedSlugs) {
        try {
          // On the transaction's own connection, as in the single-instance save.
          const meta = await this.registryService.getComponent(
            slug,
            tx.getDrizzle()
          );
          metaCache.set(slug, meta);

          const rows = await this.getExistingInstancesInTx(
            tx,
            meta.tableName,
            parentId,
            parentTable,
            fieldName
          );
          if (rows.length > 0) {
            existingByTable.set(meta.tableName, rows);
          }
        } catch (error) {
          // As in `getExistingInstancesInTx`: an unregistered table is never
          // taken for one holding no instances.
          if (isUnregisteredTable(error)) throw error;
          await raiseIfMoved({
            adapter: this.adapter,
            error,
            executor: tx.getDrizzle(),
          });
          this.logger.debug(
            "Could not load component for multi-component field",
            {
              slug,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }

      const globalExistingMap = storedById(existingByTable);
      withRecordedIds(instances, { parentId, parentTable, fieldName });
      // The instances the write leaves out, judged before anything is
      // written, so a refused removal stores nothing.
      const leftOut = zoneLeftOut(
        globalExistingMap,
        metaCache,
        instances,
        field.repeatable !== true
      );
      await this.refuseRemovedInstances(params.write, leftOut, req, tx);
      // The instances it keeps: their translations are read together as
      // each is judged.
      releaseKept = holdKeptTranslations(
        keptIdsOf(storedBySlug(metaCache, existingByTable), leftOut)
      );

      const incomingIds = new Set<string>();

      for (let i = 0; i < instances.length; i++) {
        const instance = instances[i];
        const componentType = await typeWritten(
          { field, fieldName, instance, index: i, logger: this.logger },
          async slug => {
            // On the transaction's own connection, as every read in here.
            const meta = await this.registryService.getComponentBySlug(
              slug,
              tx.getDrizzle()
            );
            return meta
              ? this.getExistingInstancesInTx(
                  tx,
                  meta.tableName,
                  parentId,
                  parentTable,
                  fieldName
                )
              : [];
          }
        );
        if (componentType === undefined) continue;

        const prepared = await this.prepareZoneBlock({
          field,
          owner: { parentId, parentTable, fieldName },
          instance,
          componentType,
          metaCache,
          globalExistingMap,
          req,
          write: params.write,
          assembledFromStorage,
          absent: params.absent,
        });
        if (!prepared) continue;
        const { meta, componentFields, instanceId, existingEntry } = prepared;
        const nested = {
          tableName: meta.tableName,
          slug: componentType,
          fields: componentFields,
          data: instance,
        };
        const carried = {
          locale,
          req,
          write: params.write,
          assembledFromStorage,
          componentSlug: componentType,
        };
        // Validation only: judge every instance, and the field groups placed directly in it, store
        // none.
        if (validateOnly) {
          await asUnderReplacement(prepared.replacesTheOne, () =>
            this.judgeNestedInTx(
              tx,
              { ...nested, id: existingEntry ? instanceId : undefined },
              carried,
              // A list's instance is named by its place, a field's one instance by the field.
              {
                absent: params.absent,
                under: field.repeatable ? `${fieldName}.${i}` : fieldName,
              }
            )
          );
          continue;
        }

        // i18n: split translatable values out per instance using its own component meta.
        const { schema, main, companion, sharedStructures } =
          await this.splitLocalizedComponent(
            meta,
            instance,
            locale,
            // Never probe from in here: the answer was resolved before this transaction
            // opened, because asking now would mean querying a possibly-absent relation,
            // and on PostgreSQL that aborts the transaction outright.
            { adapter: this.txWriteAdapter(tx), executor: tx.getDrizzle() }
          );

        const existingRow =
          instanceId && existingEntry
            ? { id: instanceId, tableName: existingEntry.tableName }
            : undefined;
        if (existingRow) incomingIds.add(existingRow.id);
        // The row this instance was written as, which the field groups placed in it name as parent.
        const written = await this.writeInstanceRow(
          tx,
          this.txWriteAdapter(tx),
          {
            existing: existingRow,
            givenId: instanceId,
            givenIdReplaced: prepared.underReplacedId,
            tableName: meta.tableName,
            split: { schema, main, companion, sharedStructures },
            componentFields,
            parent: { parentId, parentTable, fieldName },
            order: i,
            componentType,
            locale,
            tx,
          }
        );
        // The data as the write left it names the row each instance is stored as:
        // one it added carries the id it was given here.
        instance.id = written.id;
        await asUnderReplacement(prepared.replacesTheOne, () =>
          this.writeNestedInTx(tx, { ...nested, ...written }, carried, false)
        );
      }

      // Validation only stored nothing, so it removes nothing either.
      if (validateOnly) return;
      await this.deleteRemovedZoneInstances(
        tx,
        tx.getDrizzle(),
        globalExistingMap,
        incomingIds
      );
    } catch (error) {
      throw this.mappedFailure(error);
    } finally {
      releaseKept();
    }
  }

  private async deleteFieldComponentData(
    parentId: string,
    parentTable: string,
    fieldName: string,
    field: FieldGroupFieldConfig
  ): Promise<void> {
    const slugs = this.getComponentSlugs(field);

    for (const slug of slugs) {
      try {
        const meta = await this.registryService.getComponent(slug);
        const where = this.whereAnd({
          [STORAGE_FORMAT.columns.parentId]: parentId,
          [STORAGE_FORMAT.columns.parentTable]: parentTable,
          [STORAGE_FORMAT.columns.parentField]: fieldName,
        });
        // The field groups placed directly in each instance go with it, at every depth.
        const rows = await this.adapter.select<{ id: string }>(meta.tableName, {
          where,
          columns: ["id"],
        });
        await this.deleteNestedInstances(
          this.adapter,
          undefined,
          meta.tableName,
          rows.map(row => row.id)
        );
        await this.adapter.delete(meta.tableName, where);
      } catch (error) {
        // As in the transaction's delete: rows under a moved table are not gone.
        const refusal = await refusalAfterFollowing({
          adapter: this.adapter,
          rows: this.registryService,
          error,
        });
        if (refusal !== undefined) throw refusal;
        this.logger.debug("Could not delete component data for field", {
          slug,
          fieldName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async deleteFieldComponentDataInTx(
    tx: TransactionContext,
    parentId: string,
    parentTable: string,
    fieldName: string,
    field: FieldGroupFieldConfig,
    /** See {@link DeleteComponentDataParams.strict}. */
    strict = false
  ): Promise<void> {
    const slugs = this.getComponentSlugs(field);

    for (const slug of slugs) {
      try {
        // Resolve the component on the transaction's own connection: on a small
        // pool the delete transaction already holds the only connection, so a
        // pooled registry read here could wait on itself and hang the delete.
        const meta = await this.registryService.getComponent(
          slug,
          tx.getDrizzle()
        );
        const where = this.whereAnd({
          [STORAGE_FORMAT.columns.parentId]: parentId,
          [STORAGE_FORMAT.columns.parentTable]: parentTable,
          [STORAGE_FORMAT.columns.parentField]: fieldName,
        });
        // The field groups placed directly in each instance go with it, at every depth.
        const rows = await tx.select<{ id: string }>(meta.tableName, {
          where,
          columns: ["id"],
        });
        await this.deleteNestedInstances(
          tx,
          tx.getDrizzle(),
          meta.tableName,
          rows.map(row => row.id)
        );
        await tx.delete(meta.tableName, where);
      } catch (error) {
        // Rows under a moved table are not gone: the delete is refused rather than skipping them.
        await raiseIfMoved({
          adapter: this.adapter,
          error,
          executor: tx.getDrizzle(),
        });
        if (strict) throw this.mappedFailure(error);
        this.logger.debug("Could not delete component data for field in tx", {
          slug,
          fieldName,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /**
   * What a failed save off any transaction is raised with: the storage-moving refusal when it met
   * field-group storage the migration moved under this process, the process then addressing it
   * under its current names, so the same save succeeds when retried. Otherwise as `mappedFailure`;
   * storage no migration has made yet is not a move.
   */
  private async saveFailure(error: unknown): Promise<NextlyError> {
    const refusal = await refusalAfterFollowing({
      adapter: this.adapter,
      rows: this.registryService,
      error,
    });
    return refusal ?? this.mappedFailure(error);
  }

  /**
   * A failure as a save raises it: an already-mapped NextlyError (and ServiceError shims, which
   * share the cross-realm brand) as it is, so a factory-thrown error is not wrapped twice, and
   * anything else as a raw database error, normalised first (toDbError) so its kind survives.
   */
  private mappedFailure(error: unknown): NextlyError {
    if (NextlyError.is(error)) return error;
    return NextlyError.fromDatabaseError(toDbError(this.dialect, error));
  }

  private async getExistingInstances(
    tableName: string,
    parentId: string,
    parentTable: string,
    fieldName: string
  ): Promise<ComponentRow[]> {
    try {
      return rememberStored(
        await this.adapter.select<ComponentRow>(tableName, {
          where: this.whereAnd(instanceKey(parentId, parentTable, fieldName)),
          orderBy: INSTANCE_ORDER,
        }),
        tableName
      );
    } catch (error) {
      // As on a transaction: a moved table still holds its instances.
      await raiseIfMoved({ adapter: this.adapter, error });
      this.logger.debug("Could not query component table", {
        tableName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  private async getExistingInstancesInTx(
    tx: TransactionContext,
    tableName: string,
    parentId: string,
    parentTable: string,
    fieldName: string
  ): Promise<ComponentRow[]> {
    // A restore's write ({@link SaveComponentDataParams.exact}) finds the
    // instances as they stand now, through the transaction's locking view, as
    // its clearing of the target (`clearRestoreTargetInTransaction`) found the
    // ones it keeps: on MySQL a plain read answers from the transaction's
    // snapshot, and would take a kept instance a save committed since for one
    // to insert under an id the table already holds.
    const read =
      writeScope.getStore()?.exact === true
        ? lockingReads(tx, this.adapter.dialect)
        : tx;
    try {
      return rememberStored(
        await read.select<ComponentRow>(tableName, {
          where: this.whereAnd(instanceKey(parentId, parentTable, fieldName)),
          orderBy: INSTANCE_ORDER,
        }),
        tableName
      );
    } catch (error) {
      // A table this running instance has not registered is refused, not
      // read as empty: taken for empty, the save judges an update a create
      // and writes a second instance beside the one it could not see.
      if (isUnregisteredTable(error)) throw error;
      // A moved table still holds its instances: the save is refused rather than judged a create.
      await raiseIfMoved({
        adapter: this.adapter,
        error,
        executor: tx.getDrizzle(),
      });
      this.logger.debug("Could not query component table in tx", {
        tableName,
        error: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
  }

  /**
   * Write one field-group instance's row and its translated values, alike through the pool or a
   * transaction: an update of the stored row `existing` names, else an insert into `tableName`.
   * Returns the row it was written as, which the field groups placed in it name as their parent.
   */
  private async writeInstanceRow(
    store: Pick<TransactionContext, "insert" | "update" | "selectOne">,
    // The transaction's companion writer; omitted, the pooled adapter writes the companion row.
    companionWriter:
      | ReturnType<FieldGroupMutationService["txWriteAdapter"]>
      | undefined,
    params: {
      existing: { id: string; tableName: string } | undefined;
      /** The id a new instance was given; see `newInstanceId`. */
      givenId?: unknown;
      /** That id is the stored instance's this one is put in place of (`prepareZoneBlock`). */
      givenIdReplaced?: boolean;
      tableName: string;
      split: Pick<
        Awaited<
          ReturnType<FieldGroupMutationService["splitLocalizedComponent"]>
        >,
        "schema" | "main" | "companion" | "sharedStructures"
      >;
      componentFields: FieldConfig[];
      parent: { parentId: string; parentTable: string; fieldName: string };
      order: number;
      // A zone's row records which field group it holds; a repeatable's table says so already.
      componentType: string | null;
      locale: string | undefined;
      /** The write's transaction, which the overlays are pruned on; left out, the pool. */
      tx?: TransactionContext;
    }
  ): Promise<{ id: string; tableName: string }> {
    const { existing, split, componentFields, order, componentType } = params;
    let written: { id: string; tableName: string };
    // The structures the stored row holds before this write, of its containers: what a prune
    // tells a component instance that changed type by. Read only for a row a container is
    // written to.
    const before =
      existing && split.sharedStructures.length > 0
        ? ((await store.selectOne<Record<string, unknown>>(existing.tableName, {
            where: this.whereEq("id", existing.id),
            columns: split.sharedStructures.map(written => written.column),
          })) ?? undefined)
        : undefined;
    if (existing) {
      const updateData = this.restoredWhole(
        this.serializeComponentRow(
          split.main,
          componentFields,
          existing.tableName
        ),
        componentFields,
        existing.tableName
      );
      updateData[STORAGE_FORMAT.columns.order] = order;
      if (componentType !== null) {
        updateData[STORAGE_FORMAT.columns.type] = componentType;
      }
      updateData.updated_at = this.formatDateForDb();
      await store.update(
        existing.tableName,
        updateData,
        this.whereEq("id", existing.id),
        { returning: ["id"] }
      );
      written = existing;
    } else {
      const row = this.buildInsertRow({
        data: split.main,
        id: await this.newInstanceId(store, params.tableName, params.givenId, {
          owner: params.parent,
          replacedId: params.givenIdReplaced === true,
        }),
        componentFields,
        tableName: params.tableName,
        ...params.parent,
        order,
        componentType,
      });
      await store.insert(params.tableName, row, { returning: ["id"] });
      written = { id: row.id as string, tableName: params.tableName };
    }
    if (split.schema) {
      await this.upsertLocalizedComponent(
        split.schema,
        written.id,
        split.companion,
        params.locale,
        companionWriter,
        {
          written: split.sharedStructures,
          before,
          ...(params.tx ? { tx: params.tx } : {}),
        }
      );
    }
    return written;
  }

  /**
   * The id a new instance is inserted under. A restore's write keeps the UUID it was given
   * (`keptInstanceId`). Any other write keeps a given UUID only where it is free in the table
   * (`usableGivenInstanceId`), and a fresh id otherwise. So does an instance put in place of the
   * field's one stored instance: a language's held text is kept by the id of the instance it was
   * written for (`heldOverlayOn`), so the text held for the stored one is never laid on it, and a
   * language published after another finds its text under the id its change gave the instance.
   *
   * In a publish (`givenIds`), every write keeps a given UUID by the same rule, stores an instance
   * given any other id under a new UUID, and records the id the instance went under where it is not
   * the given one, so each later write of the publish names the same instance (`withRecordedId`).
   * Two documents published at the same moment, each giving the same never-stored UUID, both find
   * it free: the second insert is refused by the table's primary key, and that publish fails and
   * rolls back, its records with it (they live only in its memory). Nothing is lost, and publishing
   * again stores the instance under a new id.
   */
  private async newInstanceId(
    store: Pick<TransactionContext, "selectOne">,
    tableName: string,
    given: unknown,
    options: {
      owner?: InstanceOwner;
      /** `given` is the stored instance's this one is put in place of, of another field group. */
      replacedId?: boolean;
    } = {}
  ): Promise<string> {
    const scope = writeScope.getStore();
    const givenIds = scope?.givenIds;
    // The replaced instance's id names it, its records and each language's text held for it: a
    // new instance of another field group never takes it.
    const usable = (id: string) =>
      options.replacedId === true
        ? Promise.resolve(crypto.randomUUID())
        : usableGivenInstanceId(store, tableName, id);
    // Any id the held change gave, a UUID or not: one that is no UUID is stored under a new one,
    // recorded so each later write of the publish names the same instance.
    if (
      givenIds !== undefined &&
      options.owner !== undefined &&
      scope?.exact !== true &&
      typeof given === "string" &&
      given !== ""
    ) {
      const stored = await usable(given);
      if (stored !== given)
        givenIds.set(givenIdKey(options.owner, given), stored);
      return stored;
    }
    const kept = keptInstanceId(given);
    if (kept === undefined) return crypto.randomUUID();
    if (writeScope.getStore()?.exact === true) return kept;
    return usable(kept);
  }

  private buildInsertRow(params: {
    data: ComponentInstanceData;
    /** The id to insert under (`newInstanceId`); left out, a fresh one. */
    id?: string;
    componentFields: FieldConfig[];
    /** The table the row is inserted into. */
    tableName: string;
    parentId: string;
    parentTable: string;
    fieldName: string;
    order: number;
    componentType: string | null;
  }): Record<string, unknown> {
    const {
      data,
      componentFields,
      tableName,
      parentId,
      parentTable,
      fieldName,
      order,
      componentType,
    } = params;

    const now = this.formatDateForDb();
    const serializedFields = this.serializeComponentRow(
      data,
      componentFields,
      tableName
    );

    return {
      id: params.id ?? crypto.randomUUID(),
      [STORAGE_FORMAT.columns.parentId]: parentId,
      [STORAGE_FORMAT.columns.parentTable]: parentTable,
      [STORAGE_FORMAT.columns.parentField]: fieldName,
      [STORAGE_FORMAT.columns.order]: order,
      [STORAGE_FORMAT.columns.type]: componentType,
      ...serializedFields,
      created_at: now,
      updated_at: now,
    };
  }

  /**
   * Judges a field's one instance before its write ({@link prepareInstanceForWrite}) and says
   * whether to write it. A new one nobody filled in (no stored row, no id of its own, and nothing
   * but blanks and defaults) is judged as any new instance is and stays absent where only required
   * fields it leaves empty refuse it. Every other instance is judged and written as sent: one with
   * an id may be a part of a held change whose text another language's change lays on it, which
   * this write cannot see, so it is never left out here.
   */
  private async judgeOneInstance(
    params: SingleInstanceSave,
    meta: { slug?: string; fields: FieldConfig[] },
    storedId: string | undefined
  ): Promise<boolean> {
    const fresh =
      storedId === undefined &&
      params.data.id === undefined &&
      untouchedOptionalInstance(params.placedBy, params.data, meta.fields);
    const judged = await this.prepareInstanceForWrite(
      params.data,
      meta.fields,
      storedId !== undefined ? "update" : "create",
      params.req,
      meta.slug,
      storedId,
      // The host write, seen through `instanceWriteOf`, as the write in a
      // transaction hands it: a validator judging by it is not left blind.
      params.write,
      params.assembledFromStorage,
      undefined,
      fresh
    );
    if (judged === "absent") params.absent?.add(params.fieldName);
    return judged === "written";
  }

  /**
   * After an instance is judged: true where it stays absent (`absentWhenOnlyRequired`, and required
   * fields it leaves empty are all that refuse it), a refusal where anything else does, and false
   * where nothing does. Absence is decided from the issues as judged; only a refusal's issues pass
   * through what the writer may see.
   */
  private async absentOrRefused(
    issues: ValidationIssue[],
    absentWhenOnlyRequired: boolean | undefined,
    seen: Parameters<
      FieldGroupMutationService["instanceIssuesTheWriterMaySee"]
    >[1]
  ): Promise<boolean> {
    if (issues.length === 0) return false;
    if (absentWhenOnlyRequired === true && refusedOnlyForRequired(issues)) {
      return true;
    }
    throw NextlyError.validation({
      errors: await this.instanceIssuesTheWriterMaySee(issues, seen),
    });
  }

  /**
   * Enforce the component schema on an instance before it is persisted.
   * Component instances live in their own tables, so the parent entry's
   * validate/hash pass never reaches them; without this, required / length /
   * range / option rules on component fields go unchecked server-side and a
   * `password` field inside a component would be stored in plaintext.
   * Validation runs before hashing so length rules see the plaintext value,
   * matching the parent entry pipeline. `mode` is "update" for an instance
   * that already exists (so a write-only password left empty keeps the stored
   * hash) and "create" for a new one. An update's rules are told the id of the
   * row it updates: `storedId` where the save path names it, and otherwise the
   * instance's own id, which the save path has matched to a stored row before
   * choosing "update".
   *
   * `req` is the parent write's request context. It reaches the field
   * validators unchanged, so a rule on a component field sees the same `user`
   * a rule on a top-level field would. Defaults to an empty record: a caller
   * with no request (an internal write, a seed) supplies no context, which is
   * what an unauthenticated write looks like anyway.
   */
  private async prepareInstanceForWrite(
    instance: ComponentInstanceData,
    componentFields: FieldConfig[],
    mode: "create" | "update",
    req: Record<string, unknown> = {},
    /**
     * The field group's slug, so a `defaultValue` written as a FUNCTION can be
     * read from the field-level registry. The fields above come from the
     * stored definition, which carries constants and cannot carry a function.
     */
    slug: string | undefined,
    storedId: string | undefined,
    /** The host write's context, seen through {@link instanceWriteOf}. */
    write: EntryWriteContext | NotAnEntryWrite,
    /** See {@link SaveComponentDataParams.assembledFromStorage}. */
    assembledFromStorage?: boolean,
    /**
     * The field rules' operation where it is not `mode`'s: an instance put in place of a field's
     * one stored instance is a new row, judged by the field group's update rules.
     */
    rulesAs?: "update",
    /**
     * A new instance nobody filled in (`judgeOneInstance`): where required fields it leaves empty
     * are all that refuse it, nothing is written for it and this answers "absent" instead of
     * refusing. Asked of the issues as judged, before any is hidden from the writer, so what the
     * writer may read never decides whether the write is accepted.
     */
    absentWhenOnlyRequired?: boolean
  ): Promise<"written" | "absent"> {
    // As a restore's write judges it, where it is one (`judgingOf`), and with
    // what the field rules would change in silence refused there.
    const {
      mode: judgedMode,
      storedId: judgedStoredId,
      rules,
    } = judgingOf(mode, storedId, instance.id);
    const rulesMode = rulesModeOf(judgedMode, rulesAs);
    refuseUnkeptInstanceId(instance);
    // The shared part alone holds no language's text: a new instance's empty translated values
    // there say nothing, and are left unset, so its defaults are its own (`textLeftToLanguages`).
    const textLeft = await this.textLeftToLanguages(slug);
    if (judgedMode === "create") withoutEmptyText(instance, textLeft);
    // Whether a translated field is given is left to the languages going live with it; published
    // with no language, nothing will give a new instance its text, so its required translated
    // fields are judged here, defaults filled, as an entry's publish judges them.
    const requiredLeft =
      judgedMode === "create" &&
      writeScope.getStore()?.languageGoesWith === false
        ? {}
        : textLeft;
    const restoredHashes = rules
      ? await refusingSilentChanges(
          instance,
          {
            code: "FIELD_NOT_WRITABLE",
            message: "The person this restore runs for may not set this field.",
          },
          () =>
            this.judgeInstanceForWrite(
              instance,
              componentFields,
              judgedMode,
              slug,
              judgedStoredId,
              rulesMode
            )
        )
      : new Set<string>();
    // Reduced in place, and before validation, because both halves of the write
    // depend on it. A validator is written against a field's public value, the
    // document id, and would otherwise be handed the populated row. The
    // localized split then copies values out of this same object into the
    // companion payload, which never reaches `serializeComponentRow` — so a
    // reference left populated here is stored there as a snapshot of the row.
    // Read through `fieldsStoredOnRow`, so a relationship inside a group with no
    // name, whose value sits on the instance as one beside the group does, is
    // reduced too.
    normalizeRelationshipFields(instance, fieldsStoredOnRow(componentFields));

    // The components nested in this one: their schemas judge one held in a group or repeater here,
    // whose value no component write of its own reaches, and tell a seeded value from a real one.
    const nested = await this.nestedComponentsOf(componentFields);
    // The stored definition carries no functions, so a component field's own
    // `validate` is attached from the field-level registry, as the parent's
    // fields are; without it that validator never ran on any write.
    // Every field is judged, a field group placed directly among them included: what such a field
    // holds is a row of its own, judged by its own write one level down, so here only what the
    // field itself asks of the instance applies, a required one included.
    const issues = await validateEntryData(
      instance,
      slug
        ? attachFieldValidators("fieldGroup", slug, componentFields)
        : componentFields,
      {
        mode: judgedMode,
        req,
        // An assembled write carries the row's own component values, and
        // the floor leaves those to the row, as the entry gate judged them.
        ...(assembledFromStorage ? { assembledFromStorage: true } : {}),
        componentFields: nested,
        fieldGroupRow: true,
        // Where its decimals are kept as floating-point numbers (SQLite), their bounds are as exact
        // as those numbers.
        dialect: this.adapter.dialect,
        // A field type that reads the library judges this instance with the
        // host write's context, as it judges the host's own field.
        ...instanceValidationWrite(write, componentFields),
        // The shared part alone writes no language's text: whether a translated field is given
        // is each language's to answer, as the publish judged the document going live.
        ...requiredLeft,
      }
    );
    issues.push(
      ...(await this.instanceDropIssues(instance, componentFields, {
        mode: judgedMode,
        slug,
        storedId: judgedStoredId,
        nested,
        req,
        write,
      }))
    );
    if (
      await this.absentOrRefused(issues, absentWhenOnlyRequired, {
        instance,
        componentFields,
        slug,
        storedId: judgedStoredId,
      })
    ) {
      return "absent";
    }
    // After validation, which judges what the writer sent: each password an
    // update left out of a container keeps its stored hash, whoever writes.
    // The same stored containers are what its repeater rows keep their ids
    // against, below; read once, and only where either step can use them.
    // They are read as a read of the instance in this language serves them —
    // the assembled form validation judged the write against — so a row
    // validation kept, persistence keeps, its translations with it: paired
    // against the raw structure instead, a slide whose text another language
    // holds is minted a fresh id, and the overlays of the slide it replaces
    // are pruned with it.
    const keep = new Set(restoredHashes);
    const reach = reachOf(nested);
    const carriesPasswords = reachesPasswordField(componentFields, reach);
    const stored =
      judgedMode === "update" &&
      slug !== undefined &&
      judgedStoredId !== undefined &&
      (carriesPasswords || reachesRepeaterField(componentFields, reach))
        ? await this.storedInstance(slug, judgedStoredId, componentFields)
        : undefined;
    if (carriesPasswords && stored) {
      const carried = carryStoredPasswords(
        instance,
        stored,
        componentFields,
        reach
      );
      for (const hash of carried) keep.add(hash);
    }
    // Through the field groups held inline in this one's containers too: their
    // passwords are stored in those containers, which no save of their own
    // reaches.
    await refusingSilentChanges(
      instance,
      {
        code: "PASSWORD_NOT_RESTORED",
        message:
          "A password is never restored. Leave it out, and set it again once the entry is back.",
      },
      () => hashPasswordFieldValues(instance, componentFields, reach, keep)
    );
    // Last, once the field rules and the password pass have decided the
    // value: every repeater row in the instance gets its saved id, paired
    // with the stored instance's rows on an update and fresh on a create.
    // The instance's own id is not a field and is left as the save path set
    // it.
    // A restore's write (`exact`), and a write restoring a version, write what they hold: never
    // refused for a row id (`rowIdOptionsInScope`).
    assignRepeaterRowIds(
      instance,
      stored,
      componentFields,
      reach,
      rowIdOptionsInScope()
    );
    return "written";
  }

  /**
   * The field group's own rules on one instance about to be written, and on
   * what its defaults bring in for a new one; see `prepareInstanceForWrite`.
   * Returns the stored hashes an update's restore put back.
   */
  /**
   * `issues` as the writer may be told them: an instance can hold stored
   * values, a promoted draft's among them, and an issue on a field of it the
   * writer may not read is told without naming it or its value, by the field
   * group's own read rules. Trusted writes are told every issue. A write
   * with no caller to judge was already refused by the write rules
   * (`applyInstanceWriteRules`), which ask the same.
   */
  private async instanceIssuesTheWriterMaySee(
    issues: ValidationIssue[],
    args: {
      instance: ComponentInstanceData;
      componentFields: FieldConfig[];
      slug: string | undefined;
      storedId: string | undefined;
      /** The language the instance's values are in, where not the write's. */
      readLanguage?: RuleLanguage;
    }
  ): Promise<ValidationIssue[]> {
    const access = writeScope.getStore()?.access;
    if (access === undefined || args.slug === undefined) {
      throw NextlyError.internal({
        logContext: {
          reason: "field-group-write-unjudged",
          fieldGroup: args.slug ?? null,
        },
      });
    }
    return issuesTheReaderMaySee(issues, {
      kind: "fieldGroup",
      slug: args.slug,
      document: args.instance,
      fields: args.componentFields,
      entryId: args.storedId,
      ...(args.readLanguage === undefined
        ? {}
        : { readLanguage: args.readLanguage }),
      reader: {
        user: access.user,
        authenticatedScope: access.authenticatedScope,
        overrideAccess: access.overrideAccess,
        grants:
          access.grants ??
          callerAccessGrants(
            access.user,
            access.authenticatedScope,
            undefined,
            access.visitor
          ),
      },
    });
  }

  private async judgeInstanceForWrite(
    instance: ComponentInstanceData,
    componentFields: FieldConfig[],
    mode: "create" | "update",
    slug: string | undefined,
    storedId: string | undefined,
    /**
     * An operation the field rules are asked about besides `mode`'s: an instance put in place of
     * a field's one stored instance is the new row `mode` says, which takes its defaults, and is
     * judged by the update rules too, as the stored one's values are.
     */
    rulesMode: "create" | "update" = mode
  ): Promise<ReadonlySet<string>> {
    // The id an update's rules are told: the row the save updates.
    const ruleId =
      storedId ??
      (mode === "update" && typeof instance.id === "string"
        ? instance.id
        : undefined);
    // Each operation asked: `mode`'s, and `rulesMode`'s where it is another.
    const judge = async (): Promise<ReadonlySet<string>> => {
      const kept = new Set<string>();
      for (const operation of new Set([mode, rulesMode])) {
        const hashes = await this.applyInstanceWriteRules(
          instance,
          operation,
          slug,
          ruleId,
          componentFields
        );
        for (const hash of hashes) kept.add(hash);
      }
      return kept;
    };
    const restoredHashes = await judge();
    // A new instance takes its declared defaults before validation, as a new
    // entry does, so a required child with a default is not refused on an
    // instance the caller could not have completed. An existing instance is
    // left alone: its absent keys are the caller's patch, not missing values.
    // A restore's write takes none: a value it was not given stays empty, and
    // a required one is refused by validation.
    if (mode === "create" && writeScope.getStore()?.exact !== true) {
      const given = new Set(
        Object.keys(instance).filter(name => instance[name] !== undefined)
      );
      applyFieldDefaults(
        instance,
        componentFields,
        slug ? getFieldFunctions("fieldGroup", slug) : undefined
      );
      defaultedFields.set(
        instance,
        new Set(Object.keys(instance).filter(name => !given.has(name)))
      );
      // Judged again: a default is a value like any other, so a field the
      // writer may not create does not take one, as an entry's does not.
      await judge();
      // A default can bring in a field group of its own, held inline in a
      // group or repeater here, after the parent write judged the inline
      // ones: judged now, by that field group's own rules.
      await this.judgeInlineFieldGroupsOf(instance, componentFields);
    }
    return restoredHashes;
  }

  /**
   * The field group's own write rules on one instance, in place, before
   * anything else reads it: a field the writer may not set is removed, as the
   * parent entry's own fields are judged. `mode` is the instance's own: one
   * that already exists is an update, judged with `storedId`, the id of the
   * row the save updates, so a field removed here keeps its stored value (an
   * existing instance is written key by key); a new one is a create.
   *
   * Every save binds who the write is made as on its scope, so an instance
   * reached without one, or without the field group's slug to look its rules
   * up by, cannot be judged and is refused rather than written unjudged.
   */
  private async applyInstanceWriteRules(
    instance: ComponentInstanceData,
    mode: "create" | "update",
    slug: string | undefined,
    storedId: string | undefined,
    componentFields: readonly FieldConfig[]
  ): Promise<ReadonlySet<string>> {
    const access = writeScope.getStore()?.access;
    if (access === undefined || slug === undefined) {
      throw NextlyError.internal({
        logContext: {
          reason: "field-group-write-unjudged",
          fieldGroup: slug ?? null,
        },
      });
    }
    if (access.overrideAccess) return new Set();
    // The instance as it is stored, in the write's language. An existing
    // instance is written key by key, so its rules read `data` as this with
    // the save laid over it (`applyFieldWriteAccess`'s `entry`): a rule
    // reading a field the save leaves out reads its stored value. Its
    // translated values are read whole where an update rule can read them.
    const whole =
      mode === "update" && storedId !== undefined
        ? await this.storedInstance(slug, storedId, componentFields, {
            everyTranslated: hasFieldAccessRule("fieldGroup", slug, "update"),
          })
        : undefined;
    const judge = (data: Record<string, unknown>) =>
      applyFieldWriteAccess({
        kind: "fieldGroup",
        slug,
        data,
        operation: mode,
        user: access.user,
        authenticatedScope: access.authenticatedScope,
        overrideAccess: false,
        // The id of the row the save updates, never the one the instance was
        // sent with: a new instance is stored under an id of its own, and a
        // single field group's row is updated whatever id is sent.
        id: mode === "update" ? storedId : undefined,
        grants: access.grants,
        ...(whole === undefined ? {} : { entry: whole }),
      });
    // Its containers, from the same read.
    const stored =
      whole === undefined
        ? undefined
        : storedContainers(whole, componentFields);
    if (!stored || storedId === undefined) {
      await judge(instance);
      return new Set();
    }
    const instanceId = storedId;
    const unread = await unreadBy({
      entity: { kind: "fieldGroup", slug },
      id: instanceId,
      // The whole instance, as a read of it is judged: a rule on a container
      // reads its plain siblings too.
      stored: () => this.storedInstance(slug, instanceId, componentFields),
      fields: componentFields,
      source: this.nestedFieldsSource(),
      access,
      executor: writeScope.getStore()?.executor,
    });
    const nested = await this.nestedComponentsOf(
      componentFields as FieldConfig[]
    );
    await keepContainersAtStored(
      instance,
      stored,
      judge,
      unread,
      shapeDefinitionsIn(componentFields, slug => nested?.(slug))
    );
    // The stored hashes the write may put back, so the hashing pass leaves
    // them as they are: at every depth, as the hashing pass reaches them.
    return storedPasswordValues(
      stored,
      componentFields,
      reachOf(await this.nestedComponentsOf(componentFields as FieldConfig[]))
    );
  }

  /**
   * Every value a stored instance holds, by field name, as a read of it in the
   * write's language serves it: its own row, with each translated field put
   * together from its companion row in that language as a read puts it
   * (`fillCompanionFields`), a container's structure with that language's text
   * laid over it. The same values validation judges an instance's write
   * against, and what its repeater rows keep their ids against: paired
   * against anything rawer, a slide whose text another language holds is
   * minted a fresh id, and the overlays of the slide it replaces are pruned
   * with it.
   */
  private async storedInstance(
    slug: string,
    instanceId: string,
    componentFields: readonly FieldConfig[],
    read: StoredRead = {}
  ): Promise<Record<string, unknown>> {
    const storedRow = await this.storedRowsOf(slug);
    const instance = {
      ...storedFieldValues(storedRow(instanceId), componentFields),
      id: instanceId,
    };
    const translated = await this.translatedRow(
      slug,
      instanceId,
      componentFields,
      read
    );
    if (translated) {
      fillCompanionFields({
        rows: [instance],
        companionRows: translated.row ? [translated.row] : [],
        localizedFields: translated.localizedFields,
        localeChain: [translated.locale],
      });
    }
    return instance;
  }

  /**
   * The rows of `slug`'s own table this write has read, by id: each found by
   * its table as well, never another field group's row stored under the same
   * id (`storedKey`).
   */
  private async storedRowsOf(
    slug: string
  ): Promise<(id: string) => ComponentRow | undefined> {
    const scope = writeScope.getStore();
    if (scope === undefined) return () => undefined;
    const { tableName } = await this.registryService.getComponent(
      slug,
      scope.executor
    );
    return id => scope.stored.get(storedKey(tableName, id));
  }

  /**
   * A localized field group's stored instance's companion row in the write's
   * language (`row`, absent where it has none), where its containers are
   * translated, with the fields that row translates and the language. Read on
   * the write's own connection; a failed read fails the write rather than
   * leaving a denied child unrestored.
   */
  private async translatedRow(
    slug: string,
    instanceId: string,
    componentFields: readonly FieldConfig[],
    read: StoredRead = {}
  ): Promise<
    | {
        row: Record<string, unknown> | undefined;
        localizedFields: LocalizedFieldRef[];
        locale: string;
      }
    | undefined
  > {
    if (!read.everyTranslated && !holdsContainerFields(componentFields)) {
      return undefined;
    }
    const companion = await this.readyCompanion(slug);
    if (companion === undefined || !this.localization) return undefined;
    const { scope, schema } = companion;
    const locale = resolveRequestedLocale(this.localization, scope.locale);
    // A kept instance's row is taken from its list's or zone's one read.
    const rows = read.kept
      ? (
          (
            await translationsOf(scope, slug, schema.companionTableName, [
              instanceId,
            ])
          ).get(instanceId) ?? []
        ).filter(row => String(row[COMPANION_LOCALE_COLUMN]) === locale)
      : await scope.select(schema.companionTableName, {
          where: this.whereAnd({
            [COMPANION_PARENT_COLUMN]: instanceId,
            [COMPANION_LOCALE_COLUMN]: locale,
          }),
        });
    return {
      row: rows[0],
      // With the shapes of the field groups its containers hold, as a read lays text over them.
      localizedFields: await withComponentShapes(
        schema.localizedFields,
        scope.executor
      ),
      locale,
    };
  }

  /**
   * The read rules' language for `locale`, a language a stored instance's
   * translation was found in: that language as it is stored, an inactive one
   * included (`storedLanguageFor`).
   */
  private languageOf(locale: string): RuleLanguage {
    return storedLanguageFor(this.localization, locale);
  }

  /**
   * A field group's companion table, where its translations are stored, with
   * the write's scope, where it is there to read: none off a site with
   * languages, for a field group stored whole, or before its migration.
   */
  private async readyCompanion(slug: string): Promise<
    | {
        scope: WriteScope;
        schema: NonNullable<ReturnType<typeof buildCompanionSchema>>;
      }
    | undefined
  > {
    const scope = writeScope.getStore();
    if (!scope || !this.localization) return undefined;
    const meta = await this.registryService.getComponent(slug, scope.executor);
    const schema = this.companionSchemaOf(meta);
    if (!schema) return undefined;
    // Before its migration the companion is not there, and a translated
    // container is still on the instance's own row. Off a transaction the
    // verdict is resolved here, so a cold cache cannot skip the read; inside
    // one only the cached verdict is read, which the write resolved before
    // opening it.
    const readiness =
      scope.executor === undefined
        ? await this.resolveReadinessOf(meta, schema)
        : cachedCompanionReadiness(this.adapter, schema.companionTableName);
    if (readiness !== "ready") return undefined;
    return { scope, schema };
  }

  /** Where the fields of a field group placed in an instance are read from. */
  private nestedFieldsSource(): FieldGroupFieldsSource {
    return {
      getComponentFields: async (slug, executor) =>
        (await this.registryService.getComponentBySlug(slug, executor))
          ?.fields ?? null,
    };
  }

  /**
   * The field groups `instance` holds inline, judged by their own create
   * rules on the write's own connection, in place.
   */
  private async judgeInlineFieldGroupsOf(
    instance: ComponentInstanceData,
    componentFields: readonly FieldConfig[]
  ): Promise<void> {
    const scope = writeScope.getStore();
    if (!scope) return;
    await applyInlineFieldGroupWriteAccess({
      data: instance,
      fields: componentFields,
      source: this.nestedFieldsSource(),
      operation: "create",
      access: scope.access,
      executor: scope.executor,
    });
  }

  /**
   * The schemas of the components nested in a component, for judging its instances: read on the
   * write's connection, once per write; see `writeScope`.
   */
  private nestedComponentsOf(
    componentFields: FieldConfig[]
  ): Promise<ComponentFieldResolver | undefined> {
    const scope = writeScope.getStore();
    const known = scope?.nested.get(componentFields);
    if (known) return known;
    const resolving = containedComponentResolver(
      componentFields,
      async nestedSlug =>
        (
          await this.registryService.getComponentBySlug(
            nestedSlug,
            scope?.executor
          )
        )?.fields ?? null,
      true
    );
    scope?.nested.set(componentFields, resolving);
    return resolving;
  }

  /**
   * Refuse a host write's removal of instances where a field one held asks to
   * judge its emptying and refuses the drop: a component field set to null,
   * or an instance a list leaves out, takes its fields' values away as a
   * cleared group does (`dropped-container-fields`). Each instance is judged
   * in every language it is stored in, since the removal takes each
   * translation, and with the instances of the field groups placed directly
   * in it, which go with it, at every depth. Judged by the host write's
   * caller; a save no entry write is behind removes without asking.
   */
  private async refuseRemovedInstances(
    write: EntryWriteContext | NotAnEntryWrite,
    removed: readonly RemovedInstance[],
    req: Record<string, unknown> | undefined,
    tx?: TransactionContext
  ): Promise<void> {
    const host = write as typeof write | undefined;
    if (removed.length === 0 || host === undefined || isNotAnEntryWrite(host)) {
      return;
    }
    const issues = await this.removalIssues(host, removed, req ?? {}, tx);
    if (issues.length > 0) throw NextlyError.validation({ errors: issues });
  }

  /**
   * {@link refuseRemovedInstances}' issues, at every depth: each level's
   * instances judged, then what is stored beneath all of them read together,
   * a level at a time, with the field groups listed once for the removal.
   * `ancestors` carries, for an instance of this level, the placements it is
   * stored beneath — the component each hangs from and the field of it that
   * holds it — so its issues are asked by every placement above it too. Each
   * instance is named by its table and id (`storedKey`), since two field
   * groups' tables may each hold one under the same id.
   */
  private async removalIssues(
    host: EntryWriteContext,
    removed: readonly RemovedInstance[],
    req: Record<string, unknown>,
    tx: TransactionContext | undefined,
    reached: Set<string> = new Set(),
    groups?: readonly StoredDefinition[],
    ancestors: ReadonlyMap<string, readonly RemovedPlacement[]> = new Map()
  ): Promise<ValidationIssue[]> {
    const fresh = removed.filter(({ tableName, row }) => {
      const key = `${tableName}:${String(row.id)}`;
      if (reached.has(key)) return false;
      reached.add(key);
      return true;
    });
    if (fresh.length === 0) return [];
    const issues = await this.removedLevelIssues(host, fresh, req, ancestors);
    // What is stored beneath them goes with them, found as their delete
    // finds it (`deleteNestedInstances`): by their identity as its parent,
    // in every field group's table, whatever the definitions place now.
    const listed =
      groups ??
      (await this.registryService.getAllDefinitionsOn(tx?.getDrizzle()));
    const beneath = await this.storedBeneath(fresh, listed, tx);
    const byParent = new Map(
      fresh.map(f => [storedKey(f.tableName, String(f.row.id)), f])
    );
    const below: Map<string, RemovedPlacement[]> = new Map();
    for (const held of beneath) {
      const parent = byParent.get(
        storedKey(
          String(held.row[STORAGE_FORMAT.columns.parentTable]),
          String(held.row[STORAGE_FORMAT.columns.parentId])
        )
      );
      if (parent === undefined) continue;
      below.set(storedKey(held.tableName, String(held.row.id)), [
        ...(ancestors.get(storedKey(parent.tableName, String(parent.row.id))) ??
          []),
        {
          slug: parent.slug,
          placement: String(held.row[STORAGE_FORMAT.columns.parentField] ?? ""),
        },
      ]);
    }
    issues.push(
      ...(await this.removalIssues(
        host,
        beneath,
        req,
        tx,
        reached,
        listed,
        below
      ))
    );
    return issues;
  }

  /**
   * The stored instances whose parent is one of `parents`, in each of
   * `groups`' tables, with each one's field group: what a delete of them
   * deletes one level down. Read on the write's connection, a query per
   * table for each parent table and chunk of ids, as the delete reads them,
   * and kept for the write as its other reads are.
   */
  private async storedBeneath(
    parents: readonly RemovedInstance[],
    groups: readonly StoredDefinition[],
    tx: TransactionContext | undefined
  ): Promise<RemovedInstance[]> {
    const store: RowStore = tx ?? this.adapter;
    const found: RemovedInstance[] = [];
    for (const [parentTable, ids] of idsByTable(parents)) {
      for (const group of groups) {
        const rows = await rowsBeneathAll(store, group.tableName, {
          parentTable,
          ids,
        });
        for (const row of rows) {
          found.push({
            slug: group.slug,
            fields: group.fields as FieldConfig[],
            row,
            tableName: group.tableName,
          });
        }
      }
    }
    return found;
  }

  /**
   * What the instances of one level of a removal refuse of their drop: each
   * field group's stored languages read once for all of its instances, and
   * every instance judged from them in memory. A field group holding no
   * judging field reads nothing.
   */
  private async removedLevelIssues(
    host: EntryWriteContext,
    removed: readonly RemovedInstance[],
    req: Record<string, unknown>,
    ancestors: ReadonlyMap<string, readonly RemovedPlacement[]>
  ): Promise<ValidationIssue[]> {
    const issues: ValidationIssue[] = [];
    // Each field group's own table, which names its instances in `ancestors`.
    const tableOf = new Map(removed.map(r => [r.slug, r.tableName]));
    for (const [slug, { fields, ids }] of instancesBySlug(removed)) {
      const nested = await this.nestedComponentsOf(fields);
      if (!holdsJudgedField(fields, nested)) continue;
      const languages = await this.storedLanguagesOf(slug, ids, fields);
      for (const storedId of ids) {
        issues.push(
          ...(await this.removedInstanceIssues(
            host,
            {
              slug,
              fields,
              storedId,
              nested,
              languages: languages.get(storedId) ?? [],
            },
            req,
            ancestors.get(storedKey(tableOf.get(slug) ?? "", storedId)) ?? []
          ))
        );
      }
    }
    return issues;
  }

  /**
   * What one removed instance's fields refuse of their drop, in each language
   * it is stored in, told as the instance's other issues are: at its own
   * paths, and a field the writer may not read named without its value.
   */
  private async removedInstanceIssues(
    host: EntryWriteContext,
    instance: {
      slug: string;
      fields: FieldConfig[];
      storedId: string;
      nested: ComponentFieldResolver | undefined;
      languages: readonly StoredLanguage[];
    },
    req: Record<string, unknown>,
    ancestors: readonly RemovedPlacement[]
  ): Promise<ValidationIssue[]> {
    const { slug, fields, storedId, nested } = instance;
    const issues: ValidationIssue[] = [];
    for (const { values, locale } of instance.languages) {
      const dropped = droppedWith(fields, values, "", nested);
      if (dropped.length === 0) continue;
      const found = await validateDroppedFields(dropped, {
        mode: "update",
        req,
        ...(nested === undefined ? {} : { componentFields: nested }),
        ...instanceValidationWrite(host, fields),
      });
      const told = await this.instanceIssuesTheWriterMaySee(found, {
        instance: values,
        componentFields: fields,
        slug,
        storedId,
        // A translation's issues by that language's read rules.
        ...(locale === undefined
          ? {}
          : { readLanguage: this.languageOf(locale) }),
      });
      // The placements the instance hangs by, entry root first: each level of
      // the write it sits in, then each ancestor it was stored beneath, its
      // placement field last. One the writer may not read collapses what the
      // instance held, as its own fields' rules collapse what they hold —
      // where it held anything a rule withheld: nothing withheld is nothing
      // told, and an allowed removal passes without an issue of its own.
      if (told.length > 0) {
        issues.push(
          ...((await this.placementsReadable(host, ancestors))
            ? told
            : [UNREADABLE_FIELD_ISSUE])
        );
      }
    }
    return issues;
  }

  /**
   * Whether the writer may read every placement the removed instance hangs
   * by: the write's own levels, entry root first, and each ancestor it was
   * stored beneath. Each placement's read rule is asked of the entity that
   * declares it, as a read of the instance asks it (`readableWithoutEntry`):
   * a rule that needs the entry to decide holds here too. A placement the
   * writer may not read hides what it held, so a refusal about it names
   * nothing of it.
   */
  private async placementsReadable(
    host: EntryWriteContext,
    ancestors: readonly RemovedPlacement[]
  ): Promise<boolean> {
    const scope = writeScope.getStore();
    if (scope === undefined || scope.access.overrideAccess === true) {
      return true;
    }
    const ask = async (
      kind: "collection" | "single" | "fieldGroup",
      slug: string,
      name: string
    ): Promise<boolean> => {
      const field = getFieldFunctions(kind, slug)?.[name];
      if (field === undefined) return true;
      return readableWithoutEntry(field, {
        ...(scope.access.user === undefined ? {} : { user: scope.access.user }),
        grants:
          scope.access.grants ??
          callerAccessGrants(
            scope.access.user,
            scope.access.authenticatedScope,
            scope.executor,
            scope.access.visitor
          ),
        target: fieldRuleTarget(kind, slug),
      });
    };
    for (const [at, name] of scope.placements.entries()) {
      const entity = scope.placementEntities[at];
      if (entity === undefined || entity.slug === "") continue;
      if (!(await ask(entity.kind, entity.slug, name))) return false;
    }
    for (const { slug, placement } of ancestors) {
      if (placement === "") continue;
      if (!(await ask("fieldGroup", slug, placement))) return false;
    }
    return true;
  }

  /**
   * Whether a field group's translated values cannot be judged by this
   * write: it stores per language, a companion schema builds for it, and the
   * transaction's readiness holds no verdict for that companion. The
   * verdicts the write's discovery could settle are resolved before the
   * transaction opens, in the caller's preflight
   * (`assertLocalizedFieldGroupsWritable`); one missing here is an unmigrated
   * companion, or a stored descendant a pre-transaction discovery did not
   * reach — either way its translations are not passed by unjudged. One the
   * preflight found not there yet, its values on the field group's own table,
   * is handed to the write (`preMigrationCompanions`): all it holds is on the
   * rows the removal reads, so it is judged from them.
   */
  private async translationsUnjudgedInTransaction(
    slug: string
  ): Promise<boolean> {
    const scope = writeScope.getStore();
    if (!scope || !this.localization || scope.executor === undefined) {
      return false;
    }
    const meta = await this.registryService.getComponent(slug, scope.executor);
    const schema = this.companionSchemaOf(meta);
    if (!schema) return false;
    return (
      cachedCompanionReadiness(this.adapter, schema.companionTableName) ===
        undefined &&
      scope.preMigrationCompanions?.has(schema.companionTableName) !== true
    );
  }

  /**
   * Stored instances of one field group as each language they are stored in
   * serves them, by id: each one's own row in the write's language (as
   * {@link storedInstance} reads it), and its row with each stored
   * translation laid over it, every one of which a removal takes away. Their
   * translations are read together, in chunks of ids, on the write's own
   * connection, however many instances are named.
   */
  private async storedLanguagesOf(
    slug: string,
    ids: readonly string[],
    componentFields: readonly FieldConfig[]
  ): Promise<Map<string, StoredLanguage[]>> {
    const storedRow = await this.storedRowsOf(slug);
    const own = (id: string) => ({
      ...storedFieldValues(storedRow(id), componentFields),
      id,
    });
    const companion = await this.readyCompanion(slug);
    if (companion === undefined || !this.localization) {
      // Inside a transaction whose readiness holds no verdict for this field
      // group's companion, its translated values cannot be judged: refuse the
      // write rather than pass a removal of them. The verdicts the write's
      // discovery could settle are resolved before the transaction opens, in
      // the caller's preflight (`assertLocalizedFieldGroupsWritable`); one
      // missing here is a companion this process never judged — an unmigrated
      // one among them — and the remedy is the migration the message names.
      if (
        companion === undefined &&
        this.localization !== undefined &&
        (await this.translationsUnjudgedInTransaction(slug))
      ) {
        throw NextlyError.conflict({
          reason: "state",
          message: companionNotReadyMessage("field group"),
          logContext: {
            cause: "localized-removal-without-companion",
            fieldGroup: slug,
          },
        });
      }
      return new Map(ids.map(id => [id, [{ values: own(id) }]]));
    }
    const { scope, schema } = companion;
    const byParent = await translationsOf(
      scope,
      slug,
      schema.companionTableName,
      ids
    );
    const localizedFields = await withComponentShapes(
      schema.localizedFields,
      scope.executor
    );
    const written = resolveRequestedLocale(this.localization, scope.locale);
    const laidOver = (
      id: string,
      rows: Record<string, unknown>[],
      locale: string
    ) => {
      const values = own(id);
      fillCompanionFields({
        rows: [values],
        companionRows: rows,
        localizedFields,
        localeChain: [locale],
      });
      return values;
    };
    return new Map(
      ids.map(id => {
        const rows = byParent.get(id) ?? [];
        // Its own row takes the write's language's text only where its
        // containers are translated, as `storedInstance` reads it.
        const mine = holdsContainerFields(componentFields)
          ? laidOver(
              id,
              rows.filter(
                row => String(row[COMPANION_LOCALE_COLUMN]) === written
              ),
              written
            )
          : own(id);
        return [
          id,
          [
            { values: mine },
            ...rows.map(row => {
              const locale = String(row[COMPANION_LOCALE_COLUMN]);
              return { values: laidOver(id, [row], locale), locale };
            }),
          ],
        ];
      })
    );
  }

  /**
   * What an update of an instance drops with its own repeaters and groups,
   * judged as an entry's write judges its containers
   * (`dropped-container-fields`): against the stored containers this write
   * reads for the instance, by the host write's caller.
   */
  private async instanceDropIssues(
    instance: ComponentInstanceData,
    fields: FieldConfig[],
    at: {
      mode: "create" | "update";
      slug: string | undefined;
      storedId: string | undefined;
      nested: ComponentFieldResolver | undefined;
      req: Record<string, unknown>;
      write: EntryWriteContext | NotAnEntryWrite;
    }
  ): Promise<ValidationIssue[]> {
    const target = judgeableDropTarget(at);
    if (target === undefined) return [];
    const names = watchedContainers(instance, fields, target.nested);
    if (names.length === 0) return [];
    const variants = await this.dropVariantsOf(instance, fields, target);
    // The sent rows' ids are given against the write's own language, as the
    // write stores them, and reused for every other language.
    const own = variants.find(variant => variant.locale === undefined);
    const ownHeld =
      own === undefined ? undefined : heldContainers(own.values, names);
    const keptText = await this.keptTextShapes(target.slug, names);
    const found: ValidationIssue[] = [];
    for (const { values, locale } of variants) {
      found.push(
        ...(await variantDropIssues(
          keptText === undefined
            ? instance
            : withKeptText(instance, values, keptText),
          fields,
          target,
          values,
          locale,
          names,
          ownHeld
        ))
      );
    }
    return distinctIssues(found);
  }

  /**
   * Where the write is of the shared part alone (`sharedPartAlone`), the
   * shapes of the named containers keeping one structure in every language
   * with each language's text inside, by name: that write sends their
   * structure and shared values and keeps each kept row's text as stored, so
   * its drops are judged with that text laid back over what it sends
   * (`withKeptText`). None on any other write, or where the field group's
   * translations are not stored apart.
   */
  private async keptTextShapes(
    slug: string,
    names: readonly string[]
  ): Promise<ReadonlyMap<string, SharedStructureShape> | undefined> {
    if (writeScope.getStore()?.sharedPartAlone !== true) return undefined;
    const companion = await this.readyCompanion(slug);
    if (companion === undefined) return undefined;
    const shapes = new Map<string, SharedStructureShape>();
    for (const ref of await withComponentShapes(
      companion.schema.localizedFields,
      companion.scope.executor
    )) {
      if (ref.sharedStructure && names.includes(ref.name)) {
        shapes.set(ref.name, ref.sharedStructure);
      }
    }
    return shapes;
  }

  /**
   * The stored forms one instance is judged against: every language it is
   * stored in where a container shared by them holds a judging field kept per
   * language (of the same containers the drop walk reads); its stored
   * containers otherwise.
   */
  private async dropVariantsOf(
    instance: ComponentInstanceData,
    fields: FieldConfig[],
    at: {
      slug: string;
      storedId: string;
      nested: ComponentFieldResolver | undefined;
    }
  ): Promise<StoredLanguage[]> {
    const translated = sendsTranslatedJudged(instance, fields, at.nested);
    // Read assembled, each container's structure with its language's text
    // laid over it (`storedInstance`), never the raw overlay alone.
    return translated
      ? ((await this.storedLanguagesOf(at.slug, [at.storedId], fields)).get(
          at.storedId
        ) ?? [])
      : [
          {
            values: await this.storedInstance(at.slug, at.storedId, fields, {
              kept: true,
            }),
          },
        ];
  }

  /** A write clearing a field-group field, judged as removing what it held. */
  private async refuseClearing(
    write: EntryWriteContext | NotAnEntryWrite,
    field: FieldGroupFieldConfig,
    parent: { parentId: string; parentTable: string },
    req: Record<string, unknown> | undefined,
    tx?: TransactionContext
  ): Promise<void> {
    await this.refuseRemovedInstances(
      write,
      await this.instancesHeldBy(field, parent, tx),
      req,
      tx
    );
  }

  /**
   * The instances a field-group field holds, for a write clearing the field:
   * read on the write's connection. Every one is read, since what is stored
   * beneath one goes with it whatever its field group holds now.
   */
  private async instancesHeldBy(
    field: FieldGroupFieldConfig,
    parent: { parentId: string; parentTable: string },
    tx: TransactionContext | undefined
  ): Promise<RemovedInstance[]> {
    const held: RemovedInstance[] = [];
    for (const slug of this.getComponentSlugs(field)) {
      const meta = await this.registryService.getComponent(
        slug,
        tx?.getDrizzle()
      );
      const fields = meta.fields;
      const rows = await this.heldInstancesRows(
        meta.tableName,
        parent,
        field.name,
        tx
      );
      for (const row of rows) {
        held.push({ slug, fields, row, tableName: meta.tableName });
      }
    }
    return held;
  }

  /**
   * The rows of one component table a clearing reads, for its removal to be
   * judged from: read strictly, so a read that fails refuses the clear rather
   * than passing it as a removal of nothing — what could not be read cannot
   * be judged, and the clear would delete it. A table that was moved still
   * holds its instances, so it is refused as well. The pairing reads'
   * tolerance of a missing table is not shared here: taken for empty there,
   * a write judges an update a create; taken for empty here, it deletes what
   * it never saw.
   */
  private async heldInstancesRows(
    tableName: string,
    parent: { parentId: string; parentTable: string },
    fieldName: string,
    tx: TransactionContext | undefined
  ): Promise<ComponentRow[]> {
    const read =
      tx === undefined
        ? this.adapter
        : writeScope.getStore()?.exact === true
          ? lockingReads(tx, this.adapter.dialect)
          : tx;
    try {
      return rememberStored(
        await read.select<ComponentRow>(tableName, {
          where: this.whereAnd(
            instanceKey(parent.parentId, parent.parentTable, fieldName)
          ),
          orderBy: INSTANCE_ORDER,
        }),
        tableName
      );
    } catch (error) {
      await raiseIfMoved({
        adapter: this.adapter,
        error,
        ...(tx === undefined ? {} : { executor: tx.getDrizzle() }),
      });
      throw error;
    }
  }

  /**
   * An existing instance's row values for an update, as a restore's write
   * ({@link SaveComponentDataParams.exact}) makes it: with every column a field
   * keeps on the row that the restored instance gives no value for emptied, so
   * the row holds what that instance held and nothing a later save wrote, as a
   * row the write inserted would. Every other write updates only the columns
   * it is given, and gets `row` back as it is. Only a column the table is
   * registered with is emptied: one it lacks is no value the instance holds.
   */
  private restoredWhole(
    row: Record<string, unknown>,
    fields: FieldConfig[],
    tableName: string
  ): Record<string, unknown> {
    if (writeScope.getStore()?.exact !== true) return row;
    const registered = registeredComponentColumns(this.adapter, tableName);
    if (registered === undefined) return row;
    const emptied: Record<string, null> = {};
    for (const field of fieldsStoredOnRow(fields)) {
      const name = "name" in field ? field.name : undefined;
      if (typeof name !== "string" || !componentFieldHasColumn(field)) continue;
      const column = toSnakeCase(name);
      if (column in row || !registered.has(column.toLowerCase())) continue;
      emptied[column] = null;
    }
    return { ...emptied, ...row };
  }

  /** An existing instance's row values for an update: its fields' columns, and when it changed. */
  private updatedRow(
    data: ComponentInstanceData,
    fields: FieldConfig[],
    tableName: string
  ): Record<string, unknown> {
    return {
      ...this.serializeComponentRow(data, fields, tableName),
      updated_at: this.formatDateForDb(),
    };
  }

  private serializeComponentRow(
    data: ComponentInstanceData,
    fields: FieldConfig[],
    /** The table the row is written to, whose registered runtime columns are read below. */
    tableName: string
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    // The fields whose columns this row holds: those at the top, and those inside a group with no
    // name, which only lays fields out and stores them here (`fieldsStoredOnRow`). The creator and
    // the desired table read the same walk, so every value written has its column.
    const rowFields = fieldsStoredOnRow(fields);
    const topLevel = new Set<FieldConfig>(fields);
    // A table made before the fields inside a group with no name were stored has no column for
    // them until its next save or `nextly migrate`, and its runtime table leaves them out
    // (`RuntimeSchemaOptions.heldColumns`). Such a field's value is left out here too, as it was
    // before, so the write does not name a column the table lacks.
    const registered = registeredComponentColumns(this.adapter, tableName);

    // Coerce date-field strings into `Date` objects before column mapping
    // so Drizzle can bind them to `timestamp` columns. JSON request bodies
    // always deliver dates as ISO strings; without this step the adapter
    // throws `value.toISOString is not a function`. Covers every component
    // write path because both `buildInsertRow` and the in-place update
    // sites funnel through here.
    coerceDateFieldsToDate(data, rowFields);

    // A relationship read at depth comes back populated, and a multi-target one
    // as `{ relationTo, value: row }`. Serializing that as it arrives would
    // store a snapshot of the related row in the column, which later reads
    // would serve in place of reloading the target.
    normalizeRelationshipFields(data, rowFields);

    const fieldMap = new Map<string, FieldConfig>();
    for (const field of rowFields) {
      if ("name" in field && field.name) {
        fieldMap.set(field.name, field);
      }
    }

    for (const [key, value] of Object.entries(data)) {
      if (COMPONENT_META_KEYS.has(key)) {
        continue;
      }

      const field = fieldMap.get(key);
      if (!field) {
        continue;
      }
      // A declared field with no column on the instance row — a virtual one,
      // whose value a read computes and a round-tripped document carries back —
      // is not written: naming it would address a column the table lacks and
      // fail the whole write. The descriptor's rule, so the row matches the
      // table the pipeline generated.
      if (!componentFieldHasColumn(field)) {
        continue;
      }

      const columnName = toSnakeCase(key);
      if (
        registered !== undefined &&
        !topLevel.has(field) &&
        !registered.has(columnName.toLowerCase())
      ) {
        continue;
      }

      // A decimal in a group or a repeater of the row is stored as JSON's number; the row's own
      // decimal columns keep their text.
      result[columnName] = shouldTreatAsJson(field)
        ? toJsonColumnValue(decimalTextAsNumbers(value, field))
        : value;
    }

    return result;
  }

  /**
   * Resolve one dynamic-zone block for writing, and judge and prepare it: the
   * field group's record, the stored row the block updates, and the mode that
   * row decides.
   *
   * A block updates only a row stored as the type it claims. The id of a row
   * stored as another type names a row this block's rules and schema do not
   * describe, so a block carrying one is new, of the type it claims, and is
   * judged by a create.
   *
   * Where the field holds one instance, a block of the stored one's type that names no id is that
   * one. Taken for a new one, it would replace it, and every other language's text would go with
   * the row it replaced.
   *
   * Prepared BEFORE the caller splits: `splitLocalizedComponent` copies
   * `main` and `companion` out of the instance by value when the field group
   * is localized, so a default filled in, a relationship normalized or a
   * password hashed after the split stays on the instance and never reaches
   * the rows the write stores.
   *
   * Both save paths resolve a block exactly this way, and this is where the
   * block's own field rules run, so it has one implementation: a second copy
   * of a judgment is how two paths come to allow different things.
   *
   * Null when this write resolved no record for the type the block claims.
   */
  private async prepareZoneBlock(args: {
    field: FieldGroupFieldConfig;
    /** The field the instance is placed in, which a publish's recorded ids are kept by. */
    owner: InstanceOwner;
    /** The host write's context; see `SaveComponentDataParams.write`. */
    write: EntryWriteContext | NotAnEntryWrite;
    instance: ComponentInstanceData;
    componentType: string;
    metaCache: Map<string, DynamicFieldGroupRecord>;
    globalExistingMap: Map<string, { row: ComponentRow; tableName: string }>;
    req?: Record<string, unknown>;
    assembledFromStorage?: boolean;
    /** See {@link SaveComponentDataParams.absent}. */
    absent?: Set<string>;
  }): Promise<{
    meta: DynamicFieldGroupRecord;
    componentFields: FieldConfig[];
    instanceId: string | undefined;
    existingEntry: { row: ComponentRow; tableName: string } | undefined;
    /** Put in place of the field's one stored instance: see `asUnderReplacement`. */
    replacesTheOne: boolean;
    /** Sent under the id of the stored instance it is put in place of, of another field group. */
    underReplacedId: boolean;
  } | null> {
    const meta = args.metaCache.get(args.componentType);
    if (!meta) return null;
    const componentFields = meta.fields;
    withRecordedId(args.instance, args.owner);
    nameStoredInstance(
      args.field,
      args.instance,
      meta.tableName,
      args.globalExistingMap
    );
    const instanceId = args.instance.id;
    const storedAs =
      instanceId !== undefined
        ? args.globalExistingMap.get(instanceId)
        : undefined;
    const existingEntry =
      storedAs?.tableName === meta.tableName ? storedAs : undefined;
    // Put in place of the one instance a field holding one stores, under another id or of another
    // field group: a new row, judged by the update rules as the stored one is, so a value its
    // update rule keeps from the writer cannot be put there by replacing the instance.
    const replacesTheOne =
      existingEntry === undefined &&
      args.field.repeatable !== true &&
      args.globalExistingMap.size > 0;
    // A new instance nobody filled in, as for a field holding one kind (`saveSingleComponent`).
    const fresh =
      args.globalExistingMap.size === 0 &&
      instanceId === undefined &&
      untouchedOptionalInstance(args.field, args.instance, componentFields);
    const judged = await this.prepareInstanceForWrite(
      args.instance,
      componentFields,
      existingEntry ? "update" : "create",
      args.req,
      meta.slug,
      // The stored row an existing block is, for its stored passwords.
      existingEntry ? instanceId : undefined,
      args.write,
      args.assembledFromStorage,
      replacesTheOne ? "update" : undefined,
      fresh
    );
    if (judged === "absent") {
      args.absent?.add(args.field.name);
      return null;
    }
    return {
      meta,
      componentFields,
      instanceId,
      existingEntry,
      replacesTheOne,
      underReplacedId: storedAs !== undefined && existingEntry === undefined,
    };
  }

  private buildRowMap(rows: ComponentRow[]): Map<string, ComponentRow> {
    const map = new Map<string, ComponentRow>();
    for (const row of rows) {
      map.set(row.id, row);
    }
    return map;
  }

  private async deleteRemovedInstances(
    tableName: string,
    existingMap: Map<string, ComponentRow>,
    incomingIds: Set<string>
  ): Promise<void> {
    await this.deleteRemovedFrom(this.adapter, undefined, {
      tableName,
      removed: [...existingMap.keys()].filter(id => !incomingIds.has(id)),
    });
  }

  private async deleteRemovedInstancesInTx(
    tx: TransactionContext,
    tableName: string,
    existingMap: Map<string, ComponentRow>,
    incomingIds: Set<string>
  ): Promise<void> {
    await this.deleteRemovedFrom(tx, tx.getDrizzle(), {
      tableName,
      removed: [...existingMap.keys()].filter(id => !incomingIds.has(id)),
    });
  }

  /**
   * Delete the instances `removed` of the field group stored in `tableName`, each with the field
   * groups placed directly in it, at every depth: on the transaction or the pooled adapter.
   */
  private async deleteRemovedFrom(
    store: RowStore,
    executor: unknown,
    removed: {
      tableName: string;
      removed: readonly string[];
    }
  ): Promise<void> {
    await this.deleteNestedInstances(
      store,
      executor,
      removed.tableName,
      removed.removed
    );
    for (const id of removed.removed) {
      await store.delete(removed.tableName, this.whereEq("id", id));
    }
  }

  /**
   * Delete each stored instance of a zone that the write no longer holds, with the field groups
   * placed directly in it, at every depth.
   */
  private async deleteRemovedZoneInstances(
    store: RowStore,
    executor: unknown,
    existing: ReadonlyMap<string, { tableName: string }>,
    incomingIds: ReadonlySet<string>
  ): Promise<void> {
    for (const [id, entry] of existing) {
      if (incomingIds.has(id)) continue;
      await this.deleteRemovedFrom(store, executor, {
        tableName: entry.tableName,
        removed: [id],
      });
    }
  }

  /**
   * The field-group fields among `fields` whose instances are rows of their own, with their
   * references resolved onto the keys the save paths read: those at the top of `fields` and those
   * in a group with no name, which only lays them out and stores them where it sits. A virtual one
   * stores nothing: its value is computed on read, and a document that carries it back must not
   * become instance rows. Every field-group write, at an entry or a level down in an instance, its
   * preflight, and every delete, ask this, so they agree on which fields hold rows beneath one.
   */
  private storedFieldGroupFields(
    fields: readonly FieldConfig[]
  ): FieldGroupFieldConfig[] {
    const found: FieldGroupFieldConfig[] = [];
    for (const field of directFieldGroupFields(fields)) {
      if (!isFieldGroupField(field) || isVirtualField(field)) continue;
      found.push(withResolvedFieldGroupReferences(field));
    }
    return found;
  }

  /**
   * After one instance is written or judged, the field groups placed directly in its fields, written
   * or judged as instances whose parent is it: the same walk as an entry's, one level down. An
   * instance judged but not stored has no row of its own, so it is given an id no row holds, and
   * every field group in it is judged as new.
   */
  private async writeNestedInTx(
    tx: TransactionContext,
    instance: NestedParent,
    params: NestedWriteParams,
    validateOnly: boolean
  ): Promise<void> {
    if (this.storedFieldGroupFields(instance.fields).length === 0) return;
    await this.writeFieldGroupsInTx(
      tx,
      {
        ...params,
        parentId: instance.id ?? crypto.randomUUID(),
        parentTable: instance.tableName,
        fields: instance.fields,
        data: instance.data,
        componentSlug: params.componentSlug ?? instance.slug,
      },
      validateOnly
    );
  }

  /**
   * The field groups placed directly in an instance, judged and not written, with each one the
   * write leaves absent named in `absent` under `under`: the field holding the instance, and its
   * place where the field holds a list (`cards.1`), so `leaveOutAbsentNested` finds the instance
   * the held change carries. Every kind of field's instance is judged through this, so the held
   * change leaves out what any direct write leaves out.
   */
  private async judgeNestedInTx(
    tx: TransactionContext,
    instance: NestedParent,
    params: Omit<NestedWriteParams, "absent">,
    named: { absent: Set<string> | undefined; under: string }
  ): Promise<void> {
    const inner = named.absent ? new Set<string>() : undefined;
    await this.writeNestedInTx(
      tx,
      instance,
      { ...params, absent: inner },
      true
    );
    for (const path of inner ?? []) named.absent?.add(`${named.under}.${path}`);
  }

  /** {@link writeNestedInTx} for the pooled write. */
  private async writeNestedPooled(
    instance: NestedParent & { id: string },
    params: NestedWriteParams
  ): Promise<void> {
    if (this.storedFieldGroupFields(instance.fields).length === 0) return;
    await this.writeFieldGroupsPooled({
      ...params,
      parentId: instance.id,
      parentTable: instance.tableName,
      fields: instance.fields,
      data: instance.data,
      componentSlug: params.componentSlug ?? instance.slug,
    });
  }

  /**
   * Delete, beneath the instances `ids` of the field group stored in `tableName`, every row whose
   * parent they are, and theirs, at every depth; a row's translations go with it through the
   * companion's foreign key. Each level's ids are read before its rows are deleted, so the level
   * below can be found from them. `reached` keeps a row named as its own ancestor, which only a
   * damaged table holds, from being followed for ever.
   *
   * Every field group's table is read at each level, not only those the definitions place now: a
   * row's parent is where it was written, which a definition as it stands cannot vouch for, since
   * one that stops placing a field group leaves that one's rows stored beneath its own. Each read is
   * a lookup on the parent index, and the tables are listed once, when something is removed.
   */
  private async deleteNestedInstances(
    store: RowStore,
    executor: unknown,
    tableName: string,
    ids: readonly string[],
    reached: Set<string> = new Set(),
    listed?: readonly string[]
  ): Promise<void> {
    const fresh = ids.filter(id => !reached.has(`${tableName}:${id}`));
    if (fresh.length === 0) return;
    for (const id of fresh) reached.add(`${tableName}:${id}`);
    const tables =
      listed ?? (await this.registryService.getAllTableNames(executor));
    for (const childTable of tables) {
      for (let at = 0; at < fresh.length; at += NESTED_ID_CHUNK) {
        const where: WhereClause = {
          and: [
            {
              column: STORAGE_FORMAT.columns.parentTable,
              op: "=",
              value: tableName,
            },
            {
              column: STORAGE_FORMAT.columns.parentId,
              op: "IN",
              value: fresh.slice(at, at + NESTED_ID_CHUNK),
            },
          ],
        };
        const rows = await this.rowsBeneath(store, childTable, where);
        if (rows.length === 0) continue;
        await this.deleteNestedInstances(
          store,
          executor,
          childTable,
          rows.map(row => row.id),
          reached,
          tables
        );
        await store.delete(childTable, where);
      }
    }
  }

  /**
   * The ids of `table`'s rows matching `where`; none for a table this running instance has not
   * registered, which no write of it can have stored a row in. The refusal comes before any
   * statement is built, so a transaction it is asked in stays usable.
   */
  private async rowsBeneath(
    store: RowStore,
    table: string,
    where: WhereClause
  ): Promise<{ id: string }[]> {
    try {
      return await store.select<{ id: string }>(table, {
        where,
        columns: ["id"],
      });
    } catch (error) {
      if (isUnregisteredTable(error)) return [];
      throw error;
    }
  }

  private getComponentSlugs(field: FieldGroupFieldConfig): string[] {
    if (field.components && field.components.length > 0) {
      return field.components;
    }
    if (field.component) {
      return [field.component];
    }
    return [];
  }
}

/**
 * Whether a field group holds a repeater or a group of its own: the fields
 * whose translated text an instance's own read lays over its row.
 */
function holdsContainerFields(fields: readonly FieldConfig[]): boolean {
  return fields.some(field =>
    Array.isArray((field as { fields?: unknown }).fields)
  );
}

/**
 * The rows of a companion table belonging to `ids`, in every language, by the
 * instance each belongs to: read in chunks of {@link NESTED_ID_CHUNK} ids on
 * the write's connection.
 */
async function companionRowsOf(
  scope: WriteScope,
  table: string,
  ids: readonly string[]
): Promise<Map<string, Record<string, unknown>[]>> {
  const byParent = new Map<string, Record<string, unknown>[]>();
  for (let at = 0; at < ids.length; at += NESTED_ID_CHUNK) {
    const rows = await scope.select(table, {
      where: {
        and: [
          {
            column: COMPANION_PARENT_COLUMN,
            op: "IN",
            value: ids.slice(at, at + NESTED_ID_CHUNK),
          },
        ],
      },
    });
    for (const row of rows) {
      const parent = String(row[COMPANION_PARENT_COLUMN]);
      byParent.set(parent, [...(byParent.get(parent) ?? []), row]);
    }
  }
  return byParent;
}

/**
 * The companion rows of `ids`, by instance, as {@link companionRowsOf} reads
 * them: where every one is a kept instance of the list or zone being saved
 * and not judged yet (`holdKeptTranslations`), read once for all of those
 * still to be judged, and each handed its own rows once; read for `ids` alone
 * otherwise. So a list keeping N instances reads their translations in one
 * read, not one each.
 */
async function translationsOf(
  scope: WriteScope,
  slug: string,
  table: string,
  ids: readonly string[]
): Promise<Map<string, Record<string, unknown>[]>> {
  const kept = scope.keptTranslations?.get(slug);
  if (
    kept === undefined ||
    ids.length === 0 ||
    !ids.every(id => kept.pending.has(id))
  ) {
    return companionRowsOf(scope, table, ids);
  }
  kept.read ??= await companionRowsOf(scope, table, [...kept.pending]);
  const read = kept.read;
  for (const id of ids) kept.pending.delete(id);
  return new Map(ids.map(id => [id, read.get(id) ?? []]));
}

/**
 * Notes on the write's scope the instances a list or zone keeps, by field
 * group (`keptIdsOf`), so their translations are read together
 * (`translationsOf`), and returns what puts back what was noted before: a
 * save of the same field group nested in one of them notes its own and
 * restores these.
 */
function holdKeptTranslations(
  kept: ReadonlyMap<string, readonly string[]>
): () => void {
  const scope = writeScope.getStore();
  if (scope === undefined || kept.size === 0) return () => {};
  const held = (scope.keptTranslations ??= new Map());
  const previous = new Map(
    [...kept.keys()].map(slug => [slug, held.get(slug)] as const)
  );
  for (const [slug, ids] of kept) held.set(slug, { pending: new Set(ids) });
  return () => {
    for (const [slug, was] of previous) {
      if (was === undefined) held.delete(slug);
      else held.set(slug, was);
    }
  };
}

/**
 * Every row of `table` whose parent is one of `parent.ids` in
 * `parent.parentTable`, read as a delete of them reads it, in chunks of
 * {@link NESTED_ID_CHUNK} ids, and kept for the write as its other reads are;
 * none for a table this running instance has not registered, which no write
 * of it can have stored a row in.
 */
async function rowsBeneathAll(
  store: RowStore,
  table: string,
  parent: { parentTable: string; ids: readonly string[] }
): Promise<ComponentRow[]> {
  const found: ComponentRow[] = [];
  for (let at = 0; at < parent.ids.length; at += NESTED_ID_CHUNK) {
    const where: WhereClause = {
      and: [
        {
          column: STORAGE_FORMAT.columns.parentTable,
          op: "=",
          value: parent.parentTable,
        },
        {
          column: STORAGE_FORMAT.columns.parentId,
          op: "IN",
          value: parent.ids.slice(at, at + NESTED_ID_CHUNK),
        },
      ],
    };
    try {
      found.push(
        ...rememberStored(
          await store.select<ComponentRow>(table, { where }),
          table
        )
      );
    } catch (error) {
      if (isUnregisteredTable(error)) return [];
      throw error;
    }
  }
  return found;
}

/**
 * Whether `error` is the refusal of a table this running instance has not
 * registered, read as every not-migrated answer reads it.
 */
function isUnregisteredTable(error: unknown): boolean {
  return missingSchemaObject(error)?.object === "unregistered";
}
