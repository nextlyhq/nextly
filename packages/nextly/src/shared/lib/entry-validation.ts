/**
 * Server-side entry validation against the resolved field definitions.
 *
 * Runs at the mutation choke points (collection createEntry/updateEntry and
 * the singles update path), so every writer — admin, REST, Direct API,
 * bulk, forms, agents — hits the same rules. The admin's client-side zod
 * schema mirrors these semantics for inline UX; this pass is the
 * enforcement the client schema cannot provide.
 *
 * Issues use the canonical `{ path, code, message }` shape from
 * `ValidationPublicData`, which the admin already maps onto form fields,
 * so server-side failures render inline without extra client work.
 *
 * Semantics:
 * - `create` validates required-ness for every field; `update` follows
 *   PATCH semantics — absent keys are untouched, but a provided key must
 *   satisfy its rules (including "required fields cannot be emptied").
 * - Both the flat (`field.minLength`) and nested (`field.validation.*`)
 *   rule formats are honored, matching the builder's storage shape.
 * - Patterns are compiled only when they pass the same safe-regex guard
 *   the schema definition layer uses, so a hostile stored pattern cannot
 *   become a ReDoS on the write path.
 * - Custom `validate` functions run after built-in rules (string return =
 *   error), matching their documented contract.
 */
import { isDeepStrictEqual } from "node:util";

import safeRegex from "safe-regex2";

import { STORAGE_PRIMITIVE_AS_FIELD_TYPE } from "../../collections/fields/catalog";
import { isIconIdShape } from "../../collections/fields/types/icon";
import { isVirtualField } from "../../collections/fields/virtual";
import {
  copiedFromOf,
  type SourceReadCopy,
} from "../../domains/collections/services/copied-from";
import { instanceHeld } from "../../domains/field-groups/one-instance";
import {
  extractFieldGroupReferences,
  isFieldGroupFieldType,
} from "../../domains/field-groups/storage/field-group-field-type";
import { readFieldGroupType } from "../../domains/field-groups/storage/field-group-type-key";
import { appStoredLanguageOrder } from "../../domains/i18n/configured-locales";
import { getFieldType } from "../../domains/schema/field-types/field-type-registry";
import {
  numberFieldStoresFractions,
  type SupportedDialect,
} from "../../domains/schema/services/field-column-descriptor";
import {
  exactNumber,
  keptByDouble,
} from "../../domains/schema/value-conversion/value-readings";
import type { ValidationPublicData } from "../../errors/public-data";
import type {
  PluginDroppedValue,
  PluginFieldType,
  PluginFieldWrite,
  PluginFieldWriteCaller,
  PluginStoredValue,
  PluginStoredValuesTarget,
  PluginStoredValueTarget,
} from "../../plugins/contributions";
import { addressableFields, addressableFieldsOf } from "../addressable-fields";

import {
  decimalOrder,
  isDecimalField,
  isDecimalText,
  isWellFormedDecimal,
} from "./decimal-text";
import { detachedField } from "./detached-field";
import {
  type DroppedField,
  droppedFields,
  sendsTranslatedJudged,
  type StoredContainers,
  storedDocument,
  watchedContainers,
} from "./dropped-container-fields";
import { rememberDroppedContext } from "./dropped-issue-context";
import { applyFieldDefaults } from "./field-defaults";
import {
  attachFieldValidators,
  getFieldFunctions,
  storedAtThisLevel,
} from "./field-level-registry";
import { notAnInstance } from "./not-an-instance";
import { isPlainObject } from "./plain-copy";

export type ValidationIssue = ValidationPublicData["errors"][number];

/** Mirrors the definition layer's cap in dynamic-collection-validation. */
const MAX_REGEX_PATTERN_LENGTH = 200;

/** The signature every concrete field-config `validate` narrows from. */
type CustomFieldValidator = (
  value: unknown,
  args: { data: Record<string, unknown>; req: Record<string, unknown> }
) => string | true | Promise<string | true>;

/**
 * The minimal field shape FieldConfig and FieldDefinition both satisfy.
 * `validate` uses method syntax on purpose: concrete configs type their
 * value parameter narrowly (e.g. `CheckboxFieldValue`), and only the
 * bivariant method form accepts those narrower signatures.
 */
export interface ValidatableField {
  name?: string;
  // `string`, not the strict field-type union: this shape is satisfied by
  // both code-first FieldConfig[] and runtime FieldDefinition[], whose
  // `type` unions differ, so `string` is their only common supertype.
  type: string;
  label?: unknown;
  required?: boolean;
  /** The root virtual flag; see `isVirtualField` for both spellings. */
  virtual?: boolean;
  hasMany?: boolean;
  /**
   * Select/radio choices in FieldConfig shape; FieldDefinition reuses the
   * same key for storage options (an object), so consumers read through
   * `selectOptions()` which accepts only the array shape.
   */
  options?: unknown;
  fields?: ValidatableField[];
  validate?(
    this: void,
    value: never,
    args: { data: Record<string, unknown>; req: Record<string, unknown> }
  ): string | true | Promise<string | true>;
}

/**
 * How a write is judged. Judging stored field group rows (`judgeComponentInstances`) needs the
 * database the rows are on (`dialect`): on SQLite a row's decimal is a floating-point number, and
 * its bounds are as exact as that number. Required there by the type, so no caller leaves it out.
 */
export type ValidateEntryOptions = ValidateEntryBase &
  (
    | { judgeComponentInstances: true; dialect: SupportedDialect }
    | { judgeComponentInstances?: false; dialect?: SupportedDialect }
  );

/**
 * The options that judge a write's stored field group rows (`judgeComponentInstances`) where
 * `judge`, always naming the database they are on, as `ValidateEntryOptions` requires.
 */
export function judgingStoredRows(
  judge: boolean,
  dialect: SupportedDialect
):
  | { judgeComponentInstances: true; dialect: SupportedDialect }
  | { dialect: SupportedDialect } {
  return judge ? { judgeComponentInstances: true, dialect } : { dialect };
}

interface ValidateEntryBase {
  mode: "create" | "update";
  /** Request context forwarded to custom `validate` functions. */
  req?: Record<string, unknown>;
  /**
   * Names of the localized (companion-owned) fields for a localized-collection write. A localized
   * field stores its value per language in the `_locales` companion row, so its `required` rule is
   * enforced only for the default-locale write (see `enforceLocalizedRequired`); other locales may
   * be blank and fall back to the default language. Absent → no field is treated as localized.
   */
  localizedFieldNames?: ReadonlySet<string>;
  /**
   * Whether localized-`required` fields are enforced on this write. `true` (the default, i.e. when
   * omitted) for the default-locale write or a non-localized collection; `false` lets a blank
   * required LOCALIZED field pass because it falls back to the default language.
   */
  enforceLocalizedRequired?: boolean;
  /**
   * Whether the write keeps the entry a draft of a collection with
   * Draft/Published, so `required` waits for publishing.
   *
   * A draft is work in progress: it may be saved with a required field still
   * empty, at any depth, and the document is held to `required` whole when it
   * goes live (the publish judges it without this). Every other rule still
   * applies to the values a draft does hold: type, format, pattern, length,
   * range, options and the field types' own checks. A required password is
   * judged on the draft too, since publishing never reads one back. Absent or
   * `false`, as on every write of a collection without drafts, `required` is
   * judged as always.
   */
  draft?: boolean;
  /**
   * Whether an empty value is the value being judged rather than an omission.
   *
   * A submission that arrives empty means "not provided", so only `required`
   * has anything to say about it. A resolved DEFAULT that is empty is different:
   * it is what the config states the column will hold, so it still has to
   * satisfy that column. Without this an empty default reaches the insert with
   * neither the storage-primitive check nor the type's own `validate` having
   * run — a number-backed `defaultValue: () => ""` fails at the database, or
   * stores the wrong representation on SQLite.
   *
   * `null` and `undefined` are unaffected: they mean no value under either
   * reading, and the callers that seed defaults filter them out first.
   */
  emptyIsAValue?: boolean;
  /**
   * Whether the document was assembled from storage rather than carried by
   * the caller — a publish merging the stored row with the caller's patch, a
   * promoted working draft, a go-live document judged per language.
   *
   * Every rule still judges this document whole: that is what stops an
   * untouched stored value from reading as missing. The whole-number rule is
   * the one exception, because it alone binds values a CALLER writes — each
   * value the caller carried was already judged, and refused, at its own
   * patch gate on the way in. A stored fraction (SQLite holds 2.5 where a
   * pre-fix write put it, MySQL's column already rounded it) rides through
   * these views unchanged, and the column decides at the write, as it
   * always has.
   */
  assembledFromStorage?: boolean;
  /**
   * The paths of the document that hold a value kept from the stored row
   * because a rule denies it to this writer — `keepDeniedAtStored` puts the
   * row's value back so a whole-written container does not clear it, and
   * this write never carried it.
   *
   * The whole-number rule skips exactly these paths, on the document the
   * gate judges and in the post-hook walk: a legacy stored fraction under a
   * denied path is the row's own value, not this write's, so refusing the
   * write for it would block an edit the caller is allowed to make on a
   * value they may not see. Paths under a denied container are covered by
   * the container's own path. Nothing else is exempt — a fraction the
   * caller sends anywhere the rules let it through, or a hook produces
   * outside the denied paths, is refused as before.
   */
  storedProvenancePaths?: ReadonlySet<string>;
  /**
   * A loose document whose number fields are JSON rather than a typed
   * column — block props, form submissions, anything a plugin holds by this
   * validator's public entry point — where a fraction is as legal as a whole
   * and no column decides. The whole-number floor binds integer columns
   * alone, so it is not asked here. Absent on an entry's own document, whose
   * number fields store in typed columns the floor speaks for.
   */
  fractionalNumberStorage?: boolean;
  /**
   * The entry write being validated, for the field types that judge a value
   * against stored rows. It names who makes it ({@link JudgedEntryWrite}): a
   * validator that may only let some callers change a value refuses a write
   * that does not say.
   *
   * Required, so a path that validates a write cannot leave it out: one that
   * deliberately validates no entry write (a schema's default fill, a stored
   * value judged again) names {@link NOT_AN_ENTRY_WRITE}, and says there why.
   */
  write: JudgedEntryWrite | NotAnEntryWrite;
  /**
   * A component's fields by its slug. A component held inside a group or a
   * repeater is stored in that container's value, so the component write,
   * which validates a component's own fields, never reaches it; with this,
   * its value is validated against its component's fields here, its own
   * `validate` functions included. A component at the top level is left to
   * the component write, so nothing is judged twice. Absent: such a nested
   * component is not judged, as before.
   */
  componentFields?: (slug: string) => ValidatableField[] | undefined;
  /**
   * `false` runs no field's own `validate`, at any depth, those of a component held in a group or
   * a repeater among them: a check ahead of a save leaves them to the save, whose request they may
   * ask about and which runs each once. Every other rule is judged, a field type's own among them.
   */
  ownValidators?: boolean;
  /** Set by the walk itself once it is inside a group or repeater's value. */
  insideContainer?: boolean;
  /**
   * Whether the document is one field group's instance, which is a row of its
   * own. Its decimals are read as their text, so that no digit is lost, and
   * are taken back that way, judged by their digits. What a group or repeater
   * in it holds is one JSON value, whose numbers are read as numbers.
   */
  fieldGroupRow?: boolean;
  /**
   * Judge a top-level component's value against its own fields' rules too.
   * A component's instance is judged when it is written, so an ordinary write
   * leaves it to that write; a publish sets this, since a rule tightened since
   * the instance was saved is then judged as it goes live. Needs
   * `componentFields` to resolve the top-level components. With it comes the database the rows are
   * on (`dialect`, in `ValidateEntryOptions`): on SQLite a field group row's decimal is stored as a
   * floating-point number (a REAL), so its bounds are as exact as that number (`decimalBoundIssues`).
   */
  /**
   * `false` leaves a component held in a group or repeater unjudged by its
   * own fields' rules too. A publish in a language whose component rules are
   * not enforced sets it, as it leaves `judgeComponentInstances` off; an
   * ordinary write leaves it on, since nothing else judges such a component.
   */
  judgeContainedComponents?: boolean;
  /**
   * Set on the walk through an optional field group's one instance that nobody filled in
   * ({@link untouchedOptionalInstance}). It counts as absent, so nothing in it is required; every
   * other rule still judges what it holds.
   */
  untouchedInstance?: boolean;
}

/**
 * Which entry a validation is for, and a stored read on the write's own
 * connection.
 *
 * The read takes the field type it is scoped to as an ARGUMENT, and each plugin
 * type is handed a read already bound to its own type ({@link fieldWriteFor}).
 * So the scope is decided here, by which validator is running, and no
 * validator can widen it by naming a different type.
 */
export interface EntryWriteContext {
  readonly kind: PluginFieldWrite["kind"];
  readonly slug: string;
  readonly id?: string;
  /** The language the write is judged in; see `PluginFieldWrite.locale`. */
  readonly locale?: string;
  /**
   * The app's default language, so the write handed to a validator says
   * nothing for it, however the caller spelled it: `locale` is absent for the
   * default language on every path.
   */
  readonly defaultLocale?: string | null;
  readonly inTransaction: boolean;
  /**
   * The write's top-level payload, where it differs from the data being
   * validated: a field-group instance is validated on its own, and a plugin
   * validator inside it is still handed the write, as `PluginFieldValidateArgs.data`
   * promises (its lifecycle `status` included). Absent, that is the data.
   */
  readonly payload?: Record<string, unknown>;
  /** Who the write is made as; see `PluginFieldWrite.caller`. */
  readonly caller?: PluginFieldWriteCaller;
  /** Whether the value sits in a field-group instance; see `PluginFieldWrite.inFieldGroup`. */
  readonly inFieldGroup?: boolean;
  /**
   * The entry a create copies, as the caller's read of it minted it
   * (`readSourceCopy`); see `PluginFieldWrite.copiedFrom`. Only a minted copy
   * reaches a validator: {@link fieldWriteFor} hands on nothing else.
   */
  readonly copiedFrom?: SourceReadCopy;
  readStored(
    allowedType: string,
    target: PluginStoredValueTarget
  ): Promise<PluginStoredValue>;
  /** One field of several entries, by the rules of {@link readStored}. */
  readStoredOf(
    allowedType: string,
    target: PluginStoredValuesTarget
  ): Promise<ReadonlyMap<string, PluginStoredValue>>;
  /**
   * The entry's top-level repeaters and groups named, as its newest stored
   * form holds them, in the write's language, read together on the write's
   * own connection: what a write drops from them is judged against this
   * (`dropped-container-fields`). `unreadable` where the read is refused.
   * Absent on a write context that can't read them, which judges a drop as
   * unreadable.
   */
  readStoredContainers?(
    fields: readonly string[],
    locale: string | undefined
  ): Promise<StoredContainers>;
}

/**
 * What a validation names as its write where no entry write is behind it: a
 * schema's default fill, a stored value judged again after a schema change, a
 * value a plugin checks on its own. No document is changed by anyone, so a
 * field type that judges who writes is told so (`PluginFieldValidateArgs.
 * notAnEntryWrite`) and has nothing to ask. Each site naming it says why.
 */
export const NOT_AN_ENTRY_WRITE: NotAnEntryWrite = Object.freeze({
  notAnEntryWrite: true,
});

/** The type of {@link NOT_AN_ENTRY_WRITE}. */
export interface NotAnEntryWrite {
  readonly notAnEntryWrite: true;
}

/** Whether a validation's write is {@link NOT_AN_ENTRY_WRITE}. */
export function isNotAnEntryWrite(
  write: EntryWriteContext | NotAnEntryWrite | undefined
): write is NotAnEntryWrite {
  return (
    write !== undefined &&
    "notAnEntryWrite" in write &&
    write.notAnEntryWrite === true
  );
}

/**
 * The entry write a validation judges, or `undefined` where it names none:
 * {@link NOT_AN_ENTRY_WRITE}, or, from a caller the compiler did not check,
 * nothing at all.
 */
function entryWriteOf(
  options: Pick<ValidateEntryOptions, "write">
): JudgedEntryWrite | undefined {
  const write = options.write as ValidateEntryOptions["write"] | undefined;
  return write === undefined || isNotAnEntryWrite(write) ? undefined : write;
}

/**
 * What a plugin field type is told of the write: the write itself, that no
 * entry write is behind the value, or, from a caller the compiler did not
 * check, neither, which a type judging who writes refuses.
 */
function pluginWriteArgs(
  options: Pick<ValidateEntryOptions, "write">,
  type: string
): { write: PluginFieldWrite } | { notAnEntryWrite: true } | object {
  const write = options.write as ValidateEntryOptions["write"] | undefined;
  if (write === undefined) return {};
  return isNotAnEntryWrite(write)
    ? { notAnEntryWrite: true as const }
    : { write: fieldWriteFor(write, type) };
}

/**
 * An entry write as validation is handed it: with the caller always named, so
 * a path that judges a write cannot leave out who makes it. Trusted server
 * code is named too, as `system` (`fieldWriteCaller`), so a validator never
 * has to read "nobody named" as "trusted".
 */
export type JudgedEntryWrite = EntryWriteContext & {
  readonly caller: PluginFieldWriteCaller;
};

/**
 * The language a write is judged in, as every validator is told it: none for
 * the default language, however the caller spelled it, so validators judge it
 * the same on every path.
 */
function writtenLanguage(
  write: EntryWriteContext | undefined
): string | undefined {
  if (write === undefined) return undefined;
  return write.locale === undefined || write.locale === write.defaultLocale
    ? undefined
    : write.locale;
}

/** The write as one field type's validator may see it. */
function fieldWriteFor(
  write: EntryWriteContext,
  type: string
): PluginFieldWrite {
  const locale = writtenLanguage(write);
  // Only a copy core minted from the caller's read of its source, never a
  // look-alike that reached the write some other way.
  const copiedFrom = copiedFromOf(write.copiedFrom);
  // A read that names no language reads the one the write is judged in, so
  // every stored value a validator compares with is the same language's.
  const inWriteLanguage = <T extends { readonly locale?: string }>(
    target: T
  ): T =>
    target.locale === undefined && locale !== undefined
      ? { ...target, locale }
      : target;
  return {
    kind: write.kind,
    slug: write.slug,
    ...(write.id === undefined ? {} : { id: write.id }),
    ...(locale === undefined ? {} : { locale }),
    inTransaction: write.inTransaction,
    ...(write.caller === undefined ? {} : { caller: write.caller }),
    ...(write.inFieldGroup === true ? { inFieldGroup: true } : {}),
    ...(copiedFrom === undefined ? {} : { copiedFrom }),
    readStored: target => write.readStored(type, inWriteLanguage(target)),
    readStoredOf: target => write.readStoredOf(type, inWriteLanguage(target)),
  };
}

/** Flat-or-nested rule lookup (builder writes `validation.*`, code-first is flat). */
function rule(field: ValidatableField, key: string): unknown {
  const record = field as unknown as Record<string, unknown>;
  if (record[key] !== undefined) return record[key];
  const nested = record.validation as Record<string, unknown> | undefined;
  return nested?.[key];
}

/**
 * A field's numeric rule `key`, in either spelling (on the field or under
 * `validation`). Exported so a caller deciding whether a field can be left
 * empty reads the same rule this validator enforces.
 *
 * MySQL's driver hands a number beyond 9007199254740991 in a stored definition
 * back as text: it is the same rule, so it counts as its number. Any other
 * text, `"5"` too, is no rule.
 */
export function numberRule(
  field: ValidatableField,
  key: string
): number | undefined {
  const v = rule(field, key);
  if (typeof v === "number") return v;
  if (typeof v !== "string" || exactNumber(v) === null) return undefined;
  const read = Number(v);
  const size = Math.abs(read);
  return size > Number.MAX_SAFE_INTEGER && size < Infinity ? read : undefined;
}

/**
 * Whether the field's number values may carry a fraction. The opt-in answer
 * is the descriptor's own — `numberFieldStoresFractions` there owns the
 * question, so validation and the column cannot drift. This wrapper adds
 * what the descriptor's column question does not cover: a hasMany number
 * stores a JSON list, but the rule follows the field's whole-number
 * semantics, not the physical column; and a plugin-contributed type
 * rerouted here by its storage primitive is not a `number` field at all —
 * its primitive stores numbers as integers unconditionally, so it is never
 * exempt.
 */
function fieldJudgesFractions(field: ValidatableField): boolean {
  if (field.type !== "number") return false;
  return numberFieldStoresFractions(field);
}

/**
 * Whether `value` is a decimal written as its text, judged as the number it names. A decimal
 * column is exact, so its value may come back as text: from a read, from a version that holds
 * what a read gave, or from a group an earlier release or an import stored that way, which a save
 * then sends back. So wherever a decimal is judged, its text in the strict spelling
 * (`isWellFormedDecimal`: a sign, digits, a fraction) is that number. A field group row's own
 * decimal may also be spelled as SQLite reads a very small or large one back, with an exponent
 * (`isDecimalText`), and only there. A list of decimals (`hasMany`) holds JSON numbers and takes no text.
 */
function readsAsDecimalText(
  field: ValidatableField,
  value: unknown,
  options: ValidateEntryOptions
): value is string {
  if (!isDecimalField(field)) return false;
  if (isWellFormedDecimal(value)) return true;
  return (
    options.fieldGroupRow === true &&
    options.insideContainer !== true &&
    isDecimalText(value)
  );
}

/**
 * What a field's own validator is handed for `value`, which is written for the number: a decimal
 * read as its text is handed over as the number it names, as the same value typed into a form is,
 * where that number is exactly the text. A longer one is handed over as its text, so the validator
 * judges its every digit rather than a rounded number.
 */
function valueForValidator(
  field: ValidatableField,
  value: unknown,
  options: ValidateEntryOptions
): unknown {
  return readsAsDecimalText(field, value, options) && keptByDouble(value)
    ? Number(value)
    : value;
}

/**
 * The database whose REALs hold this document's decimals, for `decimalBoundIssues`: SQLite for a
 * field group row's own decimals, which its numeric column keeps as a floating-point number. A
 * decimal in a group or a repeater is JSON and keeps its text, exact on every database.
 */
function realDecimalsOn(
  options: ValidateEntryOptions
): SupportedDialect | undefined {
  return options.fieldGroupRow === true && options.insideContainer !== true
    ? options.dialect
    : undefined;
}

/** Whether a whole number's digits fit SQLite's 64-bit INTEGER. */
function fitsSqliteInteger(text: string): boolean {
  const digits = BigInt(text);
  return (
    digits <= 9_223_372_036_854_775_807n &&
    digits >= -9_223_372_036_854_775_808n
  );
}

/**
 * What a number, or a decimal's text, breaks of its field's bounds, judged by its digits against
 * the bound's: past a bound by any digit is past it. A bound is a JavaScript number, read by its
 * shortest spelling (`0.1` is 0.1). `dialect` names the database whose REALs hold the value, where
 * they do (`realDecimalsOn`).
 */
function decimalBoundIssues(
  field: ValidatableField,
  value: number | string,
  path: string,
  label: string | undefined,
  dialect: SupportedDialect | undefined
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const min = numberRule(field, "min");
  const max = numberRule(field, "max");
  if (min !== undefined && pastBound(value, min, dialect) < 0) {
    issues.push({
      path,
      code: "TOO_LOW",
      message: `${label} must be at least ${min}.`,
    });
  }
  if (max !== undefined && pastBound(value, max, dialect) > 0) {
    issues.push({
      path,
      code: "TOO_HIGH",
      message: `${label} must be at most ${max}.`,
    });
  }
  return issues;
}

/**
 * Where `value` stands to `bound`: below zero under it, zero at it, above zero over it.
 *
 * By the decimal's digits, never as a JavaScript number, which would take "1.0000000000000001"
 * for 1 and let it past a maximum of 1 into an exact column. One with no digits to read is judged
 * as the number it is, as before.
 *
 * Where SQLite keeps the value as a REAL (`dialect`: a field group row's own decimal), a text naming
 * the bound's very double stores exactly the bound, and is at it: so the bound's own value, which
 * SQLite reads back with digits of its own (`"0.0009859999999999999"` for 0.000986), always saves
 * again untouched. Not a whole number written without a point that fits 64 bits: SQLite stores that
 * one exactly, as an INTEGER. Every other value is judged by its digits.
 */
function pastBound(
  value: number | string,
  bound: number,
  dialect: SupportedDialect | undefined
): number {
  const order = decimalOrder(value, bound) ?? Number(value) - bound;
  if (order === 0 || dialect !== "sqlite" || typeof value !== "string") {
    return order;
  }
  const storedAsInteger = /^-?\d+$/.test(value) && fitsSqliteInteger(value);
  return !storedAsInteger && Number(value) === bound ? 0 : order;
}

/**
 * The issues one component instance's whole-number children raise, judged
 * against the fields the component's slug resolves to — the same descent
 * the contained-component pass makes, rows indexed in the path.
 */
function componentInstanceIssues(
  field: ValidatableField,
  value: unknown,
  childPath: string,
  componentFields: (slug: string) => ValidatableField[] | undefined,
  storedPaths: ReadonlySet<string> | undefined,
  storedValues: ReadonlyMap<string, unknown> | undefined
): ValidationIssue[] {
  const { single, many } = extractFieldGroupReferences(field);
  const instances: Array<[unknown, string]> = Array.isArray(value)
    ? value.map((row, index) => [row, `${childPath}[${index}]`])
    : [[value, childPath]];
  const issues: ValidationIssue[] = [];
  for (const [instance, at] of instances) {
    if (
      instance === null ||
      typeof instance !== "object" ||
      Array.isArray(instance)
    ) {
      continue;
    }
    const slug =
      single ??
      (many?.includes(readFieldGroupType(instance) ?? "")
        ? readFieldGroupType(instance)
        : undefined);
    const own = slug ? componentFields(slug) : undefined;
    if (!own) continue;
    issues.push(
      ...hookChangedWholeNumberIssues(
        instance as Record<string, unknown>,
        own,
        at,
        componentFields,
        storedPaths,
        storedValues
      )
    );
  }
  return issues;
}

/**
 * The issues a whole-number field's stored value raises: one per fractional
 * element, the hasMany list indexed in the path.
 */
function fractionalElementIssues(
  field: ValidatableField,
  value: unknown,
  childPath: string
): ValidationIssue[] {
  const label = typeof field.label === "string" ? field.label : field.name;
  const elements = field.hasMany && Array.isArray(value) ? value : [value];
  const issues: ValidationIssue[] = [];
  elements.forEach((element, index) => {
    if (
      typeof element !== "number" ||
      Number.isNaN(element) ||
      Number.isInteger(element)
    ) {
      return;
    }
    issues.push({
      path: field.hasMany ? `${childPath}[${index}]` : childPath,
      code: "INVALID_TYPE",
      message: `${label} must be a whole number.`,
    });
  });
  return issues;
}

/**
 * Whether a path sits under one the write kept from the stored row because
 * a rule denies it to this writer: the path itself, a leaf under a denied
 * container, or a row of a denied list. The value there is the row's own,
 * not this write's, so the whole-number rule leaves it to the row.
 */
function isStoredProvenancePath(
  path: string,
  stored: ReadonlySet<string> | undefined
): boolean {
  if (!stored || stored.size === 0) return false;
  if (stored.has(path)) return true;
  for (const denied of stored) {
    if (path.startsWith(`${denied}.`) || path.startsWith(`${denied}[`)) {
      return true;
    }
  }
  return false;
}

/**
 * The stored value a path's comparison reads: the path's own snapshot, or
 * the one its nearest recorded ancestor holds at that path. A restore
 * records one snapshot at a container the rules denied whole, and a hook
 * that edits a different child sends the walk inside it — where each
 * unchanged descendant still compares against what the ancestor's snapshot
 * holds, rather than against nothing and reading as this write's own.
 */
function storedValueAtPath(
  path: string,
  stored: ReadonlyMap<string, unknown> | undefined
): unknown {
  if (!stored) return undefined;
  if (stored.has(path)) return stored.get(path);
  let upto = path;
  // Up one segment at a time — `rows[1].rating` to `rows[1]`, then `rows` —
  // until an ancestor recorded a snapshot to read the rest of the path from.
  for (;;) {
    const cut = Math.max(upto.lastIndexOf("."), upto.lastIndexOf("["));
    if (cut <= 0) return undefined;
    upto = upto.slice(0, cut);
    if (stored.has(upto)) {
      return valueAlong(stored.get(upto), path.slice(upto.length));
    }
  }
}

/** The value `rest` (`[1].rating`, `.label`) addresses inside `root`. */
function valueAlong(root: unknown, rest: string): unknown {
  let value: unknown = root;
  for (const token of rest.match(/[^.[\]]+/g) ?? []) {
    if (value === null || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[token];
  }
  return value;
}

/**
 * The whole-number floor, judged over the document the write will store,
 * after the beforeChange hooks have had their turn.
 *
 * The hooks run after the validation gate and may transform or set any
 * value, so what they leave behind is a write the gate never saw: a hook
 * that produces a fraction would reach an integer column and let the
 * database decide — the dialect divergence the whole-number rule exists to
 * remove. The gate, however, guarantees the document it passed was
 * fraction-free — every fractional caller value was already refused — so
 * without comparing anything: every fraction present after the hooks is a
 * hook's own production, wherever it sits. Rows a hook inserted, removed or
 * reordered change no verdict, because no row is matched against a
 * predecessor; the walk judges the content as it stands.
 *
 * Only the fields whose value the gate judged as a number are judged — a
 * `number`, or a plugin type whose storage primitive is one — and every
 * other rule keeps its pre-hook verdict: a json field keeps whatever JSON
 * it holds (a bare `2.5` is legal there), and fraction-capable fields
 * (decimal, float) keep their fractions. hasMany elements are judged as
 * values, indexed in the path. Virtual fields store nothing, so a hook
 * writing one is not a write.
 */
export function hookChangedWholeNumberIssues(
  data: Record<string, unknown>,
  fields: ValidatableField[],
  path = "",
  componentFields?: (slug: string) => ValidatableField[] | undefined,
  storedPaths?: ReadonlySet<string>,
  storedValues?: ReadonlyMap<string, unknown>
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const byName = new Map(
    addressableFields(fields, {
      // An unnamed GROUP is layout: its children are stored at the level the
      // group sits in, which is the level this map is keyed by — the same
      // answer the data side and the hook registry give, so a hook write to
      // such a child is found under the child's own name. An unnamed
      // REPEATER stores its children per row, so none of them is addressable
      // here and the container is skipped whole.
      descendInto: container => container.type === "group",
    })
      .filter(field => typeof field.name === "string")
      .map(field => [field.name as string, field as ValidatableField])
  );
  for (const key of Object.keys(data)) {
    const field = byName.get(key);
    if (!field || !isJudgedOnWrite(field)) continue;
    const childPath = path ? `${path}.${key}` : key;
    // A value kept from the row because a rule denies it was never this
    // write's to judge — the caller's own values were refused at the gate.
    // A hook, though, holds the whole document and can reach what the
    // restore kept: what is still the row's own stays the row's, and what
    // the hook changed there is this write's production, judged like any
    // other. Without the values the skip is whole, as the gate judged it.
    if (isStoredProvenancePath(childPath, storedPaths)) {
      // Through the nearest recorded ancestor when the path's own snapshot
      // is not there: the whole container's comparison already failed, so
      // the walk is inside it, and an unchanged descendant of the row's own
      // content is still the row's, not this write's production.
      const stored = storedValueAtPath(childPath, storedValues);
      if (storedValues === undefined || isDeepStrictEqual(data[key], stored)) {
        continue;
      }
    }

    // A group or repeater carries rows of child fields: the hook runner
    // recurses into those rows and its handlers mutate them IN PLACE, so
    // the walk descends the same way and judges the content as it stands —
    // the fraction a handler left in a row is judged where the row sits,
    // however the rows got there.
    if (
      (field.type === "group" || field.type === "repeater") &&
      Array.isArray(field.fields)
    ) {
      const value = data[key];
      const rows = Array.isArray(value)
        ? value
        : value !== null && typeof value === "object"
          ? [value]
          : [];
      rows.forEach((row, index) => {
        if (row === null || typeof row !== "object" || Array.isArray(row)) {
          return;
        }
        issues.push(
          ...hookChangedWholeNumberIssues(
            row as Record<string, unknown>,
            field.fields as ValidatableField[],
            field.type === "repeater" ? `${childPath}[${index}]` : childPath,
            componentFields,
            storedPaths,
            storedValues
          )
        );
      });
      continue;
    }

    // A component held in a container stores its value whole, and the gate
    // judged it against the component's own fields before the hooks ran —
    // with the resolver this walk is handed, which is absent exactly where
    // the gate left such a component unjudged. An entry-level hook holds
    // the whole document, so the walk descends by the same slug the gate
    // resolved and judges the fraction where the instance stores it.
    if (componentFields && isFieldGroupFieldType(field.type)) {
      issues.push(
        ...componentInstanceIssues(
          field,
          data[key],
          childPath,
          componentFields,
          storedPaths,
          storedValues
        )
      );
      continue;
    }

    // The gate judged a value as a number only when the field's storage
    // primitive says number — the same dispatch its own switch makes for a
    // plugin-contributed type. Everything else (json, text, relationship,
    // a component without a resolver) never met the whole-number rule, so
    // a numeric-looking value there is none of this floor's business.
    const pluginType = getFieldType(field.type);
    const effectiveType = pluginType
      ? STORAGE_PRIMITIVE_AS_FIELD_TYPE[pluginType.storage]
      : field.type;
    if (effectiveType !== "number" || fieldJudgesFractions(field)) continue;
    issues.push(...fractionalElementIssues(field, data[key], childPath));
  }
  return issues;
}

/**
 * Whether a write is judged against this field at all.
 *
 * A virtual field stores nothing: a value sent for it is dropped before the
 * write and its value is computed after a read. Neither its `required` rule
 * nor any other has a stored value to hold, so a create that correctly omits
 * it is not missing anything, and a value that is about to be discarded is
 * not one to refuse. Exported because anything deciding whether a document
 * would pass this validator has to leave the same fields out.
 */
export function isJudgedOnWrite(field: ValidatableField): boolean {
  return !isVirtualField(field);
}

/**
 * Whether a field declares itself required, in either spelling.
 *
 * Exported because anything deciding whether a value is missing has to agree
 * with the validator that will reject it. `required: true` on the field and
 * `validation: { required: true }` beside its other rules are both supported,
 * and a caller testing only the first calls a field optional that the next
 * write refuses.
 */
export function isRequired(field: ValidatableField): boolean {
  return Boolean(field.required) || Boolean(rule(field, "required"));
}

/**
 * Whether a field's `required` rule applies to THIS write. A draft's write waits for publishing
 * (`ValidateEntryOptions.draft`). A top-level localized field
 * is required only for the default-locale write; other locales fall back to the default language,
 * so a blank value is allowed. Non-localized fields, nested fields, and non-localized collections
 * always enforce. Gated on `path === field.name` so a nested sub-field that happens to share a
 * top-level localized field's name is never relaxed.
 */
function requiredIsEnforced(
  field: ValidatableField,
  path: string,
  options: ValidateEntryOptions
): boolean {
  // An optional field group nobody filled in is absent, a password in it included.
  if (options.untouchedInstance === true) return false;
  // A draft waits for publishing to be complete; see `draft`. A password is
  // the exception: no read returns a stored one, so publishing cannot see
  // whether it was ever given, and it is required of the draft that sets it.
  if (options.draft === true && field.type !== "password") return false;
  if (
    options.enforceLocalizedRequired === false &&
    field.name != null &&
    path === field.name &&
    options.localizedFieldNames?.has(field.name)
  ) {
    return false;
  }
  return true;
}

/**
 * What "no value" means for a required field, in one place.
 *
 * Exported because a caller deciding whether a document it assembled would
 * satisfy the schema has to ask the same question this validator will ask of
 * it later. A narrower second implementation (a nullish check, say) calls a
 * whitespace string or an empty array present, stores the document, and the
 * next write rejects it.
 */
export function isEmptyRequiredValue(value: unknown): boolean {
  return isEmpty(value);
}

/**
 * Whether `value`, the instance a field group field holds, counts as absent: the field holds one
 * instance, does not itself require it, and the instance holds nothing a person put there.
 *
 * A field group added to a collection reaches every existing entry empty, and the editor sends it
 * as its form seeds it, each field blank or at its declared default. Judged as a value, a required
 * field inside it refused every later save of those entries, though nobody had asked for the group.
 * An optional group with nothing in it is absent instead, so its fields are required once it holds
 * a value; a field that requires the group requires its fields always. A list's row is never
 * absent: someone added it. Exported because three steps ask this one question: a held change
 * leaves out a new instance nobody filled in, the instance write leaves one absent, and the entry's
 * own walk asks nothing of one held in a group or repeater.
 */
export function untouchedOptionalInstance(
  field: ValidatableField & { repeatable?: unknown },
  value: unknown,
  fields: readonly ValidatableField[]
): boolean {
  if (field.repeatable === true || isRequired(field)) return false;
  return holdsNothingPut(instanceHeld(value), fields);
}

/** Whether an instance or a group's value holds only blanks and the defaults it was seeded with. */
function holdsNothingPut(
  value: unknown,
  fields: readonly ValidatableField[]
): boolean {
  if (value === null || value === undefined) return true;
  if (!isPlainObject(value)) return false;
  // The fields stored on the instance, a group with no name contributing its own where it sits.
  return addressableFieldsOf(fields).every(
    field =>
      typeof field.name !== "string" ||
      isVirtualField(field) ||
      // Its own value only: a field's name may be one every object inherits (`toString`).
      leftAsSeeded(
        field,
        Object.hasOwn(value, field.name) ? value[field.name] : undefined
      )
  );
}

/**
 * Whether a judging's issues are all required fields left empty: the one refusal a new field-group
 * instance nobody filled in is spared, by staying absent. Asked of the issues as judged, before any
 * is hidden from the writer. Exported for the instance write and the held change, which both ask.
 */
export function refusedOnlyForRequired(
  issues: readonly ValidationIssue[]
): boolean {
  return issues.length > 0 && issues.every(issue => issue.code === "REQUIRED");
}

/**
 * Whether one field's value is what the form seeds it with: nothing at all, its declared default,
 * or, for a field declaring none, blank, an unticked box, or a group holding only those. Each field
 * is held to its OWN default, so a box declared ticked that someone unticked holds a value, as does
 * a default someone cleared. A field group placed inside is a value unless empty, as its own fields
 * are not known here: the conservative answer, which keeps its required rules.
 */
function leftAsSeeded(
  field: ValidatableField & { defaultValue?: unknown },
  value: unknown
): boolean {
  // Left out, it holds nothing; an explicit null is a value judged against its default below.
  if (value === undefined) return true;
  const declared = declaredDefault(field);
  if (declared !== undefined) {
    // As the form seeds it (a list for a field holding many), or as declared, as a script sends it.
    return (
      isDeepStrictEqual(value, seededShapeOf(field, declared)) ||
      isDeepStrictEqual(value, declared)
    );
  }
  return blankForItsType(field, value);
}

/** The field types whose one value or list of values `hasMany` decides. */
const HOLDS_ONE_OR_MANY = new Set([
  "select",
  "radio",
  "relationship",
  "upload",
]);

/**
 * A declared default in the shape the editor's form seeds it, as the admin's form defaults do
 * (`fromMultiplicityDefault` and `fromTextDefault`): a field holding many takes a list, a scalar
 * default wrapped in one; a select, radio, relationship or upload holding one takes a list
 * default's first entry. Any other field takes its default as declared. Exported so a test can hold
 * it to the admin's seeding, which this package cannot import.
 */
export function seededShapeOf(
  field: ValidatableField,
  declared: unknown
): unknown {
  const many = field.hasMany === true;
  if (field.type === "text" || HOLDS_ONE_OR_MANY.has(field.type)) {
    if (many) {
      if (Array.isArray(declared)) return declared;
      return declared === "" ? [] : [declared];
    }
    if (field.type !== "text" && Array.isArray(declared)) {
      return declared[0] ?? null;
    }
  }
  return declared;
}

/**
 * The default a field declares as a value, or `undefined` for none: a default written as a
 * function is not known until it runs, so it counts as none, as does a declared `null`.
 */
function declaredDefault(
  field: ValidatableField & { defaultValue?: unknown }
): unknown {
  const declared = field.defaultValue;
  return declared === null || typeof declared === "function"
    ? undefined
    : declared;
}

/** Whether a value is what a field declaring no default starts as: blank, unticked, or a group of those. */
function blankForItsType(field: ValidatableField, value: unknown): boolean {
  if (isEmpty(value)) return true;
  if (field.type === "checkbox" || field.type === "boolean") {
    return value === false;
  }
  return (
    field.type === "group" &&
    Array.isArray(field.fields) &&
    holdsNothingPut(value, field.fields)
  );
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0)
  );
}

// The email field's rule, which a type change into an email field asks of each value too.
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Extract select/radio option values, tolerating both stored shapes:
 * FieldConfig's `options: [{label, value}]` array and FieldDefinition's
 * `options` storage-object (whose choices, when present, ride the same
 * key as an array).
 */
// The option values a value must be one of, which a type change into a choice asks too.
export function selectOptionValues(field: ValidatableField): string[] {
  const raw = field.options;
  if (!Array.isArray(raw)) return [];
  return raw
    .map(o =>
      o !== null && typeof o === "object"
        ? (o as { value?: unknown }).value
        : undefined
    )
    .filter((v): v is string => typeof v === "string");
}

/**
 * Whether JSON can represent a value at all.
 *
 * Deliberately narrower than the rule a block document answers to, which also
 * refuses values JSON reshapes rather than rejects — an `undefined` member, a
 * Map, a NaN. A json field carries ordinary data from ordinary callers, and
 * `{ note: undefined }` is normal JavaScript for a field that declares no
 * shape. What cannot pass is what would throw on write or store nothing.
 */
function isJsonRepresentable(value: unknown): boolean {
  try {
    return JSON.stringify(value) !== undefined;
  } catch {
    return false;
  }
}

/** Date-only (YYYY-MM-DD) or anything Date.parse accepts. */
function isValidDateValue(value: unknown): boolean {
  if (value instanceof Date) return !Number.isNaN(value.getTime());
  if (typeof value !== "string") return false;
  return !Number.isNaN(Date.parse(value));
}

/**
 * The write the pass started from, as opposed to whatever the recursion is
 * currently walking.
 *
 * Both differ from what the recursion carries inside a repeater row or group:
 * the walked `data` is the row, and `options.mode` is forced to "create" there
 * because a row is a complete object whose required fields must all be present.
 * Neither is true of the write itself, and a plugin validator is told about the
 * write — it asks "is this an update?" meaning the operation, not the nesting.
 */
interface WriteContext {
  data: Record<string, unknown>;
  mode: "create" | "update";
}

/**
 * Validate one value against one field's rules, appending issues.
 * `path` is the dotted/bracketed location for the admin's error mapping.
 * `data` is the object this field lives on (a repeater row or group for a
 * nested field); `write` is the operation the pass started from.
 */
async function validateFieldValue(
  field: ValidatableField,
  value: unknown,
  path: string,
  data: Record<string, unknown>,
  write: WriteContext,
  options: ValidateEntryOptions,
  issues: ValidationIssue[]
): Promise<void> {
  const label = typeof field.label === "string" ? field.label : field.name;

  // A password field is write-only: the admin edit form seeds it with `""`
  // to mean "keep the stored hash", and hashPasswordFieldValues drops empty
  // password keys before the write. On update an empty password is therefore
  // a no-op, not a cleared required field, so it must not raise REQUIRED.
  // (An explicit `null` still falls through to the empty-value handling below
  // because null is an intentional clear.) Create keeps requiring it: a
  // required password genuinely must be set the first time.
  if (
    field.type === "password" &&
    // A stored instance judged as it goes live reads back without its hash,
    // which no read returns, so its password is not judged again: whether one
    // is stored is not known without reading a secret, and none is read.
    (options.mode === "update" || options.judgeComponentInstances === true) &&
    (value === undefined || (typeof value === "string" && value.trim() === ""))
  ) {
    return;
  }

  // Empty values only ever violate required-ness; type/range rules apply
  // to actual values. Exception: a PROVIDED empty array on a list-shaped
  // field still runs its row/chip bounds (an explicit `[]` with minRows 1
  // is a bounds violation, not an absent value).
  const isProvidedEmptyList =
    Array.isArray(value) &&
    value.length === 0 &&
    (field.type === "chips" || field.type === "repeater");
  // A non-hasMany select/radio holds a scalar; an array (including `[]`) is a
  // shape error, not an absent value, so don't let the empty-value early
  // return swallow it — the select/radio branch below rejects the shape.
  const isScalarChoiceArray =
    Array.isArray(value) &&
    !field.hasMany &&
    (field.type === "select" || field.type === "radio");
  const emptyIsOmission =
    !options.emptyIsAValue || value === null || value === undefined;
  // Read before the empty-value return, which a type may opt out of below.
  const pluginType = getFieldType(field.type);
  if (
    isEmpty(value) &&
    emptyIsOmission &&
    !isProvidedEmptyList &&
    !isScalarChoiceArray
  ) {
    if (isRequired(field) && requiredIsEnforced(field, path, options)) {
      issues.push({
        path,
        code: "REQUIRED",
        message: `${label} is required.`,
      });
    }
    // A type that asked to judge an emptied field is handed the empty value a
    // write SENT. Absent means untouched on an update, so it is not handed on.
    if (
      pluginType?.validateEmpty === true &&
      pluginType.validate !== undefined &&
      value !== undefined
    ) {
      await validatePluginFieldType(
        pluginType.validate,
        field,
        value,
        path,
        label,
        write,
        options,
        issues
      );
    }
    return;
  }

  // A plugin-contributed type is not one of the cases below, so on its own it
  // would reach the column with nothing checked: a `number`-backed type would
  // accept the string "3". The storage primitive it declares is exactly the
  // statement of what its column holds, so the built-in rules for that
  // primitive's equivalent type are the ones that apply. Built-ins resolve to
  // themselves — a plugin cannot redefine one, so this never reroutes them.
  const effectiveType = pluginType
    ? STORAGE_PRIMITIVE_AS_FIELD_TYPE[pluginType.storage]
    : field.type;
  const issuesBeforePrimitive = issues.length;

  switch (effectiveType) {
    case "text":
    case "textarea":
    case "email":
    case "password":
    case "code": {
      // hasMany text stores an array of strings; a scalar for a hasMany
      // field (or an array for a single field) contradicts the schema.
      if (field.hasMany && !Array.isArray(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be a list.`,
        });
        break;
      }
      const values = field.hasMany ? (value as unknown[]) : undefined;
      const singles = values ?? [value];
      for (let i = 0; i < singles.length; i++) {
        const v = singles[i];
        const p = values ? `${path}[${i}]` : path;
        if (typeof v !== "string") {
          issues.push({
            path: p,
            code: "INVALID_TYPE",
            message: `${label} must be text.`,
          });
          continue;
        }
        const minLength = numberRule(field, "minLength");
        const maxLength = numberRule(field, "maxLength");
        if (minLength !== undefined && v.length < minLength) {
          issues.push({
            path: p,
            code: "TOO_SHORT",
            message: `${label} must be at least ${minLength} characters.`,
          });
        }
        if (maxLength !== undefined && v.length > maxLength) {
          issues.push({
            path: p,
            code: "TOO_LONG",
            message: `${label} must be at most ${maxLength} characters.`,
          });
        }
        if (field.type === "email" && !EMAIL_RE.test(v)) {
          issues.push({
            path: p,
            code: "INVALID_FORMAT",
            message: `${label} must be a valid email address.`,
          });
        }
        const pattern = rule(field, "pattern");
        if (
          typeof pattern === "string" &&
          pattern.length > 0 &&
          pattern.length <= MAX_REGEX_PATTERN_LENGTH &&
          safeRegex(pattern)
        ) {
          let re: RegExp | undefined;
          try {
            re = new RegExp(pattern);
          } catch {
            // An uncompilable stored pattern is a schema defect, not a
            // reason to reject the write.
          }
          if (re && !re.test(v)) {
            const message = rule(field, "message");
            issues.push({
              path: p,
              code: "INVALID_FORMAT",
              message:
                typeof message === "string" && message.length > 0
                  ? message.endsWith(".")
                    ? message
                    : `${message}.`
                  : `${label} does not match the required format.`,
            });
          }
        }
      }
      break;
    }

    case "icon": {
      // Only the id's shape ("lucide:star") is judged. Icon sets are
      // registered at runtime, so an id from an unknown set or naming an
      // unknown icon is stored as given and reported elsewhere, never refused.
      if (typeof value !== "string") {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be an icon id.`,
        });
      } else if (!isIconIdShape(value)) {
        issues.push({
          path,
          code: "INVALID_FORMAT",
          message: `${label} must be an icon id such as "lucide:star".`,
        });
      }
      break;
    }

    case "number": {
      // A hasMany number stores an array; a scalar contradicts the schema.
      if (field.hasMany && !Array.isArray(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be a list.`,
        });
        break;
      }
      const values = field.hasMany ? (value as unknown[]) : undefined;
      const singles = values ?? [value];
      for (let i = 0; i < singles.length; i++) {
        const v = singles[i];
        const p = values ? `${path}[${i}]` : path;
        if (readsAsDecimalText(field, v, options)) {
          issues.push(
            ...decimalBoundIssues(field, v, p, label, realDecimalsOn(options))
          );
          continue;
        }
        if (typeof v !== "number" || Number.isNaN(v)) {
          issues.push({
            path: p,
            code: "INVALID_TYPE",
            message: `${label} must be a number.`,
          });
          continue;
        }
        // A whole-number field says what it stores: a fraction is refused
        // with the field named, before any write, on every dialect — not
        // left to the column, where MySQL rounds it away silently,
        // PostgreSQL answers a 500, and SQLite stores a value the schema
        // never declared. On an assembled-from-storage document the caller's
        // own values were already judged at their patch gate, and the stored
        // ones were carried by nobody, so they ride unchanged. Not asked at
        // all on a loose JSON document, whose numbers have no column to
        // speak for them.
        if (
          !options.fractionalNumberStorage &&
          !fieldJudgesFractions(field) &&
          !options.assembledFromStorage &&
          !isStoredProvenancePath(p, options.storedProvenancePaths) &&
          !Number.isInteger(v)
        ) {
          issues.push({
            path: p,
            code: "INVALID_TYPE",
            message: `${label} must be a whole number.`,
          });
        }
        issues.push(
          ...decimalBoundIssues(field, v, p, label, realDecimalsOn(options))
        );
      }
      break;
    }

    case "checkbox": {
      if (typeof value !== "boolean") {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be true or false.`,
        });
      }
      break;
    }

    case "date": {
      if (!isValidDateValue(value)) {
        issues.push({
          path,
          code: "INVALID_FORMAT",
          message: `${label} must be a valid date.`,
        });
      }
      break;
    }

    case "select":
    case "radio": {
      const allowed = selectOptionValues(field);
      // A scalar select/radio holds exactly one option; only `hasMany` stores
      // a list. Without this guard an array on a scalar field (e.g.
      // `["draft","published"]`) would pass element-by-element and then reach
      // a non-JSON column, so reject the shape rather than validate its items.
      // Mirrors the text/number branches, which also gate array vs scalar on
      // `hasMany`. Shape validity is independent of option membership, so this
      // must run even when no options are configured.
      if (Array.isArray(value) !== Boolean(field.hasMany)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: field.hasMany
            ? `${label} must be a list.`
            : `${label} must be a single option.`,
        });
        break;
      }
      // Option membership only enforceable when options are declared.
      if (allowed.length === 0) break;
      const values = Array.isArray(value) ? value : [value];
      for (let i = 0; i < values.length; i++) {
        const v = values[i];
        const p = Array.isArray(value) ? `${path}[${i}]` : path;
        if (typeof v !== "string" || !allowed.includes(v)) {
          issues.push({
            path: p,
            code: "INVALID_OPTION",
            message: `${label} must be one of the configured options.`,
          });
        }
      }
      break;
    }

    case "chips": {
      if (!Array.isArray(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be a list.`,
        });
        break;
      }
      const minChips = numberRule(field, "minChips");
      const maxChips = numberRule(field, "maxChips");
      if (minChips !== undefined && value.length < minChips) {
        issues.push({
          path,
          code: "TOO_FEW_ROWS",
          message: `${label} must have at least ${minChips} entries.`,
        });
      }
      if (maxChips !== undefined && value.length > maxChips) {
        issues.push({
          path,
          code: "TOO_MANY_ROWS",
          message: `${label} must have at most ${maxChips} entries.`,
        });
      }
      break;
    }

    case "repeater": {
      if (!Array.isArray(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be a list.`,
        });
        break;
      }
      const minRows = numberRule(field, "minRows");
      const maxRows = numberRule(field, "maxRows");
      if (minRows !== undefined && value.length < minRows) {
        issues.push({
          path,
          code: "TOO_FEW_ROWS",
          message: `${label} must have at least ${minRows} rows.`,
        });
      }
      if (maxRows !== undefined && value.length > maxRows) {
        issues.push({
          path,
          code: "TOO_MANY_ROWS",
          message: `${label} must have at most ${maxRows} rows.`,
        });
      }
      if (field.fields) {
        for (let i = 0; i < value.length; i++) {
          const row = value[i];
          // A malformed row (null, primitive, or nested array) is a schema
          // violation and must be reported, not silently skipped past the
          // nested validation on its way to persistence.
          if (row === null || typeof row !== "object" || Array.isArray(row)) {
            issues.push({
              path: `${path}[${i}]`,
              code: "INVALID_TYPE",
              message: `${label} rows must be objects.`,
            });
            continue;
          }
          await validateFields(
            field.fields,
            row as Record<string, unknown>,
            write,
            `${path}[${i}]`,
            // Rows are complete objects, so nested required-ness applies.
            { ...options, mode: "create", insideContainer: true },
            issues
          );
        }
      }
      break;
    }

    case "group": {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be an object.`,
        });
        break;
      }
      if (field.fields) {
        await validateFields(
          field.fields,
          value as Record<string, unknown>,
          write,
          path,
          { ...options, mode: "create", insideContainer: true },
          issues
        );
      }
      break;
    }

    case "json": {
      // A json column holds whatever JSON can represent, and a bigint or a
      // cycle is not that: serialization throws on it further down the write,
      // surfacing as a server error rather than as a rejected value. A bare
      // function or symbol encodes to nothing at all, which would store the
      // field as absent rather than as what was sent.
      if (!isJsonRepresentable(value)) {
        issues.push({
          path,
          code: "INVALID_TYPE",
          message: `${label} must be JSON-serializable.`,
        });
      }
      break;
    }

    // relationship/upload/component values are shaped by their own
    // normalization passes and referential checks; no scalar rules apply. A
    // component inside a container is the exception: nothing else judges it.
    default:
      if (
        ((options.insideContainer &&
          options.judgeContainedComponents !== false) ||
          options.judgeComponentInstances) &&
        isFieldGroupFieldType(field.type)
      ) {
        await validateContainedComponents(
          field,
          value,
          path,
          write,
          options,
          issues
        );
      }
      break;
  }

  // A plugin-contributed type states its own rules through the registry. The
  // switch above has just checked the value against its storage primitive,
  // which for `json` means "is it JSON" and nothing more, so without this a
  // type could say nothing about what it accepts. Before the per-field
  // `validate` below, so a schema author's own rule composes on top of the
  // type's rather than replacing it.
  // Only for a value that is at least the right shape. A validator reasons
  // about ratings, not about whether it was handed the string "3", and running
  // it on a value the primitive already refused would either report the same
  // write twice or force every plugin author to re-check the type first.
  if (pluginType?.validate && issues.length === issuesBeforePrimitive) {
    await validatePluginFieldType(
      pluginType.validate,
      field,
      value,
      path,
      label,
      write,
      options,
      issues
    );
  }

  // Custom validate runs after built-in rules (documented contract). A
  // string return is the error message; anything else passes. The cast
  // widens the config's narrowed value parameter back to the runtime
  // reality (the stored value is whatever the caller sent).
  if (options.ownValidators !== false && typeof field.validate === "function") {
    const customValidate = field.validate as CustomFieldValidator;
    // Told the language the write is judged in (`req.locale`), as a plugin
    // type's validator is: none for the default language.
    const locale = writtenLanguage(entryWriteOf(options));
    try {
      // A decimal's text goes over as its number only where that is exact.
      const judged = valueForValidator(field, value, options);
      const result = await customValidate(judged, {
        data,
        req: {
          ...(options.req ?? {}),
          ...(locale === undefined ? {} : { locale }),
        },
      });
      if (typeof result === "string") {
        issues.push({
          path,
          code: "CUSTOM",
          message: result.endsWith(".") ? result : `${result}.`,
        });
      }
    } catch {
      issues.push({
        path,
        code: "CUSTOM",
        message: `${label} failed validation.`,
      });
    }
  }
}

/** A message the API can show as-is: one sentence, ending in a period. */
function asSentence(message: string): string {
  return message.endsWith(".") ? message : `${message}.`;
}

/**
 * Run the `validate` a plugin declared for this field's type.
 *
 * A failure here is the value's, not the server's: a validator that throws is
 * reported as a refusal, exactly as the per-field `validate` is, so a defective
 * plugin cannot turn a rejected write into a 500.
 */
/**
 * The field that found an issue whose path addresses somewhere else, as a
 * plugin type's validator may choose: the issue is told at its path, and is
 * judged by this field's read rules. Keyed by the issue itself, so it adds
 * nothing to the shape a caller is handed.
 */
const ISSUE_ORIGINS = new WeakMap<ValidationIssue, string>();

/** The path of the field that found `issue`: where it addresses, unless it was found elsewhere. */
export function issueOrigin(issue: ValidationIssue): string {
  return ISSUE_ORIGINS.get(issue) ?? issue.path;
}

/** Whether `issuePath` is `fieldPath` or a position under it. */
function addressesWithin(issuePath: string, fieldPath: string): boolean {
  return (
    issuePath === fieldPath ||
    issuePath.startsWith(`${fieldPath}.`) ||
    issuePath.startsWith(`${fieldPath}[`)
  );
}

async function validatePluginFieldType(
  validate: NonNullable<PluginFieldType["validate"]>,
  field: ValidatableField,
  value: unknown,
  path: string,
  label: string | undefined,
  write: WriteContext,
  options: ValidateEntryOptions,
  issues: ValidationIssue[],
  /** Where the write drops the field with its container: what it held. */
  dropped?: PluginDroppedValue
): Promise<void> {
  const refuse = (message: string): void => {
    issues.push({ path, code: "CUSTOM", message });
  };

  try {
    const result = await validate(value, {
      data: write.data,
      req: options.req ?? {},
      field: detachedField(field),
      // The validator cannot work out where it sits — a type nested in a
      // repeater row has no way to know its index — so the location it would
      // need to build an issue path is given to it.
      path,
      // The operation, not `options.mode`: the latter is switched to "create"
      // while walking a repeater row, which says nothing about whether the
      // entry itself is being created.
      mode: write.mode,
      ...pluginWriteArgs(options, field.type),
      ...(dropped === undefined ? {} : { dropped }),
    });

    if (result === true) return;

    if (typeof result === "string") {
      refuse(asSentence(result));
      return;
    }

    if (Array.isArray(result)) {
      for (const issue of result) {
        const told: ValidationIssue = {
          // A structured value can be wrong somewhere inside itself, so an
          // issue may address a position under this field; without one it
          // belongs to the field as a whole.
          path: issue.path ?? path,
          code: issue.code ?? "CUSTOM",
          message: asSentence(issue.message),
        };
        // The path is the validator's to choose, and is told as given; the
        // field that found the issue is kept beside it, for what its caller
        // may be told to follow that field's read rules.
        if (!addressesWithin(told.path, path)) ISSUE_ORIGINS.set(told, path);
        issues.push(told);
      }
      return;
    }

    // Anything outside the documented union — `undefined` from a validator
    // that forgot to return, a `false` from one assuming boolean semantics —
    // is refused rather than read as consent. Silently accepting it would turn
    // a validator bug into no validation at all.
    refuse(`${label ?? "This field"} failed validation.`);
  } catch {
    refuse(`${label ?? "This field"} failed validation.`);
  }
}

/**
 * Whether a component field sits inside a group or repeater anywhere in
 * `fields`: the case {@link ValidateEntryOptions.componentFields} exists for,
 * so a caller resolves component schemas only when there is one to judge.
 * Iterative, with each field list visited once, so a definition that leads
 * back to itself ends.
 */
export function hasComponentInContainer(
  fields: readonly ValidatableField[],
  /**
   * Whether `fields` are themselves a container's, so a component placed directly in them counts:
   * a component's own fields are asked so, to have the schemas of what it holds at hand.
   */
  inContainer = false
): boolean {
  const seen = new Set<readonly ValidatableField[]>();
  const work: Array<[readonly ValidatableField[], boolean]> = [
    [fields, inContainer],
  ];
  for (let next = work.pop(); next; next = work.pop()) {
    const [list, inContainer] = next;
    if (seen.has(list)) continue;
    seen.add(list);
    for (const field of list) {
      if (inContainer && isFieldGroupFieldType(field.type)) return true;
      if (Array.isArray(field.fields)) {
        work.push([
          field.fields,
          inContainer || field.type === "group" || field.type === "repeater",
        ]);
      }
    }
  }
  return false;
}

/**
 * A component's value held inside a group or repeater, judged against the
 * component's own fields with its registered `validate` functions attached, as
 * the component write judges a top-level one. One instance, a repeatable
 * component's list, or a dynamic zone's rows, each under the component its
 * field names or, in a zone, the one the row names.
 */
async function validateContainedComponents(
  field: ValidatableField,
  value: unknown,
  path: string,
  write: WriteContext,
  options: ValidateEntryOptions,
  issues: ValidationIssue[]
): Promise<void> {
  const resolve = options.componentFields;
  if (!resolve) return;
  const { single, many } = extractFieldGroupReferences(field);
  const instances: Array<[unknown, string]> = Array.isArray(value)
    ? value.map((row, i) => [row, `${path}[${i}]`])
    : [[value, path]];
  for (const [instance, at] of instances) {
    if (instance === null || instance === undefined) continue;
    // The component write refuses a value that is not an object, and none
    // reaches this one, so the shape is refused here or it is stored as sent.
    if (typeof instance !== "object" || Array.isArray(instance)) {
      issues.push(notAnInstance(at));
      continue;
    }
    const slug =
      single ??
      (many?.includes(readFieldGroupType(instance) ?? "")
        ? readFieldGroupType(instance)
        : undefined);
    const own = slug ? resolve(slug) : undefined;
    if (!slug || !own) continue;
    // Judged with its declared defaults filled, as the component write fills a
    // new instance's before judging it, so a required child the caller left to
    // its default is not refused. Filled on a copy: validation reports, and
    // the value written is the caller's.
    const filled = { ...(instance as Record<string, unknown>) };
    // A top-level instance going live is judged as its own row stores it: a
    // default added since it was saved was never written into it, so it does
    // not stand in. One held in a group or repeater is stored as sent, its
    // defaults filled only to judge it, so they are filled again here.
    const storedRow =
      options.judgeComponentInstances === true && !options.insideContainer;
    // One held in a group or repeater that nobody filled in asks for nothing: it is stored as sent,
    // in that container's value. A stored row is judged as stored, its required fields included:
    // the write leaves a new one nobody filled in absent, so one going live was written.
    const nothingRequired = requiredWaitsFor(storedRow, field, instance, own);
    if (!storedRow) {
      applyFieldDefaults(filled, own, getFieldFunctions("fieldGroup", slug));
    }
    // Every field is judged: a component placed directly among its fields is a row of its own,
    // read back with it, and judged in turn below as the stored row it is.
    await validateFields(
      attachFieldValidators("fieldGroup", slug, own),
      filled,
      // A stored row is judged as the component write judges one: a field
      // type's validator sees the instance as the document it compares with,
      // and no entry write, which that pass does not hand it either.
      storedRow ? { data: filled, mode: "create" } : write,
      at,
      // A component's value is written whole, so its required fields apply. A stored row's own
      // fields stay outside any container, so a component placed directly in it is judged as a
      // stored row too; its groups and repeaters mark what they hold as inside one themselves.
      {
        ...(storedRow ? withoutEntryWrite(options) : options),
        mode: "create",
        insideContainer: !storedRow,
        fieldGroupRow: storedRow,
        ...nothingRequired,
      },
      issues
    );
  }
}

/**
 * The options that spare an instance held in a group or repeater its required rules where nobody
 * filled it in. A stored row (`storedRow`) is spared nothing, nor is one sent with an id.
 */
function requiredWaitsFor(
  storedRow: boolean,
  field: ValidatableField,
  instance: unknown,
  own: readonly ValidatableField[]
): Pick<ValidateEntryOptions, "untouchedInstance"> {
  // One sent with an id names an instance, judged as the instance write judges one.
  const named = isPlainObject(instance) && instance.id !== undefined;
  return !storedRow && !named && untouchedOptionalInstance(field, instance, own)
    ? { untouchedInstance: true }
    : {};
}

/**
 * `options` naming no entry write: a stored row's value is judged as it is
 * kept, which no one is writing.
 */
function withoutEntryWrite(
  options: ValidateEntryOptions
): ValidateEntryOptions {
  return { ...options, write: NOT_AN_ENTRY_WRITE };
}

async function validateFields(
  fields: ValidatableField[],
  data: Record<string, unknown>,
  write: WriteContext,
  basePath: string,
  options: ValidateEntryOptions,
  issues: ValidationIssue[]
): Promise<void> {
  for (const field of fields) {
    if (!field.name) {
      // A container with no name only lays fields out when its children are stored at the level it
      // sits in (a group; a repeater's are per row): they are judged here, with this level's value,
      // as their validators are attached here.
      if (field.fields && storedAtThisLevel(field)) {
        await validateFields(
          field.fields,
          data,
          write,
          basePath,
          options,
          issues
        );
      }
      continue;
    }
    if (!isJudgedOnWrite(field)) continue;
    const path = basePath ? `${basePath}.${field.name}` : field.name;
    // Own keys only. Field names may be camelCase, so `toString` is a legal
    // one, and `in` would answer for the prototype: the field would read as
    // present on every update and carry the inherited function as its value.
    const provided = Object.hasOwn(data, field.name);

    // PATCH semantics: an absent key on update is untouched. On create,
    // absent required fields must still fail.
    if (!provided && options.mode === "update") continue;

    await validateFieldValue(
      field,
      provided ? data[field.name] : undefined,
      path,
      data,
      write,
      options,
      issues
    );
  }
}

/**
 * Validate entry data against its field definitions. Returns every
 * violation (not just the first) so forms can render all errors at once.
 */
export async function validateEntryData(
  data: Record<string, unknown>,
  fields: ValidatableField[],
  options: ValidateEntryOptions
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  // The write is what every nested pass reports against: a validator on a
  // field inside a repeater row still needs the top-level siblings the row it
  // is walking does not carry, and the operation the nested walk overrides.
  await validateFields(
    fields,
    data,
    { data: entryWriteOf(options)?.payload ?? data, mode: options.mode },
    "",
    options,
    issues
  );
  await droppedFieldIssues(data, fields, options, issues);
  return withoutAddressWaitingForTitle(issues);
}

/**
 * What an update drops with the repeater rows and groups holding it, judged
 * by each field type that asked to judge its value being emptied: the stored
 * containers the write sends are read on its own connection, once, or once
 * for each language `droppedLanguages` names, and each dropped field is
 * handed the empty value with what it held
 * (`dropped-container-fields`). A field-group instance is judged at its own
 * write, which reads nothing of its host's.
 */
async function droppedFieldIssues(
  data: Record<string, unknown>,
  fields: ValidatableField[],
  options: ValidateEntryOptions,
  issues: ValidationIssue[]
): Promise<void> {
  const entry = entryWriteOf(options);
  if (options.mode !== "update" || entry === undefined) return;
  if (entry.inFieldGroup === true) return;
  const components = options.componentFields;
  const names = watchedContainers(data, fields, components);
  if (names.length === 0) return;
  const found: ValidationIssue[] = [];
  const written = writtenLanguage(entry);
  const reads = await storedInEachLanguage(
    entry,
    droppedLanguages(entry, data, fields, components),
    names
  );
  // The sent rows keep the ids the write stores them under, which it gives
  // them against its own language's stored rows: so a row it keeps is kept
  // in every language, whatever another language's text in it.
  const own = reads.find(([language]) => language === written)?.[1];
  for (const [language, stored] of reads) {
    found.push(
      ...(await languageDropIssues(data, fields, options, {
        stored,
        // Another language's, judged against the write's own ids.
        other:
          language === written
            ? undefined
            : { language: language ?? entry.defaultLocale ?? undefined, own },
      }))
    );
  }
  issues.push(...distinctIssues(found));
}

/**
 * What a write drops judged against one language's stored containers. In
 * another language only what the write removes is taken from it: a field
 * left out of a kept row replaces the written language's alone.
 */
async function languageDropIssues(
  data: Record<string, unknown>,
  fields: ValidatableField[],
  options: ValidateEntryOptions,
  read: {
    stored: StoredContainers;
    other?: { language: string | undefined; own: StoredContainers | undefined };
  }
): Promise<ValidationIssue[]> {
  const { stored, other } = read;
  const dropped = droppedFields(
    data,
    fields,
    stored,
    options.componentFields,
    other?.own
  );
  return validateDroppedFields(
    other === undefined ? dropped : dropped.filter(field => field.structural),
    options,
    entryWriteOf(options)?.payload ?? data,
    stored === "unreadable" ? undefined : storedDocument(stored),
    other?.language,
    // The entry's stored read names only the containers the walk judges, so
    // the document these issues would be judged against mixes the write's
    // other values with them: where a never-shown stored value could decide
    // what they name, nothing of it is told.
    stored !== "unreadable"
  );
}

/**
 * The stored containers `names` in each of `languages`, one read each, in
 * order: unreadable on a write context that can't read them.
 */
async function storedInEachLanguage(
  entry: JudgedEntryWrite,
  languages: readonly (string | undefined)[],
  names: readonly string[]
): Promise<[string | undefined, StoredContainers][]> {
  const reads: [string | undefined, StoredContainers][] = [];
  for (const language of languages) {
    reads.push([
      language,
      entry.readStoredContainers === undefined
        ? "unreadable"
        : await entry.readStoredContainers(names, language),
    ]);
  }
  return reads;
}

/** Each issue told once, however many languages raised it. */
export function distinctIssues(
  issues: readonly ValidationIssue[]
): ValidationIssue[] {
  return issues.filter(
    (issue, at) =>
      issues.findIndex(
        other =>
          other.path === issue.path &&
          other.code === issue.code &&
          other.message === issue.message
      ) === at
  );
}

/**
 * The languages a write's drops are judged in, each one stored read: the
 * write's own, or, where a container it sends is shared by every language
 * and holds a judging field kept per language, every language whose content
 * the site keeps, since dropping one of its rows takes that field's value in
 * each: a language removed in Settings and kept inactive included, whose
 * translations the removal prunes as well (`appStoredLanguageOrder`).
 * Bounded by the site's languages, never by the write.
 */
function droppedLanguages(
  entry: JudgedEntryWrite,
  data: Record<string, unknown>,
  fields: readonly ValidatableField[],
  components: ValidateEntryOptions["componentFields"]
): (string | undefined)[] {
  // The same containers the drop walk reads, an unnamed group's included.
  const languages = sendsTranslatedJudged(data, fields, components)
    ? appStoredLanguageOrder()
    : undefined;
  if (languages === undefined || languages.length < 2) {
    return [writtenLanguage(entry)];
  }
  return languages.map(code =>
    code === entry.defaultLocale ? undefined : code
  );
}

/**
 * The issues each dropped field's type raises of its drop: handed the empty
 * value, with what it held (`PluginFieldValidateArgs.dropped`). For a write
 * dropping fields with their containers here, and for a component instance
 * the field-group write removes whole.
 */
export async function validateDroppedFields(
  dropped: readonly DroppedField<ValidatableField>[],
  options: ValidateEntryOptions,
  data: Record<string, unknown> = {},
  /**
   * The stored containers the dropped fields were in, by top-level name: an
   * issue about one is redacted against them, not against the row that now
   * holds its place (`dropped-issue-context`).
   */
  stored?: Readonly<Record<string, unknown>>,
  /**
   * The language `stored` was read in, where it is not the write's own: an
   * issue found there is judged by that language's read rules.
   */
  language?: string,
  /**
   * Whether the document these issues would be judged against mixes the
   * write's values with `stored`: the stored containers are then the only
   * stored values in it, and a rule reading a sibling would decide on a
   * value the writer sent. Mixed, the redaction asks the same judgment of
   * the stored containers alone, and where that withholds — a never-shown
   * stored value deciding the outcome — the issues name nothing.
   */
  storedMixed?: boolean
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  // Handed the write's own payload where it has one, as every other
  // validator is (`validateEntryData`): a dropped field in a field-group
  // instance still sees its host's `status`.
  const write = {
    data: entryWriteOf(options)?.payload ?? data,
    mode: options.mode,
  };
  for (const { field, path, origin, dropped: held } of dropped) {
    const validate = getFieldType(field.type)?.validate;
    if (validate === undefined) continue;
    const label = typeof field.label === "string" ? field.label : field.name;
    const before = issues.length;
    await validatePluginFieldType(
      validate,
      field,
      null,
      path,
      label,
      write,
      options,
      issues,
      held
    );
    // Told at `path`, and judged by the read rules of where it was stored:
    // a kept row that moved holds it at another index there.
    if (origin !== path) {
      for (const issue of issues.slice(before)) {
        const told = issueOrigin(issue);
        if (told.startsWith(path)) {
          ISSUE_ORIGINS.set(issue, origin + told.slice(path.length));
        }
      }
    }
  }
  if (stored !== undefined) {
    // One context for the whole check: the redaction groups by it, so every
    // issue of this read shares one group, and the stored document is copied
    // once for them, not once per issue.
    const context = {
      stored,
      ...(language === undefined ? {} : { language }),
      ...(storedMixed === true ? { mixed: true } : {}),
    };
    for (const issue of issues) {
      rememberDroppedContext(issue, context);
    }
  }
  return issues;
}

/**
 * The issues with an entry's `slug` REQUIRED left out where its `title` is
 * REQUIRED too. An entry with no address takes one made from its title as
 * soon as it has one, so while both are empty the title is the one field to
 * fill: naming the address as well sends the author to a field the title
 * fills. Every other issue on `slug` (a typed address the rule refuses, a
 * taken one) is kept, as is `slug` REQUIRED wherever the title is present.
 */
function withoutAddressWaitingForTitle(
  issues: ValidationIssue[]
): ValidationIssue[] {
  const titleMissing = issues.some(
    issue => issue.path === "title" && issue.code === "REQUIRED"
  );
  return titleMissing
    ? issues.filter(
        issue => !(issue.path === "slug" && issue.code === "REQUIRED")
      )
    : issues;
}
