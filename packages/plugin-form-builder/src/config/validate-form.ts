/**
 * Form Configuration Validator
 *
 * Provides comprehensive validation for form configurations including:
 * - Slug validation (format, reserved names)
 * - Field name validation (format, duplicates)
 * - Field-specific validation (select/radio options, min/max constraints)
 * - Conditional logic validation
 * - Nested field validation
 *
 * @module config/validate-form
 * @since 1.0.0
 *
 * @example
 * ```typescript
 * import { validateFormConfig } from '@nextly/plugin-form-builder';
 *
 * const result = validateFormConfig(config);
 * if (!result.valid) {
 *   console.error('Validation errors:', result.errors);
 * }
 * ```
 */

import { isPluginFieldTypeOnSurface } from "nextly";

import { BUILT_IN_FORM_FIELD_TYPES } from "../types";
import type { FormConfig, FormField, FormFieldType } from "../types";
import { OTHER_VALUE, otherChoiceOf } from "../utils/other-choice";
import { parseRedirectReference } from "../utils/redirect-reference";

import { hiddenPrefillProblems } from "./hidden-prefill";
import { warnIfWebhooksConfigured } from "./removed-options";

// ============================================================
// Validation Error Types
// ============================================================

/**
 * Error codes for form validation failures.
 * Used for programmatic error handling.
 */
export type FormValidationErrorCode =
  // Slug errors
  | "SLUG_REQUIRED"
  | "SLUG_INVALID_TYPE"
  | "SLUG_TOO_SHORT"
  | "SLUG_TOO_LONG"
  | "SLUG_INVALID_FORMAT"
  | "SLUG_RESERVED"
  // Field errors
  | "FIELDS_REQUIRED"
  | "FIELDS_INVALID_TYPE"
  | "FIELDS_EMPTY"
  | "FIELD_NAME_REQUIRED"
  | "FIELD_NAME_INVALID_FORMAT"
  | "FIELD_NAME_DUPLICATE"
  | "FIELD_TYPE_REQUIRED"
  | "FIELD_TYPE_INVALID"
  | "FIELD_LABEL_REQUIRED"
  // Field-specific errors
  | "OPTIONS_REQUIRED"
  | "OPTIONS_EMPTY"
  | "MIN_GREATER_THAN_MAX"
  | "MIN_LENGTH_GREATER_THAN_MAX"
  | "FILE_MAX_SIZE_INVALID"
  | "CONSENT_TEXT_REQUIRED"
  | "OTHER_VALUE_TAKEN"
  | "CHOICE_LIMITS_INVALID"
  | "KEEP_IN_PLACE_INVALID"
  // A hidden field's prefill: a source the page can't fill it from, or an
  // address parameter without a usable name
  | "PREFILL_SOURCE_INVALID"
  | "PREFILL_PARAM_INVALID"
  // Conditional logic errors
  | "CONDITIONS_REQUIRED"
  | "CONDITION_FIELD_REQUIRED"
  | "CONDITION_COMPARISON_REQUIRED"
  // Settings errors
  | "SETTINGS_INVALID_TYPE"
  | "REDIRECT_URL_REQUIRED"
  | "REDIRECT_PAGE_REQUIRED"
  // Access errors
  | "ACCESS_INVALID_TYPE"
  | "ACCESS_FUNCTION_INVALID";

/**
 * A single validation error with path and context.
 *
 * @example
 * ```typescript
 * const error: FormValidationError = {
 *   path: 'fields.email.validation',
 *   message: "Min length cannot be greater than max length",
 *   code: 'MIN_LENGTH_GREATER_THAN_MAX',
 * };
 * ```
 */
export interface FormValidationError {
  /**
   * Dot-notation path to the invalid property.
   * @example 'slug', 'fields.0.name', 'fields.email.options'
   */
  path: string;

  /**
   * Human-readable error message.
   */
  message: string;

  /**
   * Machine-readable error code for programmatic handling.
   */
  code: FormValidationErrorCode;
}

/**
 * Result of form config validation.
 */
export interface FormValidationResult {
  /**
   * Whether the configuration is valid.
   */
  valid: boolean;

  /**
   * Array of validation errors (empty if valid).
   */
  errors: FormValidationError[];
}

// ============================================================
// Reserved Names
// ============================================================

/**
 * Reserved form slugs that cannot be used.
 * These are used by the system or have special meaning.
 */
export const RESERVED_FORM_SLUGS = [
  // API routes
  "api",
  "submit",
  "submissions",
  "export",
  // System slugs
  "admin",
  "new",
  "create",
  "edit",
  "delete",
] as const;

/**
 * Set for O(1) lookup of reserved slugs.
 */
const RESERVED_SLUGS_SET = new Set<string>(RESERVED_FORM_SLUGS);

// ============================================================
// Validation Patterns
// ============================================================

/**
 * Regex pattern for valid form slugs.
 * Must start with a lowercase letter, contain only lowercase letters,
 * numbers, hyphens, and underscores. Length: 1-50 chars.
 * Allows hyphens for URL-friendly slugs (e.g., 'contact-form').
 */
const SLUG_PATTERN = /^[a-z][a-z0-9_-]*$/;

/**
 * Regex pattern for valid field names.
 * Must start with a letter (upper or lower), contain only letters,
 * numbers, and underscores. Supports camelCase (e.g., 'firstName').
 */
const FIELD_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]*$/;

/**
 * All valid built-in form field types (plugin types validate via the registry).
 */
const VALID_FIELD_TYPES: readonly FormFieldType[] = BUILT_IN_FORM_FIELD_TYPES;

const VALID_FIELD_TYPES_SET = new Set<string>(VALID_FIELD_TYPES);

// ============================================================
// Validation Helper Functions
// ============================================================

/**
 * Checks if a string is a reserved form slug.
 */
function isReservedSlug(slug: string): boolean {
  return RESERVED_SLUGS_SET.has(slug.toLowerCase());
}

/**
 * Validates a form slug.
 */
function validateSlug(slug: unknown, errors: FormValidationError[]): void {
  const path = "slug";

  if (!slug) {
    errors.push({
      path,
      message: "Form slug is required",
      code: "SLUG_REQUIRED",
    });
    return;
  }

  if (typeof slug !== "string") {
    errors.push({
      path,
      message: "Form slug must be a string",
      code: "SLUG_INVALID_TYPE",
    });
    return;
  }

  if (slug.length < 1) {
    errors.push({
      path,
      message: "Form slug must be at least 1 character",
      code: "SLUG_TOO_SHORT",
    });
  }

  if (slug.length > 50) {
    errors.push({
      path,
      message: "Form slug must be at most 50 characters",
      code: "SLUG_TOO_LONG",
    });
  }

  if (!SLUG_PATTERN.test(slug)) {
    errors.push({
      path,
      message:
        "Form slug must start with a lowercase letter and contain only lowercase letters, numbers, hyphens, and underscores",
      code: "SLUG_INVALID_FORMAT",
    });
  }

  if (isReservedSlug(slug)) {
    errors.push({
      path,
      message: `Form slug '${slug}' is reserved and cannot be used`,
      code: "SLUG_RESERVED",
    });
  }
}

/**
 * Validates a single field name.
 */
function validateFieldName(
  name: unknown,
  path: string,
  errors: FormValidationError[],
  seenNames: Set<string>
): void {
  if (!name) {
    errors.push({
      path: `${path}.name`,
      message: "Field name is required",
      code: "FIELD_NAME_REQUIRED",
    });
    return;
  }

  if (typeof name !== "string") {
    errors.push({
      path: `${path}.name`,
      message: "Field name must be a string",
      code: "FIELD_NAME_REQUIRED",
    });
    return;
  }

  if (!FIELD_NAME_PATTERN.test(name)) {
    errors.push({
      path: `${path}.name`,
      message: `Field name '${name}' must start with a letter and contain only letters, numbers, and underscores`,
      code: "FIELD_NAME_INVALID_FORMAT",
    });
  }

  // Check for duplicates at this level
  const nameLower = name.toLowerCase();
  if (seenNames.has(nameLower)) {
    errors.push({
      path: `${path}.name`,
      message: `Duplicate field name '${name}'`,
      code: "FIELD_NAME_DUPLICATE",
    });
  } else {
    seenNames.add(nameLower);
  }
}

/**
 * Validates a single field label.
 */
function validateFieldLabel(
  label: unknown,
  path: string,
  errors: FormValidationError[]
): void {
  if (!label || (typeof label === "string" && label.trim() === "")) {
    errors.push({
      path: `${path}.label`,
      message: "Field label is required",
      code: "FIELD_LABEL_REQUIRED",
    });
  }
}

/**
 * Validates select/radio/checkbox-group field options.
 */
function validateOptions(
  field: FormField,
  path: string,
  errors: FormValidationError[]
): void {
  // Type assertion for fields with options
  const fieldWithOptions = field as {
    options?: Array<{ label: string; value: string }>;
  };
  const options = fieldWithOptions.options;

  if (!options) {
    errors.push({
      path: `${path}.options`,
      message: `${field.type} field must have an 'options' array`,
      code: "OPTIONS_REQUIRED",
    });
    return;
  }

  if (!Array.isArray(options)) {
    errors.push({
      path: `${path}.options`,
      message: `${field.type} field 'options' must be an array`,
      code: "OPTIONS_REQUIRED",
    });
    return;
  }

  if (options.length === 0) {
    errors.push({
      path: `${path}.options`,
      message: `${field.type} field must have at least one option`,
      code: "OPTIONS_EMPTY",
    });
  }

  errors.push(...otherValueCollisions(field, path));
  errors.push(...choiceLimitProblems(field, path));
  errors.push(...keepInPlaceProblems(field, path));
}

/**
 * Why a choice's place can't be kept, if it can't: it is a yes or a no, or
 * not set. Checked whether the list is shuffled or not, since a list that
 * isn't keeps it, unread, for when it is. One rule for a form in code and
 * one saved from the admin.
 */
export function keepInPlaceProblems(
  field: FormField,
  path: string
): FormValidationError[] {
  const options = (field as { options?: unknown }).options;
  if (!Array.isArray(options)) return [];
  return options.flatMap((option, index) => {
    const kept = (option as { keepInPlace?: unknown } | null)?.keepInPlace;
    return kept === undefined || typeof kept === "boolean"
      ? []
      : [
          {
            path: `${path}.options.${String(index)}.keepInPlace`,
            message: "Whether a choice keeps its place must be true or false",
            code: "KEEP_IN_PLACE_INVALID",
          },
        ];
  });
}

/** A whole number of at least one, or nothing set. */
function pickCount(value: unknown): boolean {
  return (
    value === undefined ||
    (typeof value === "number" && Number.isInteger(value) && value >= 1)
  );
}

/**
 * Why a set of checkboxes' limits on its picks can't be met, if they can't:
 * each a whole number from one, `max` no less than `min`, and no more than
 * the choices there are, "Other" counted. One rule for a form in code and
 * one saved from the admin.
 */
export function choiceLimitProblems(
  field: FormField,
  path: string
): FormValidationError[] {
  const raw = field as {
    choiceLimits?: unknown;
    options?: unknown;
    allowMultiple?: unknown;
  };
  if (raw.choiceLimits === undefined || raw.choiceLimits === null) return [];
  // Read only by a dropdown taking several; kept, unread, by one that stopped,
  // so switching several choices off never makes a form unsavable.
  if (field.type !== "select" || raw.allowMultiple !== true) return [];
  const limits = raw.choiceLimits as { min?: unknown; max?: unknown };
  const choices =
    (Array.isArray(raw.options) ? raw.options.length : 0) +
    (otherChoiceOf(field) === undefined ? 0 : 1);
  const { min, max } = limits;
  const met =
    typeof limits === "object" &&
    pickCount(min) &&
    pickCount(max) &&
    (typeof min !== "number" || typeof max !== "number" || max >= min) &&
    (typeof max !== "number" || max <= choices) &&
    (typeof min !== "number" || min <= choices);
  return met
    ? []
    : [
        {
          path: `${path}.choiceLimits`,
          message:
            "The fewest and most picks must be whole numbers from 1, the most no less than the fewest, and neither more than the choices",
          code: "CHOICE_LIMITS_INVALID",
        },
      ];
}

/**
 * Why a field's choices collide with its Other choice, if they do: the Other
 * tick sends `OTHER_VALUE`, which a post folds into the typed answer, so a
 * choice sending it too would be taken for Other. One rule for a form in
 * code (`validateFormConfig`) and one saved from the admin (the forms
 * collection's writes).
 */
export function otherValueCollisions(
  field: FormField,
  path: string
): FormValidationError[] {
  const options = (field as { options?: unknown }).options;
  if (otherChoiceOf(field) === undefined || !Array.isArray(options)) return [];
  return options.some(
    option => (option as { value?: unknown } | null)?.value === OTHER_VALUE
  )
    ? [
        {
          path: `${path}.options`,
          message: `A choice's value can't be "${OTHER_VALUE}" while the field offers Other`,
          code: "OTHER_VALUE_TAKEN",
        },
      ]
    : [];
}

/**
 * Validates conditional logic configuration.
 */
function validateConditionalLogic(
  field: FormField,
  path: string,
  errors: FormValidationError[]
): void {
  const { conditionalLogic } = field;

  if (!conditionalLogic || !conditionalLogic.enabled) {
    return;
  }

  if (
    !conditionalLogic.conditions ||
    conditionalLogic.conditions.length === 0
  ) {
    errors.push({
      path: `${path}.conditionalLogic.conditions`,
      message: "Conditional logic must have at least one condition",
      code: "CONDITIONS_REQUIRED",
    });
    return;
  }

  conditionalLogic.conditions.forEach((condition, index) => {
    const conditionPath = `${path}.conditionalLogic.conditions[${index}]`;

    if (!condition.field) {
      errors.push({
        path: `${conditionPath}.field`,
        message: "Condition must specify a field name",
        code: "CONDITION_FIELD_REQUIRED",
      });
    }

    if (!condition.comparison) {
      errors.push({
        path: `${conditionPath}.comparison`,
        message: "Condition must specify a comparison operator",
        code: "CONDITION_COMPARISON_REQUIRED",
      });
    }
  });
}

/**
 * Validates field based on its type.
 */
function validateFieldByType(
  field: FormField,
  path: string,
  errors: FormValidationError[]
): void {
  switch (field.type) {
    case "select":
    case "radio":
      validateOptions(field, path, errors);
      break;

    case "number": {
      const numberField = field;
      if (numberField.validation) {
        const { min, max } = numberField.validation;
        if (min !== undefined && max !== undefined && min > max) {
          errors.push({
            path: `${path}.validation`,
            message: "Min value cannot be greater than max value",
            code: "MIN_GREATER_THAN_MAX",
          });
        }
      }
      break;
    }

    case "text":
    case "textarea": {
      const textField = field;
      if (textField.validation) {
        const { minLength, maxLength } = textField.validation;
        if (
          minLength !== undefined &&
          maxLength !== undefined &&
          minLength > maxLength
        ) {
          errors.push({
            path: `${path}.validation`,
            message: "Min length cannot be greater than max length",
            code: "MIN_LENGTH_GREATER_THAN_MAX",
          });
        }
      }
      break;
    }

    case "file": {
      const fileField = field;
      if (fileField.maxFileSize !== undefined && fileField.maxFileSize <= 0) {
        errors.push({
          path: `${path}.maxFileSize`,
          message: "File maxFileSize must be a positive number",
          code: "FILE_MAX_SIZE_INVALID",
        });
      }
      break;
    }

    case "consent":
      // The text is what the visitor agrees to and what their answer keeps:
      // a consent with none would store an agreement to nothing.
      if (
        typeof field.agreementText !== "string" ||
        field.agreementText.trim() === ""
      ) {
        errors.push({
          path: `${path}.agreementText`,
          message: "A consent field needs the text the visitor agrees to",
          code: "CONSENT_TEXT_REQUIRED",
        });
      }
      break;
  }
}

/**
 * Validates a single field configuration.
 */
function validateField(
  field: unknown,
  path: string,
  errors: FormValidationError[],
  seenNames: Set<string>
): void {
  if (!field || typeof field !== "object") {
    return;
  }

  const f = field as Record<string, unknown>;

  // Validate field type
  const fieldType = f.type;
  if (!fieldType) {
    errors.push({
      path: `${path}.type`,
      message: "Field type is required",
      code: "FIELD_TYPE_REQUIRED",
    });
    return;
  }

  // A plugin may contribute a field type that opted into the forms surface; it
  // is as valid here as a built-in. Built-ins keep the fast allowlist; other
  // strings fall through to the registry, surface-gated.
  const isValidType =
    typeof fieldType === "string" &&
    (VALID_FIELD_TYPES_SET.has(fieldType) ||
      isPluginFieldTypeOnSurface(fieldType, "forms"));

  if (!isValidType) {
    let fieldTypeRepr: string;
    if (typeof fieldType === "object" && fieldType !== null) {
      fieldTypeRepr = JSON.stringify(fieldType);
    } else {
      // eslint-disable-next-line @typescript-eslint/no-base-to-string -- fieldType narrowed to primitive above; rule doesn't follow control flow on unknown
      fieldTypeRepr = String(fieldType);
    }
    errors.push({
      path: `${path}.type`,
      message: `Invalid field type '${fieldTypeRepr}'. Valid types: ${VALID_FIELD_TYPES.join(", ")}`,
      code: "FIELD_TYPE_INVALID",
    });
    return;
  }

  validateFieldName(f.name, path, errors, seenNames);

  // All fields except hidden require a label
  if (fieldType !== "hidden") {
    validateFieldLabel(f.label, path, errors);
  }

  // Type-specific validation
  validateFieldByType(field as FormField, path, errors);
  // Where a hidden field's value is filled from on the page, by the rule a
  // form saved from the admin is held to as well.
  errors.push(...hiddenPrefillProblems(field as FormField, path));

  // Validate conditional logic if present
  if (f.conditionalLogic) {
    validateConditionalLogic(field as FormField, path, errors);
  }
}

/**
 * Validates an array of field configurations.
 */
function validateFieldsArray(
  fields: unknown[],
  basePath: string,
  errors: FormValidationError[]
): void {
  // Track field names for duplicate detection
  const seenNames = new Set<string>();

  fields.forEach((field, index) => {
    const fieldPath = `${basePath}[${index}]`;
    validateField(field, fieldPath, errors, seenNames);
  });
}

/**
 * Validates the top-level fields array.
 */
function validateFields(fields: unknown, errors: FormValidationError[]): void {
  const path = "fields";

  if (!fields) {
    errors.push({
      path,
      message: "Form must have at least one field",
      code: "FIELDS_REQUIRED",
    });
    return;
  }

  if (!Array.isArray(fields)) {
    errors.push({
      path,
      message: "Form fields must be an array",
      code: "FIELDS_INVALID_TYPE",
    });
    return;
  }

  if (fields.length === 0) {
    errors.push({
      path,
      message: "Form must have at least one field",
      code: "FIELDS_EMPTY",
    });
    return;
  }

  validateFieldsArray(fields, path, errors);
}

/**
 * Validates form settings.
 */
function validateSettings(
  settings: unknown,
  errors: FormValidationError[]
): void {
  if (!settings) {
    return; // Settings are optional
  }

  if (typeof settings !== "object" || Array.isArray(settings)) {
    errors.push({
      path: "settings",
      message: "Form settings must be an object",
      code: "SETTINGS_INVALID_TYPE",
    });
    return;
  }

  const s = settings as Record<string, unknown>;

  // If confirmationType is "redirect", redirectUrl or redirectRelation is required
  if (s.confirmationType === "redirect") {
    if (!s.redirectUrl && !s.redirectRelation) {
      errors.push({
        path: "settings.redirectUrl",
        message:
          "Redirect URL or redirect relation is required when confirmation type is 'redirect'",
        code: "REDIRECT_URL_REQUIRED",
      });
    }
  }

  // A form set to redirect to a page needs the page. Without this the form
  // saves, the admin shows it as redirecting, and every submission finishes
  // with nowhere to go — the destination is missing at submit time, when
  // there is no one to tell.
  //
  // The SHAPE, not truthiness. `{}` and `{ relationTo: "pages" }` are truthy
  // and name no document, so a presence test admits precisely the values that
  // resolve to nothing. `null` for the collection list because this entry
  // point does not have the plugin config: a reference carrying its own
  // `relationTo` is checkable without it, and a bare id is not — which is the
  // honest limit of validating a form in isolation.
  if (
    s.confirmationType === "relationship" &&
    !namesADocument(s.redirectPage)
  ) {
    errors.push({
      path: "settings.redirectPage",
      message: "A page is required when confirmation type is 'relationship'",
      code: "REDIRECT_PAGE_REQUIRED",
    });
  }
}

/**
 * Whether a stored redirect value names a document at all.
 *
 * Derived from the shared reader rather than restating its rules, with an
 * empty collection list: that accepts every shape carrying its own
 * `relationTo` and rejects the ones naming nothing. A bare id is the case this
 * cannot judge here, since which collection it belongs to is plugin
 * configuration this entry point never sees — so it is accepted rather than
 * reported, because refusing a valid form is the worse error.
 */
function namesADocument(value: unknown): boolean {
  if (typeof value === "string") return value.length > 0;
  return parseRedirectReference(value, []) !== null;
}

/**
 * Validates form access control.
 */
function validateAccess(access: unknown, errors: FormValidationError[]): void {
  if (!access) {
    return; // Access is optional
  }

  if (typeof access !== "object" || Array.isArray(access)) {
    errors.push({
      path: "access",
      message: "Access control must be an object",
      code: "ACCESS_INVALID_TYPE",
    });
    return;
  }

  const accessObj = access as Record<string, unknown>;
  const validAccessKeys = ["submit", "read"];

  for (const key of validAccessKeys) {
    const fn = accessObj[key];
    if (fn !== undefined && typeof fn !== "function") {
      errors.push({
        path: `access.${key}`,
        message: `Access control '${key}' must be a function`,
        code: "ACCESS_FUNCTION_INVALID",
      });
    }
  }
}

// ============================================================
// Main Validation Function
// ============================================================

/**
 * Validates a complete form configuration.
 *
 * This is the main entry point for form validation. It performs
 * comprehensive validation including:
 * - Slug format and reserved name checking
 * - Field name validation
 * - Field-specific validation (options, min/max, etc.)
 * - Duplicate field name detection
 * - Conditional logic validation
 * - Settings validation
 * - Access function type validation
 *
 * @param config - The form configuration to validate
 * @returns Validation result with any errors found
 *
 * @example
 * ```typescript
 * import { validateFormConfig } from '@nextly/plugin-form-builder';
 *
 * const config = {
 *   slug: 'contact-form',
 *   fields: [
 *     { type: 'text', name: 'firstName', label: 'First Name' },
 *     { type: 'email', name: 'email', label: 'Email', required: true },
 *   ],
 * };
 *
 * const result = validateFormConfig(config);
 *
 * if (!result.valid) {
 *   result.errors.forEach(err => {
 *     console.error(`[${err.code}] ${err.path}: ${err.message}`);
 *   });
 * }
 * ```
 */
export function validateFormConfig(config: FormConfig): FormValidationResult {
  const errors: FormValidationError[] = [];

  // A removed option is not an error, since the rest of the config still
  // works, but it is said here too, so a config checked this way is told.
  warnIfWebhooksConfigured(config);

  // Validate slug
  validateSlug(config.slug, errors);

  // Validate fields
  validateFields(config.fields, errors);

  // Validate settings
  validateSettings(config.settings, errors);

  // Validate access control
  validateAccess(config.access, errors);

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Throws an error if the form configuration is invalid.
 *
 * This is a convenience wrapper around `validateFormConfig` that
 * throws a descriptive error instead of returning a result object.
 *
 * @param config - The form configuration to validate
 * @throws Error if validation fails with all error messages
 *
 * @example
 * ```typescript
 * import { assertValidFormConfig } from '@nextly/plugin-form-builder';
 *
 * // Throws if invalid
 * assertValidFormConfig(config);
 * ```
 */
export function assertValidFormConfig(config: FormConfig): void {
  const result = validateFormConfig(config);

  if (!result.valid) {
    const errorMessages = result.errors
      .map(err => `  - [${err.code}] ${err.path}: ${err.message}`)
      .join("\n");

    throw new Error(
      `Invalid form config for '${config.slug || "unknown"}':\n${errorMessages}`
    );
  }
}
