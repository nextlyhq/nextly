/**
 * What a collection's, Single's or field group's field holds, decided once
 * for every output that describes it.
 *
 * `nextly generate:types` renders these shapes as TypeScript, and the OpenAPI
 * document renders the same shapes as JSON Schema, so the two can't disagree
 * about a field: neither maps field types itself. A shape names what another
 * output must spell its own way (a referenced collection's slug, a field
 * group's slug, an option's raw value) and leaves the spelling to the
 * renderer, which also keeps any bookkeeping of its own (an import a target
 * needs, a plugin expression it recorded).
 *
 * @module domains/schema/services/field-shape
 */
import type { DataFieldConfig, FieldConfig } from "@nextly/collections";

import {
  isTextField,
  isTextareaField,
  isRichTextField,
  isEmailField,
  isPasswordField,
  isCodeField,
  isIconField,
  isNumberField,
  isCheckboxField,
  isDateField,
  isSelectField,
  isRadioField,
  isUploadField,
  isRelationshipField,
  isRepeaterField,
  isGroupField,
  isJSONField,
  isChipsField,
  isFieldGroupField,
  isDataField,
} from "../../../collections/fields/guards";
import { declaresOwnId } from "../../../collections/fields/repeater-row-identity";
import { addressableFieldsOf } from "../../../shared/addressable-fields";
import { extractFieldGroupReferences } from "../../field-groups/storage/field-group-field-type";
import { relationHoldsReferenceList } from "../field-rules";

import {
  asScalarStorageField,
  isPluginDataField,
  pluginStorageFieldType,
  pluginTsType,
} from "./plugin-codegen";
import { relationshipTargetSlug } from "./relationship-target-slug";

/** What a field's value is. */
export type FieldShape =
  | { readonly kind: "string" }
  | { readonly kind: "number" }
  | { readonly kind: "boolean" }
  /** Anything: a JSON field, or a type nothing in the process knows. */
  | { readonly kind: "unknown" }
  /** One of a select's or radio's option values, as stored. */
  | { readonly kind: "literals"; readonly values: readonly string[] }
  /** A list of values of one shape: `hasMany`, chips, an empty repeater. */
  | { readonly kind: "list"; readonly of: FieldShape }
  /**
   * The id of a row in one of `targets` (collection slugs), or that row
   * itself where the read populates it; a list of them when `many`.
   */
  | {
      readonly kind: "reference";
      readonly targets: readonly string[];
      readonly many: boolean;
    }
  /**
   * A repeater's rows, each an object of `fields`, with an optional `id` of
   * its own where the fields declare none (`rowId`).
   */
  | {
      readonly kind: "rows";
      readonly fields: readonly FieldConfig[];
      readonly rowId: boolean;
    }
  /** A group's object of `fields`. */
  | { readonly kind: "group"; readonly fields: readonly FieldConfig[] }
  /** A group with no fields: an object of anything. */
  | { readonly kind: "record" }
  /** One of the named field groups' values, a list of them when repeatable. */
  | {
      readonly kind: "fieldGroups";
      readonly slugs: readonly string[];
      readonly repeatable: boolean;
    }
  /**
   * A plugin field type that states its own TypeScript expression
   * (`codegen.tsType`), asked once here, since the callback is plugin code
   * that nothing requires to be pure.
   */
  | { readonly kind: "contributed"; readonly tsType: string };

/** A named member of an object: an entry's, a row's or a group's field. */
export interface MemberShape {
  readonly name: string;
  /**
   * The field whose settings decide whether the member may be absent or
   * null. It is the field itself, or for a plugin type stored as a built-in
   * scalar, that scalar's field.
   */
  readonly field: DataFieldConfig;
  readonly shape: FieldShape;
}

/** A select's or radio's option values, or none where it declares none. */
function optionValues(field: DataFieldConfig): string[] {
  const { options } = field as {
    options?: Array<{ value: string; label: string } | string>;
  };
  return (options ?? []).map(option =>
    typeof option === "string" ? option : option.value
  );
}

/** Whether the field holds a list of its values. */
function hasMany(field: DataFieldConfig): boolean {
  return (field as { hasMany?: boolean }).hasMany === true;
}

/**
 * What `field` holds, by the same tests in the same order `generate:types`
 * always applied: the built-in types first, then a plugin type's own
 * expression, then what the plugin type stores.
 */
function shapeOf(field: DataFieldConfig): {
  field: DataFieldConfig;
  shape: FieldShape;
} {
  const of = (shape: FieldShape) => ({ field, shape });
  const list = (shape: FieldShape): FieldShape => ({ kind: "list", of: shape });

  if (isTextField(field)) {
    return of(hasMany(field) ? list({ kind: "string" }) : { kind: "string" });
  }
  if (
    isTextareaField(field) ||
    isRichTextField(field) ||
    isEmailField(field) ||
    isPasswordField(field) ||
    isCodeField(field) ||
    isIconField(field)
  ) {
    return of({ kind: "string" });
  }
  if (isNumberField(field)) {
    return of(hasMany(field) ? list({ kind: "number" }) : { kind: "number" });
  }
  if (isCheckboxField(field)) return of({ kind: "boolean" });
  if (isDateField(field)) return of({ kind: "string" });
  if (isSelectField(field)) {
    const values = optionValues(field);
    const one: FieldShape =
      values.length === 0 ? { kind: "string" } : { kind: "literals", values };
    return of(hasMany(field) ? list(one) : one);
  }
  if (isRadioField(field)) {
    const values = optionValues(field);
    return of(
      values.length === 0 ? { kind: "string" } : { kind: "literals", values }
    );
  }
  // Upload and relationship fields both point at another collection's rows.
  if (isUploadField(field) || isRelationshipField(field)) {
    const reference = field as {
      type?: string;
      relationTo?: string | string[];
      hasMany?: boolean;
      options?: unknown;
    };
    const relationTo =
      reference.relationTo ??
      relationshipTargetSlug(reference) ??
      (reference.type === "upload" ? "media" : undefined);
    const many = relationHoldsReferenceList(reference);
    if (!relationTo) {
      return of(many ? list({ kind: "string" }) : { kind: "string" });
    }
    return of({
      kind: "reference",
      targets: Array.isArray(relationTo) ? relationTo : [relationTo],
      many,
    });
  }
  if (isRepeaterField(field)) {
    const { fields } = field as { fields?: FieldConfig[] };
    if (!fields || fields.length === 0) return of(list({ kind: "unknown" }));
    return of({ kind: "rows", fields, rowId: !declaresOwnId(fields) });
  }
  if (isGroupField(field)) {
    const { fields } = field as { fields?: FieldConfig[] };
    if (!fields || fields.length === 0) return of({ kind: "record" });
    return of({ kind: "group", fields });
  }
  // A JSON column hands back whatever was stored, so it can't be narrowed.
  if (isJSONField(field)) return of({ kind: "unknown" });
  if (isChipsField(field)) return of(list({ kind: "string" }));
  if (isFieldGroupField(field)) {
    const named = field as { repeatable?: boolean };
    const { single, many } = extractFieldGroupReferences(field);
    const slugs =
      single !== undefined ? [single] : many !== undefined ? many : [];
    if (slugs.length === 0) return of({ kind: "unknown" });
    return of({
      kind: "fieldGroups",
      slugs,
      repeatable: named.repeatable === true,
    });
  }

  // Anything the built-ins did not claim. A plugin type may state its own
  // TypeScript expression; failing that, the registry still knows what it
  // stores, so it is shaped as that built-in scalar would be.
  const contributed = pluginTsType(field);
  if (contributed !== undefined) {
    return of({ kind: "contributed", tsType: contributed });
  }
  const storageType = pluginStorageFieldType(field);
  if (storageType !== undefined) {
    return shapeOf(asScalarStorageField(field, storageType));
  }
  return of({ kind: "unknown" });
}

/** `field` as a member, or null for a field without a name (it has no member). */
export function memberShapeOf(field: DataFieldConfig): MemberShape | null {
  if (!("name" in field) || !field.name) return null;
  const { field: decidedBy, shape } = shapeOf(field);
  return { name: field.name, field: decidedBy, shape };
}

/**
 * The members `fields` gives an object: the data fields it addresses, layout
 * fields looked through, in order, each with a name.
 */
export function memberShapesOf(fields: readonly FieldConfig[]): MemberShape[] {
  const members: MemberShape[] = [];
  for (const field of addressableFieldsOf(fields)) {
    if (!isDataField(field) && !isPluginDataField(field)) continue;
    const member = memberShapeOf(field);
    if (member) members.push(member);
  }
  return members;
}
