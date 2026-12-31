/**
 * Collection Configuration Validator
 *
 * Validates a {@link CollectionConfig} using shared base-validator helpers
 * for slug/field-name/relationship/select/component rules, plus the
 * collection-specific access control (create/read/update/delete) and
 * index validation that Singles/Components don't have.
 *
 * Duplicated validation logic was moved to `src/shared/base-validator.ts`
 * This file now orchestrates those helpers and keeps
 * only Collection-specific rules.
 *
 * @module collections/config/validate-config
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * import { validateCollectionConfig } from '@nextly/core';
 *
 * const result = validateCollectionConfig(config, ['users', 'posts']);
 * if (!result.valid) {
 *   console.error('Validation errors:', result.errors);
 * }
 * ```
 */

import { unknownPresetSlugs } from "../../auth/preset-reach";
import { PRESET_ROLE_SLUGS } from "../../auth/role-presets";
import {
  COLLECTION_DB_OPTION_NAMES,
  COLLECTION_ID_TYPES,
  COLLECTION_SLUG_LETTERS,
} from "../../domains/collections/services/collection-db-options";
import { resolveLocalizedFieldNames } from "../../domains/i18n/classify-fields";
import { storesPerLanguage } from "../../domains/i18n/per-language-storage";
import {
  publicAddressErrors,
  publicAddressFieldProblem,
} from "../../domains/public-addresses/public-address-template";
import {
  isListMarkedUnique,
  uniqueNotOnListMessage,
} from "../../domains/schema/field-rules";
import { isPluginFieldTypeOnSurface } from "../../domains/schema/field-types/field-type-registry";
import {
  isManagedIndexName,
  resolveDeclaredIndexName,
} from "../../domains/schema/pipeline/diff/index-util";
import {
  fieldProducesColumn,
  toSnakeCase,
} from "../../domains/schema/services/field-column-descriptor";
import {
  isLifecycleSystemColumn,
  lifecycleDeclaredNameMessage,
  lifecycleReservesDeclaredName,
  isOwnableSystemColumn,
  isReservedSystemColumn,
} from "../../lib/system-columns";
import { isReservedPath } from "../../runtime/routing/reserved-paths";
import {
  type BaseValidationError,
  validateComponentFieldRefShared,
  validateContainerFieldsShared,
  validateFieldTypeShared,
  validateIconDefaultShared,
  validateNumberDecimalDimensionsShared,
  validateRelationshipTargetShared,
  validatePluginFieldOptionsShared,
  validateSelectOptionsShared,
  validateSlugShared,
  validateAccessShared,
  COLLECTION_ACCESS_KEYS,
  validateFieldBasicsShared,
  validateSiblingFieldsShared,
} from "../../shared/base-validator";
import { isPlainObject } from "../../shared/lib/plain-copy";
import {
  RESERVED_SLUGS,
  SQL_RESERVED_KEYWORDS,
} from "../../shared/sql-reserved";
import { consoleLogger } from "../../shared/types";
import { slugify } from "../../slugify";
import { declaresOwnId } from "../fields/repeater-row-identity";
// RESERVED_SLUGS and SQL_RESERVED_KEYWORDS used to live in this file. They
// moved to shared/sql-reserved.ts to break a circular dependency with
// base-validator. Re-exported so existing consumers that import them from this file's
// path continue to work unchanged.
// C7/D16 — accept plugin-registered custom field types (must be registered
// before the config is validated; see field-type-registry).

import { filesProblems } from "./collection-files";
import type { CollectionConfig } from "./define-collection";

export { RESERVED_SLUGS, SQL_RESERVED_KEYWORDS };

// ============================================================
// Validation Error Types
// ============================================================

/**
 * Error codes for validation failures.
 * Used for programmatic error handling.
 */
export type ValidationErrorCode =
  // Slug errors
  | "SLUG_REQUIRED"
  | "SLUG_INVALID_TYPE"
  | "SLUG_TOO_SHORT"
  | "SLUG_TOO_LONG"
  | "SLUG_INVALID_FORMAT"
  | "SLUG_RESERVED"
  | "SLUG_SQL_KEYWORD"
  // Field errors
  | "FIELDS_REQUIRED"
  | "FIELDS_INVALID_TYPE"
  | "FIELDS_EMPTY"
  | "FIELD_NAME_REQUIRED"
  | "FIELD_NAME_INVALID_FORMAT"
  // A name longer than any field name may be (`MAX_FIELD_NAME_LENGTH`).
  | "FIELD_NAME_TOO_LONG"
  | "FIELD_NAME_SQL_KEYWORD"
  | "FIELD_NEVER_TRANSLATABLE"
  // `localized: true` on a repeater, group or field group, which keeps one structure in every
  // language: the fields inside are marked instead.
  | "FIELD_STRUCTURE_NOT_TRANSLATABLE"
  | "FIELD_NAME_DUPLICATE"
  | "FIELD_NAME_RESERVED"
  // A name that reaches a system column under a different spelling. Allowed only as the
  // column's own name, because the declared name stays the identity in every payload.
  | "FIELD_NAME_SYSTEM_ALIAS"
  // A name that reaches a column the Draft/Published lifecycle owns, while it is enabled.
  | "FIELD_NAME_LIFECYCLE_RESERVED"
  // A `status` choice longer than a version's status can record.
  | "FIELD_STATUS_OPTION_TOO_LONG"
  | "FIELD_TYPE_REQUIRED"
  | "FIELD_TYPE_INVALID"
  // A declared default the field's own rules reject.
  | "FIELD_DEFAULT_INVALID"
  // Field-specific errors
  | "SELECT_OPTIONS_REQUIRED"
  | "SELECT_OPTIONS_EMPTY"
  | "RADIO_OPTIONS_REQUIRED"
  | "RADIO_OPTIONS_EMPTY"
  | "RELATIONSHIP_TARGET_REQUIRED"
  | "RELATIONSHIP_TARGET_INVALID"
  | "RELATIONSHIP_TARGET_UNKNOWN"
  // `unique` on a relation holding a list of references, which no index can make unique.
  | "UNIQUE_NOT_ON_LIST"
  | "ARRAY_FIELDS_REQUIRED"
  | "GROUP_FIELDS_REQUIRED"
  | "DECIMAL_PRECISION_INVALID"
  | "DECIMAL_SCALE_INVALID"
  | "DECIMAL_SCALE_EXCEEDS_PRECISION"
  | "ICON_DEFAULT_INVALID"
  | "BLOCKS_REQUIRED"
  | "BLOCKS_EMPTY"
  | "BLOCK_SLUG_REQUIRED"
  | "BLOCK_FIELDS_REQUIRED"
  // Component field errors
  | "COMPONENT_REF_REQUIRED"
  | "COMPONENT_REF_CONFLICT"
  | "COMPONENT_REF_INVALID"
  | "COMPONENT_REF_EMPTY"
  // Access errors
  | "ACCESS_INVALID_TYPE"
  | "ACCESS_FUNCTION_INVALID"
  | "ACCESS_KEY_UNKNOWN"
  // A `grants.presets` that is not a list of preset role slugs.
  | "GRANTS_PRESETS_INVALID"
  // A `closedToSuperAdmin` that is not `true` or `false`.
  | "CLOSED_TO_SUPER_ADMIN_INVALID"
  // Index errors
  | "INDEX_INVALID_TYPE"
  | "INDEX_FIELDS_REQUIRED"
  | "INDEX_FIELDS_EMPTY"
  | "INDEX_FIELD_UNKNOWN"
  | "INDEX_NAME_INVALID"
  // Database option errors
  | "DB_OPTIONS_INVALID_TYPE"
  | "DB_OPTION_UNKNOWN"
  | "DB_ID_TYPE_INVALID"
  | "DB_ALLOW_ID_ON_CREATE_INVALID"
  | "DB_SLUG_PATHS_INVALID"
  | "DB_SLUG_LETTERS_INVALID"
  | "DB_SLUG_FALLBACK_INVALID"
  // Public address errors
  | "PUBLIC_ADDRESS_INVALID"
  // A `files` option that is malformed, or beside a setting a collection of
  // files cannot have.
  | "FILES_INVALID"
  // An `endpoints` option, which no route serves.
  | "ENDPOINTS_NOT_SERVED";

/**
 * A single validation error with path and context.
 */
export interface ValidationError {
  /**
   * Dot-notation path to the invalid property.
   * @example 'slug', 'fields.0.name', 'fields.metadata.items.title'
   */
  path: string;

  /** Human-readable error message. */
  message: string;

  /** Machine-readable error code for programmatic handling. */
  code: ValidationErrorCode;

  /**
   * Whether a site declaring this still starts: the problem keeps something from being made
   * and nothing from running. A start warns of it, and every command refuses it.
   */
  startsAnyway?: true;
}

/**
 * Result of collection config validation.
 */
export interface ValidationResult {
  /** Whether the configuration is valid. */
  valid: boolean;

  /** Array of validation errors (empty if valid). */
  errors: ValidationError[];
}

// ============================================================
// Reserved Names and Keywords
// ============================================================

// RESERVED_SLUGS and SQL_RESERVED_KEYWORDS were defined here historically;
// they now live in shared/sql-reserved.ts and are re-exported above so the
// public API surface for this file is unchanged.

// The slug itself is judged by the one address rule (`shared/address-rule`),
// which every road that writes an address shares; `validateSlugShared` asks it.

// System columns injected onto a collection table, under both the snake_case
// name and the camelCase alias that snake-cases to the same column. A code-first
// collection must not declare a top-level field with either name, or its DDL
// would collide with the injected column and the system's own stamp would
// consume a user field.
//
// `created_by` is the owner column. `first_published_at` records the first
// transition into published; it is injected only when the draft/publish
// lifecycle is enabled, but it is reserved unconditionally, because a
// collection can enable that lifecycle later and the field would collide the
// moment it did — failing at migration time rather than at config validation,
// which is much further from the mistake.
//
// Components embed in JSON and carry neither column, so they may use both names
// freely. Nested repeater/group fields are stored inside JSON, not as table
// columns, so the reservation applies to the top level only.

// ============================================================
// Index Validation (collection-specific)
// ============================================================

/**
 * Regex pattern for valid index names.
 * Must be alphanumeric with underscores, starting with a letter.
 */
const INDEX_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/**
 * Validates the indexes configuration.
 */
/** The longest status a version can record (the versions table's `status` column). */
const STATUS_OPTION_MAX_LENGTH = 32;

/**
 * The refusal for a `status` choice field with an option longer than a version's status can
 * record, or null. Shared by the collection and Single validators, so both refuse it in one
 * sentence.
 */
export function statusOptionError(
  column: string,
  field: Record<string, unknown>,
  path: string
): {
  path: string;
  message: string;
  code: "FIELD_STATUS_OPTION_TOO_LONG";
} | null {
  if (column !== "status") return null;
  const tooLong = statusOptionTooLong(field);
  if (tooLong === null) return null;
  return {
    path,
    message: `The status option '${tooLong}' is ${tooLong.length} characters; a status holds at most ${STATUS_OPTION_MAX_LENGTH}. Shorten its value (its label can stay as long as you like)`,
    code: "FIELD_STATUS_OPTION_TOO_LONG",
  };
}

/**
 * The first option value of a select or radio field that is longer than a status can be, or null.
 * Other field types declare no values, and a free-text status is shortened where it is recorded.
 */
function statusOptionTooLong(field: Record<string, unknown>): string | null {
  if (field.type !== "select" && field.type !== "radio") return null;
  if (!Array.isArray(field.options)) return null;
  const values = (field.options as unknown[]).map(optionValue);
  return values.find(value => value.length > STATUS_OPTION_MAX_LENGTH) ?? null;
}

/** An option's stored value: the option itself when a string, else its `value`. */
function optionValue(option: unknown): string {
  if (typeof option === "string") return option;
  const value = (option as { value?: unknown } | null)?.value;
  return typeof value === "string" ? value : "";
}

function validateIndexes(
  indexes: unknown,
  fields: unknown[],
  collection: { localized?: unknown },
  errors: ValidationError[]
): void {
  if (!indexes) {
    return;
  }

  if (!Array.isArray(indexes)) {
    errors.push({
      path: "indexes",
      message: "Indexes must be an array",
      code: "INDEX_INVALID_TYPE",
    });
    return;
  }

  // Names are resolved by the schema build's own rule, so a name accepted here
  // is one every push and migration can build. A field without a string name
  // and type cannot be resolved; field validation reports it.
  const namedFields = fields.filter(
    (field): field is { name: string; type: string; options?: unknown } =>
      typeof field === "object" &&
      field !== null &&
      typeof (field as { name?: unknown }).name === "string" &&
      typeof (field as { type?: unknown }).type === "string"
  );
  // Where the collection's text fields are stored, as the schema build reads it
  // (`storesPerLanguage`): per language on every site, a collection that is not
  // translated included. Reading `localized` alone accepted an index the build
  // then refused on every migrate:create and db:sync.
  const localizedNames = new Set(
    storesPerLanguage(collection)
      ? resolveLocalizedFieldNames(namedFields, true)
      : []
  );
  // Whether an index on `fieldName` is one a running site may declare: refused
  // only because the field is kept per language, in a collection that is not
  // translated. Such a site starts and serves without the index. In a
  // translated collection the same index has always stopped the start.
  const startsWithout = (fieldName: string) =>
    collection.localized !== true &&
    resolveDeclaredIndexName(fieldName, namedFields, new Set()).kind !==
      "refused";

  indexes.forEach((index, idx) => {
    const indexPath = `indexes[${idx}]`;

    if (!index || typeof index !== "object") {
      errors.push({
        path: indexPath,
        message: "Each index must be an object",
        code: "INDEX_INVALID_TYPE",
      });
      return;
    }

    const i = index as Record<string, unknown>;

    if (!i.fields) {
      errors.push({
        path: `${indexPath}.fields`,
        message: "Index must specify 'fields' array",
        code: "INDEX_FIELDS_REQUIRED",
      });
      return;
    }

    if (!Array.isArray(i.fields)) {
      errors.push({
        path: `${indexPath}.fields`,
        message: "Index 'fields' must be an array",
        code: "INDEX_FIELDS_REQUIRED",
      });
      return;
    }

    if (i.fields.length === 0) {
      errors.push({
        path: `${indexPath}.fields`,
        message: "Index must specify at least one field",
        code: "INDEX_FIELDS_EMPTY",
      });
      return;
    }

    i.fields.forEach((fieldName, fieldIdx) => {
      if (typeof fieldName !== "string") {
        errors.push({
          path: `${indexPath}.fields[${fieldIdx}]`,
          message: "Index field must be a string",
          code: "INDEX_FIELD_UNKNOWN",
        });
        return;
      }

      const target = resolveDeclaredIndexName(
        fieldName,
        namedFields,
        localizedNames
      );
      if (target.kind === "refused") {
        errors.push({
          path: `${indexPath}.fields[${fieldIdx}]`,
          message: target.message,
          code: "INDEX_FIELD_UNKNOWN",
          ...(startsWithout(fieldName) ? { startsAnyway: true as const } : {}),
        });
      }
    });

    if (i.name !== undefined) {
      if (typeof i.name !== "string") {
        errors.push({
          path: `${indexPath}.name`,
          message: "Index name must be a string",
          code: "INDEX_NAME_INVALID",
        });
      } else if (!INDEX_NAME_PATTERN.test(i.name)) {
        errors.push({
          path: `${indexPath}.name`,
          message: `Invalid index name '${i.name}'. Must start with a letter and contain only letters, numbers, and underscores`,
          code: "INDEX_NAME_INVALID",
        });
      } else if (!isManagedIndexName(i.name)) {
        // The schema diff matches an index by its columns, but drops only the
        // names it owns: a live index under any other name may be one a
        // database administrator added, and is left alone. A declared index
        // named outside the prefixes would be created and then never removed
        // when the declaration is, so the name is refused where the
        // collection is defined rather than when its schema is first pushed.
        const prefix = i.unique === true ? "uq_" : "idx_";
        errors.push({
          path: `${indexPath}.name`,
          message: `Index name '${i.name}' must start with "idx_" or "uq_", the names schema changes manage. Rename it (for example '${prefix}${i.name}') or leave 'name' out to have one derived.`,
          code: "INDEX_NAME_INVALID",
        });
      }
    }

    if (i.unique !== undefined && typeof i.unique !== "boolean") {
      errors.push({
        path: `${indexPath}.unique`,
        message: "Index 'unique' must be a boolean",
        code: "INDEX_INVALID_TYPE",
      });
    }
  });
}

// ============================================================
// Field Validation (orchestrates shared helpers)
// ============================================================

/**
 * Validate a single field configuration recursively.
 *
 * Dispatches to shared helpers for name/type/relationship/select/component
 * rules, and recurses into `repeater`/`group` children.
 */
/**
 * The refusal of `unique` on a relation holding a list of references, or none. Such a relation
 * cannot be unique on any dialect (`relationHoldsReferenceList` says why), so the mark is refused
 * where the config is defined rather than built as an index that refuses long lists, or as none at
 * all. One rule for every config a field is defined in: a collection's and a Single's.
 */
export function uniqueOnListError(
  field: Record<string, unknown>,
  path: string
): { path: string; message: string; code: "UNIQUE_NOT_ON_LIST" } | null {
  if (!isListMarkedUnique(field)) return null;
  return {
    path: `${path}.unique`,
    message: uniqueNotOnListMessage(String(field.name)),
    code: "UNIQUE_NOT_ON_LIST",
  };
}

function validateField(
  field: unknown,
  path: string,
  errors: ValidationError[],
  allCollectionSlugs?: string[]
): void {
  if (!field || typeof field !== "object") {
    return;
  }

  const f = field as Record<string, unknown>;
  const errsBase = errors as unknown as BaseValidationError[];

  // Plugin types are accepted only when they opted into the entries surface —
  // registration alone is not authorization for a collection field.
  // Whether a name is usable as a column does not depend on the field's type,
  // and a contributed type has no answer here at all — it defers to boot. Left
  // behind the type check, a plugin field's name was never checked by anything:
  // the deferral returns before this, and the boot gate asks only whether the
  // token was claimed. A duplicate or SQL-reserved name reached schema
  // generation as a colliding column.
  validateFieldBasicsShared(f, path, errsBase);

  if (
    !validateFieldTypeShared(f.type, path, errsBase, type =>
      isPluginFieldTypeOnSurface(type, "entries")
    )
  ) {
    return;
  }
  const fieldType = f.type as string;

  const listUnique = uniqueOnListError(f, path);
  if (listUnique) errors.push(listUnique);

  // A plugin type reaches none of the cases below, so its own declaration
  // checks run here rather than as a case that could never be written for a
  // type core does not know.
  validatePluginFieldOptionsShared(f, path, errsBase);

  switch (fieldType) {
    case "select":
      validateSelectOptionsShared(f, path, errsBase, "select");
      break;

    case "radio":
      validateSelectOptionsShared(f, path, errsBase, "radio");
      break;

    case "blocks":
      // A blocks default must satisfy the same field policy the write applies.
      break;

    case "relationship":
      validateRelationshipTargetShared(f, path, errsBase, allCollectionSlugs);
      break;

    case "repeater":
      warnOfAuthoredRowId(f, path);
      validateContainerFieldsShared(
        f,
        path,
        errsBase,
        { label: "Array field", code: "ARRAY_FIELDS_REQUIRED" },
        (children, basePath) =>
          validateFieldsArray(children, basePath, errors, allCollectionSlugs)
      );
      break;

    case "group":
      validateContainerFieldsShared(
        f,
        path,
        errsBase,
        { label: "Group field", code: "GROUP_FIELDS_REQUIRED" },
        (children, basePath) =>
          validateFieldsArray(children, basePath, errors, allCollectionSlugs)
      );
      break;

    case "component":
    case "fieldGroup":
      // The migrated spelling validates by the same reference rule.
      validateComponentFieldRefShared(f, path, errsBase);
      break;

    case "number":
      validateNumberDecimalDimensionsShared(f, path, errsBase);
      break;

    case "icon":
      validateIconDefaultShared(f, path, errsBase);
      break;
  }
}

/**
 * Say, while developing, that a repeater declaring its own `id` field takes
 * that value from its author: rows saved before the field existed carry the
 * id the system gave them there. A warning, never an error, since schemas
 * that declare one already work.
 */
function warnOfAuthoredRowId(
  field: Record<string, unknown>,
  path: string
): void {
  if (process.env.NODE_ENV === "production") return;
  if (!Array.isArray(field.fields) || !declaresOwnId(field.fields)) return;
  consoleLogger.warn(
    `[nextly] ${path}: this repeater's rows declare their own 'id' field. Rows saved before this field existed keep their saved row id as its value.`
  );
}

/**
 * Validate an array of field configurations.
 */
function validateFieldsArray(
  fields: unknown[],
  basePath: string,
  errors: ValidationError[],
  allCollectionSlugs?: string[]
): void {
  fields.forEach((field, index) => {
    const fieldPath = `${basePath}[${index}]`;
    validateField(field, fieldPath, errors, allCollectionSlugs);
  });
}

/**
 * Validate the top-level fields array.
 */
function validateFields(
  fields: unknown,
  errors: ValidationError[],
  allCollectionSlugs?: string[],
  lifecycleEnabled = false
): void {
  const path = "fields";

  if (!fields) {
    errors.push({
      path,
      message: "Collection fields are required",
      code: "FIELDS_REQUIRED",
    });
    return;
  }

  if (!Array.isArray(fields)) {
    errors.push({
      path,
      message: "Collection fields must be an array",
      code: "FIELDS_INVALID_TYPE",
    });
    return;
  }

  if (fields.length === 0) {
    errors.push({
      path,
      message: "Collection must have at least one field",
      code: "FIELDS_EMPTY",
    });
    return;
  }

  // Block names that become a column the table already carries. Such a field is emitted alongside
  // the injected one, so the table declares the column twice and the database refuses the
  // statement — a collection carrying one could never have been created.
  //
  // Compared as the PHYSICAL column, through the same conversion schema generation uses, because a
  // field name reaches its column that way: `createdAt`, `created_at` and `CreatedAt` all arrive at
  // `created_at`, and a set of literal spellings can only hold the ones somebody listed.
  //
  // `title`, `slug` and `status` are deliberately absent. The first two step aside for an author's
  // own field by design, and a `status` field is accepted by the lifecycle rather than duplicated;
  // reserving any of them would refuse a configuration that works today.
  //
  // Nested fields are validated recursively inside validateFieldsArray and are intentionally
  // exempt: they are stored inside JSON and never become columns of their own.
  //
  // Ownership is GLOBAL, not per table. Two names that reach one column are refused even when the
  // generators would put them in different tables — a shared `foo_bar` beside a localized
  // `FooBar`. Physical separation does not keep the two values apart, because the write path
  // normalizes payload keys through the same conversion BEFORE it splits localized fields off:
  //
  //   for (const [key, value] of Object.entries(rawEntryData))
  //     entryData[toSnakeCase(key)] = value;
  //
  // Both keys land on `foo_bar` and the second silently overwrites the first, so one of the two
  // authored values is already gone by the time anything decides which table it belongs to.
  fields.forEach((field, index) => {
    if (!field || typeof field !== "object") return;
    const candidate = field as Record<string, unknown>;
    const name = candidate.name;
    if (typeof name !== "string") return;
    const column = toSnakeCase(name);
    if (isReservedSystemColumn(column, "collectionConfig")) {
      errors.push({
        path: `${path}[${index}].name`,
        message: `Field name '${name}' is reserved: it becomes the system column '${column}'`,
        code: "FIELD_NAME_RESERVED",
      });
      return;
    }
    // Everything below is about columns, so a field that occupies none is exempt. A component or
    // a many-to-many named `Title` takes over nothing: its values live in its own table and its
    // payload key stays `Title`, distinct from the system field's `title`.
    if (lifecycleReservesDeclaredName(name, "collection", lifecycleEnabled)) {
      errors.push({
        path: `${path}[${index}].name`,
        message: lifecycleDeclaredNameMessage(name),
        code: "FIELD_NAME_LIFECYCLE_RESERVED",
      });
      return;
    }
    if (!fieldProducesColumn(candidate)) return;
    // A field may take over `title` or `slug` — that is the documented "user wins" behaviour —
    // but only under the column's own name. `Title` reaches the same column while staying a
    // different identity everywhere the declared name is the key: the runtime table's property,
    // the payload keys a mutation generates, the response document, the generated types. The two
    // would then write one column under two names, and the generated value would overwrite the
    // author's. Refused here, with the spelling that works, rather than normalized at every layer.
    if (column !== name && isOwnableSystemColumn(column, "collection")) {
      errors.push({
        path: `${path}[${index}].name`,
        message: `Field name '${name}' becomes the system column '${column}'. Name the field '${column}' to replace that column, or choose a different name`,
        code: "FIELD_NAME_SYSTEM_ALIAS",
      });
      return;
    }
    // The Draft/Published lifecycle owns its columns outright: their length, their NOT NULL, the
    // 'draft' default and the values publish/unpublish write. An author's field cannot stand in
    // for one, so any name reaching them is a collision rather than a takeover, and the table
    // would declare the column twice. Only when the lifecycle is on — with it off these are
    // ordinary names and a `status` field is measured clean in all three generators.
    if (lifecycleEnabled && isLifecycleSystemColumn(column, "collection")) {
      errors.push({
        path: `${path}[${index}].name`,
        message: `Field name '${name}' becomes the column '${column}', which the Draft/Published lifecycle owns. Rename the field, or turn the lifecycle off`,
        code: "FIELD_NAME_LIFECYCLE_RESERVED",
      });
      return;
    }
    // Without the lifecycle, a field named `status` is what each version records as its status
    // (see `domains/versions/recorded-status`), and a version's status holds 32 characters. A
    // choice field declares every value it can hold, so a longer option is refused here, where it
    // is written, rather than shortened in history on every save that picks it.
    const statusError = statusOptionError(
      column,
      candidate,
      `${path}[${index}].options`
    );
    if (statusError !== null) {
      errors.push(statusError);
      return;
    }
    // Two names that reach one column are sibling fields the one sibling rule judges, for the
    // whole entity at once (`validateSiblingFieldsShared`).
  });

  validateFieldsArray(fields, path, errors, allCollectionSlugs);
}

/**
 * Validates access control functions through the shared rule, with the keys
 * this entity supports.
 */
function validateAccess(access: unknown, errors: ValidationError[]): void {
  validateAccessShared(access, COLLECTION_ACCESS_KEYS, errors);
}

/**
 * Validates `grants.presets` where it is written: a list of the preset role
 * slugs. A misspelt one (`"editors"`) would open the collection to nothing
 * and say nothing, which is the silent half of a grant this check exists to
 * prevent.
 */
function validateGrants(grants: unknown, errors: ValidationError[]): void {
  if (grants === undefined) return;
  if (!isPlainObject(grants)) {
    errors.push({
      path: "grants",
      code: "GRANTS_PRESETS_INVALID",
      message: 'grants must be an object, such as { presets: ["editor"] }.',
    });
    return;
  }
  const { presets } = grants as { presets?: unknown };
  if (presets === undefined) return;
  if (
    !Array.isArray(presets) ||
    !presets.every((slug): slug is string => typeof slug === "string")
  ) {
    errors.push({
      path: "grants.presets",
      code: "GRANTS_PRESETS_INVALID",
      message: `grants.presets must be a list of preset role slugs: ${PRESET_ROLE_SLUGS.join(", ")}.`,
    });
    return;
  }
  const unknown = unknownPresetSlugs(presets);
  if (unknown.length > 0) {
    errors.push({
      path: "grants.presets",
      code: "GRANTS_PRESETS_INVALID",
      message: `grants.presets names ${unknown.map(s => `"${s}"`).join(", ")}, which is not a preset role. The preset roles are ${PRESET_ROLE_SLUGS.join(", ")}.`,
    });
  }
}

/**
 * Validates the collection's `db` options where they are written.
 *
 * The write path reads them leniently: an `idType` it does not recognise
 * generates UUIDv4 ids, and an `allowIdOnCreate` that is not `true` discards
 * every id a caller supplies, and it reads no other name at all. Unchecked, a
 * misspelt value or a misspelt name would be ignored in silence. `serial`
 * gets its own message because it is the value a config carried over from
 * Payload holds, and it is deliberately not offered.
 */
function validateDbOptions(db: unknown, errors: ValidationError[]): void {
  if (db === undefined) return;
  if (!isPlainObject(db)) {
    errors.push({
      path: "db",
      code: "DB_OPTIONS_INVALID_TYPE",
      message: "Collection db options must be an object.",
    });
    return;
  }
  errors.push(...unknownDbOptionErrors(db));
  const offered: readonly unknown[] = COLLECTION_ID_TYPES;
  if (db.idType !== undefined && !offered.includes(db.idType)) {
    errors.push({
      path: "db.idType",
      code: "DB_ID_TYPE_INVALID",
      message: idTypeRefusal(db.idType),
    });
  }
  if (
    db.allowIdOnCreate !== undefined &&
    typeof db.allowIdOnCreate !== "boolean"
  ) {
    errors.push({
      path: "db.allowIdOnCreate",
      code: "DB_ALLOW_ID_ON_CREATE_INVALID",
      message: "db.allowIdOnCreate must be true or false.",
    });
  }
  // Read leniently by the write path, which stores paths only for `true`,
  // so a misspelt value would quietly keep one-segment slugs.
  if (db.slugPaths !== undefined && typeof db.slugPaths !== "boolean") {
    errors.push({
      path: "db.slugPaths",
      code: "DB_SLUG_PATHS_INVALID",
      message: "db.slugPaths must be true or false.",
    });
  }
  validateSlugRuleOptions(db, errors);
}

/**
 * The address rule's two options: which letters a new address keeps, and
 * the word an entry with nothing to make an address from gets. Read
 * leniently by the write path (anything but `"latin"` keeps every script),
 * so a misspelt value would quietly change which addresses are made. The
 * fallback must already be an address by the collection's own rule, or the
 * write would store a different one than the config names.
 */
function validateSlugRuleOptions(
  db: Record<string, unknown>,
  errors: ValidationError[]
): void {
  const letters: readonly unknown[] = COLLECTION_SLUG_LETTERS;
  if (db.slugLetters !== undefined && !letters.includes(db.slugLetters)) {
    errors.push({
      path: "db.slugLetters",
      code: "DB_SLUG_LETTERS_INVALID",
      message: `db.slugLetters must be ${COLLECTION_SLUG_LETTERS.map(name => `"${name}"`).join(" or ")}.`,
    });
  }
  if (db.slugFallback === undefined) return;
  const problem = slugFallbackProblem(
    db.slugFallback,
    db.slugLetters === "latin" ? "latin" : "any"
  );
  if (problem !== undefined) {
    errors.push({
      path: "db.slugFallback",
      code: "DB_SLUG_FALLBACK_INVALID",
      message: problem,
    });
  }
}

/** The longest address the slug column holds. */
const SLUG_COLUMN_MAX = 255;

/**
 * Why `fallback` cannot be the word a collection's entries fall back to, or
 * undefined where it can: it must already be an address by the collection's
 * rule, and one the write would store, so not a path the site keeps for
 * itself nor longer than the column.
 */
function slugFallbackProblem(
  fallback: unknown,
  letters: "any" | "latin"
): string | undefined {
  const made =
    typeof fallback === "string" ? slugify(fallback, { letters }) : "";
  if (typeof fallback !== "string" || fallback === "" || made !== fallback) {
    return `db.slugFallback must be an address made by the collection's rule, such as "page" or "post"${made !== "" ? `: use "${made}"` : ""}.`;
  }
  if (isReservedPath(`/${fallback}`)) {
    return `db.slugFallback "${fallback}" is reserved for the site itself (its admin, API or framework files). Choose another word.`;
  }
  if (fallback.length > SLUG_COLUMN_MAX) {
    return `db.slugFallback is ${String(fallback.length)} characters long. Keep it to ${String(SLUG_COLUMN_MAX)}.`;
  }
  return undefined;
}

/** A refusal for each name in `db` that is not an option. */
function unknownDbOptionErrors(db: Record<string, unknown>): ValidationError[] {
  const known: readonly string[] = COLLECTION_DB_OPTION_NAMES;
  const names = COLLECTION_DB_OPTION_NAMES.map(name => `"${name}"`).join(", ");
  return Object.keys(db)
    .filter(name => !known.includes(name))
    .map(name => ({
      path: `db.${name}`,
      code: "DB_OPTION_UNKNOWN" as const,
      message: `"${name}" is not a collection db option; the options are ${names}.`,
    }));
}

/** Why an `idType` outside the offered set is refused, and what to use. */
function idTypeRefusal(idType: unknown): string {
  const choices = COLLECTION_ID_TYPES.map(t => `"${t}"`).join(" or ");
  if (idType === "serial") {
    return `db.idType "serial" is not offered: a collection's id is text, which every relation and API path reads. For a sequential number, such as an order number, declare a table keyed by col.serial(). Use ${choices} here.`;
  }
  // A string is shown in quotes; anything else by its kind, which cannot
  // throw the way serialising a bigint would.
  const shown =
    typeof idType === "string" ? `"${idType}"` : `a ${typeof idType}`;
  return `db.idType must be ${choices}; got ${shown}.`;
}

// ============================================================
// Main Validation Function
// ============================================================

/** The docs section that shows the supported way to add a collection's own route. */
export const ENDPOINTS_DOCS =
  "https://nextlyhq.com/docs/configuration/collections#endpoints";

/**
 * Why a collection that sets `endpoints` is refused, and what to do instead:
 * the one message a start and every command give, since both judge the
 * configuration through {@link validateCollectionConfig}.
 */
export function endpointsRefusal(slug: unknown): string {
  return (
    `Collection "${String(slug)}" sets \`endpoints\`, which no route serves: Nextly never calls ` +
    "these handlers, so a request to their path is answered as if they were not there. " +
    "Remove the option, and add the route to your app as a Next.js route handler that reads " +
    `and writes the collection through the Direct API as the signed-in caller: ${ENDPOINTS_DOCS}`
  );
}

/**
 * Validates a complete collection configuration.
 *
 * Performs comprehensive validation including slug format/reserved names,
 * SQL keyword blocking, recursive field validation, select options,
 * relationship targets (optionally cross-checked against known collection
 * slugs), duplicate detection, access function types, index
 * configuration validation, and the `db` options.
 *
 * @param config - The collection configuration to validate
 * @param allCollectionSlugs - Optional array of all collection slugs for relationship validation
 * @returns Validation result with any errors found
 *
 * @example
 * ```typescript
 * import { validateCollectionConfig } from '@nextly/core';
 *
 * const result = validateCollectionConfig(config, ['users', 'posts', 'categories']);
 *
 * if (!result.valid) {
 *   result.errors.forEach(err => {
 *     console.error(`[${err.code}] ${err.path}: ${err.message}`);
 *   });
 * }
 * ```
 */
export function validateCollectionConfig(
  config: CollectionConfig,
  allCollectionSlugs?: string[]
): ValidationResult {
  const errors: ValidationError[] = [];
  const errsBase = errors as unknown as BaseValidationError[];

  validateSlugShared(config.slug, errsBase, "collection");

  validateFields(
    config.fields,
    errors,
    allCollectionSlugs,
    (config as { status?: boolean }).status === true
  );
  validateSiblingFieldsShared(
    "collection",
    config.slug,
    config.fields,
    errsBase
  );

  validateIndexes(config.indexes, config.fields, config, errors);

  validateAccess(config.access, errors);

  validateGrants((config as { grants?: unknown }).grants, errors);

  // Nothing serves a collection's `endpoints`: no route calls the handlers, so
  // a collection that set them would start and its handlers, with any checks
  // they hold, would quietly not exist. Read off the declared value rather
  // than the type, which no longer offers the key, so a JavaScript config or a
  // plain object meets the refusal too.
  if ((config as { endpoints?: unknown }).endpoints !== undefined) {
    errors.push({
      path: "endpoints",
      code: "ENDPOINTS_NOT_SERVED",
      message: endpointsRefusal(config.slug),
    });
  }

  // A value other than a boolean would leave the collection open while the
  // config reads as closing it.
  const closed = (config as { closedToSuperAdmin?: unknown })
    .closedToSuperAdmin;
  if (closed !== undefined && typeof closed !== "boolean") {
    errors.push({
      path: "closedToSuperAdmin",
      code: "CLOSED_TO_SUPER_ADMIN_INVALID",
      message: "closedToSuperAdmin must be true or false.",
    });
  }

  validateDbOptions(config.db, errors);

  // A collection whose entries are files: the option's own shape, the
  // settings it cannot be beside, and the fields it needs for each file.
  for (const problem of filesProblems(config)) {
    errors.push({ ...problem, code: "FILES_INVALID" });
  }

  // Judged by the rule every public address is, so a template a plugin
  // supplies for a Builder type and one declared here never disagree.
  errors.push(
    ...publicAddressErrors(config.publicAddress, "collection", config.fields)
  );
  // The field holding each entry's own address, where one is named.
  const fieldProblem = publicAddressFieldProblem(
    config.publicAddressField,
    config.publicAddress,
    Array.isArray(config.fields) ? config.fields : []
  );
  if (fieldProblem !== null) {
    errors.push({
      path: "publicAddressField",
      code: "PUBLIC_ADDRESS_INVALID",
      message: fieldProblem,
    });
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Throws an error if the configuration is invalid.
 *
 * Convenience wrapper around {@link validateCollectionConfig}.
 */
export function assertValidCollectionConfig(
  config: CollectionConfig,
  allCollectionSlugs?: string[]
): void {
  const result = validateCollectionConfig(config, allCollectionSlugs);

  if (!result.valid) {
    const errorMessages = result.errors
      .map(err => `  - [${err.code}] ${err.path}: ${err.message}`)
      .join("\n");

    throw new Error(
      `Invalid collection config for '${config.slug || "unknown"}':\n${errorMessages}`
    );
  }
}
