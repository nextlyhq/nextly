/**
 * Which fields "Restore…" lists, and how each is offered.
 *
 * Every field the version holds differently from the editor is listed and
 * chosen. A field the person may not read (the server withheld it), may read
 * but not change, or that is no longer in the content type is listed unchosen
 * and disabled, with its reason, and a hidden field's value is never carried.
 * A field with an unsaved edit is marked, since restoring it replaces that
 * edit. On a translated document each shared field is named as changing every
 * language.
 *
 * @module components/features/versions/restore-plan
 */

import type { FieldConfig } from "nextly/config";

import {
  holdsTranslatedText,
  namesNoneOfItsTexts,
} from "@admin/components/features/entries/container-text";
import { fieldLabel } from "@admin/lib/field-label";

import { sameFieldValue } from "./same-form-value";
import {
  formFieldsWithin,
  snapshotToFormValues,
  type NamedField,
} from "./snapshot-to-form-values";
import type { VersionChanges } from "./version-changes";

/** Why a field is listed but cannot be restored. */
export type RestoreRowDisabled =
  | "hidden"
  | "read-only"
  | "removed"
  | "no-language"
  | "no-texts"
  | "other-language";

/** One field the version holds differently from the editor. */
export interface RestoreRow {
  name: string;
  /** The field's name as the editor shows it: its label, else its key made readable. */
  label: string;
  /**
   * The named containers the editor lays the field out in, outermost first,
   * so the list names it as the form places it ("Search result › Meta title").
   */
  place?: readonly string[];
  /** Chosen for the restore; a disabled field never is. */
  chosen: boolean;
  disabled?: RestoreRowDisabled;
  /** The reason a disabled field cannot be restored, as the person reads it. */
  reason?: string;
  /** Whether restoring it replaces an unsaved edit in the editor. */
  replacesUnsaved: boolean;
  /** Whether it is a shared field of a translated document: every language. */
  shared: boolean;
  /** The version's value; absent for a field whose value never reaches here. */
  value?: unknown;
}

export interface RestorePlanInput {
  /** The content type's fields as they are now. */
  fields: FieldConfig[];
  /** The version's values, as the server returned them to this person. */
  snapshot: Record<string, unknown>;
  /** The editor's values now. */
  current: Record<string, unknown>;
  /** The fields with unsaved edits. */
  dirty: ReadonlySet<string>;
  /** The fields the server withheld from this person. */
  withheld: readonly string[];
  /** Whether this person may change a field. */
  canEdit: (name: string) => boolean;
  /** The translated fields, where the document is translated. */
  translatable?: ReadonlySet<string>;
  /** The fields the comparison names as no longer in the content type. */
  removed?: ReadonlySet<string>;
  /**
   * The language the version holds: null for one that holds none. On a
   * translated document such a version's translated values belong to no
   * language, so only its shared fields are restored, as the server's own
   * restore of it does.
   */
  versionLocale?: string | null;
  /**
   * The language the editor writes. A version of another language is restored
   * here only for its shared fields (a translation page hands one over), as
   * its translated values belong to that language.
   */
  editorLocale?: string;
}

/** The reasons R-8 gives the person, as they read them. */
const REASONS: Record<RestoreRowDisabled, string> = {
  hidden: "Hidden: you can't see this field in this version",
  "read-only": "You can't edit this field",
  removed: "No longer in this content type",
  "no-language": "This version holds no language for this field",
  "no-texts": "This version doesn't hold this field's texts",
  "other-language": "Restored on its language's translation page",
};

export function restorePlan(input: RestorePlanInput): RestoreRow[] {
  const withheld = new Set(input.withheld.map(path => path.split(".")[0]));
  const versionValues = snapshotToFormValues(input.fields, input.snapshot);
  const laidOut = formFieldsWithin(input.fields);
  const formFields = laidOut.map(entry => entry.field);
  const rows: RestoreRow[] = [];

  for (const { field, within } of laidOut) {
    const row = rowFor(field, within, input, withheld, versionValues);
    if (!row) continue;
    const place = placeOf(within);
    rows.push(place.length > 0 ? { ...row, place } : row);
  }

  // A field the version holds that the content type no longer has, as the
  // comparison names it: a key the snapshot carries that is not a field may
  // just as well be a column the system keeps, which no one restores.
  const known = new Set(formFields.map(field => field.name));
  for (const key of input.removed ?? []) {
    if (known.has(key) || !Object.hasOwn(input.snapshot, key)) continue;
    rows.push({
      name: key,
      // Named as the comparison names a field gone from the content type:
      // its key made readable, since no label survives it.
      label: fieldLabel({ name: key }),
      replacesUnsaved: false,
      shared: false,
      ...disabledAs("removed"),
    });
  }
  return rows;
}

/**
 * How one field of the form is offered, or undefined where the version holds
 * it as the editor does, or does not hold it at all.
 */
function rowFor(
  field: NamedField,
  within: readonly FieldConfig[],
  input: RestorePlanInput,
  withheld: ReadonlySet<string>,
  versionValues: Record<string, unknown>
): RestoreRow | undefined {
  const name = field.name;
  const base = {
    name,
    label: labelOf(field),
    replacesUnsaved: input.dirty.has(name),
    shared: input.translatable ? !input.translatable.has(name) : false,
  };
  // Hidden from this person: whether it changed cannot be told, and its
  // value never reaches the editor.
  if (withheld.has(name)) return { ...base, ...disabledAs("hidden") };
  // A field the version does not hold is not the version's to restore.
  if (!Object.hasOwn(input.snapshot, name)) return undefined;
  // A value the version cleared stays cleared: the form reads an empty
  // stored value as no value, and an undefined one would be dropped by
  // the save rather than clear the field.
  const value = Object.hasOwn(versionValues, name)
    ? versionValues[name]
    : storedEmpty(input.snapshot[name]);
  // Compared as the field holds its values: a JSON field's empty values
  // apart, a relationship by the ids it names.
  if (sameFieldValue(field.type, value, input.current[name])) return undefined;
  const notThisLanguage = languageHeldBack(field, within, input);
  if (notThisLanguage) return { ...base, ...disabledAs(notThisLanguage) };
  // A field the person may read but not change now keeps the version's value:
  // what stops the change (another editor holding the document, a condition)
  // can clear while the version is on screen, and the field is offered then.
  return input.canEdit(name)
    ? { ...base, chosen: true, value }
    : { ...base, ...disabledAs("read-only"), value };
}

/**
 * Why a translated value is not the language's being edited, or undefined
 * where it is (or the field is shared).
 */
function languageHeldBack(
  field: NamedField,
  within: readonly FieldConfig[],
  input: RestorePlanInput
): "no-language" | "no-texts" | "other-language" | undefined {
  const name = field.name;
  // A version that holds no language: a translated value of its belongs to
  // no language, so it is never put into the language being edited.
  if (input.versionLocale === null && input.translatable?.has(name) === true) {
    return "no-language";
  }
  // Nor does it hold the texts inside a container it records without them. A
  // field that is itself empty in the version is offered as empty.
  if (
    input.versionLocale === null &&
    (input.snapshot[name] ?? null) !== null &&
    namesNoneOfItsTexts({ [name]: input.snapshot[name] }, [
      asTheWalkerReads(field, within),
    ])
  ) {
    return "no-texts";
  }
  // Another language's version: a translated value of its belongs to that
  // language, never to the one this editor writes. A container is shared by
  // its name, yet the text inside it is translated row by row, so restoring
  // it whole would put that language's text into this editor; it is held
  // back with the fields it holds translated.
  const other =
    typeof input.versionLocale === "string" &&
    input.editorLocale !== undefined &&
    input.versionLocale !== input.editorLocale &&
    (input.translatable?.has(name) === true ||
      holdsTranslatedText(
        asTheWalkerReads(field, within),
        input.translatable !== undefined
      ));
  return other ? "other-language" : undefined;
}

/**
 * The field, as the translated-text walker may read it: under the unnamed
 * groups that lay it out, as they really declare themselves — one saying it
 * is not translated shares what it lays out — with a repeater's row `id`
 * left out, which is the key storage files each row's translations under,
 * never text. An ordinary field named `id` stays.
 */
function asTheWalkerReads(
  field: NamedField,
  within: readonly FieldConfig[]
): Parameters<typeof holdsTranslatedText>[0] {
  const under = within.reduceRight<FieldConfig>(
    (inner, wrapper) => ({ ...asGroupForTheWalk(wrapper), fields: [inner] }),
    field
  );
  return { type: "group", fields: [withoutRowIdentity(under)] };
}

/**
 * The wrapper as the walker reads it: a layout row is a wrapper, not a value
 * level, and is read through as the group its children stand in for — left
 * as a row, the text beneath it is never examined.
 */
function asGroupForTheWalk(wrapper: FieldConfig): FieldConfig {
  if (!isNamedField(wrapper) && (wrapper as { type: string }).type === "row") {
    return { ...wrapper, type: "group" };
  }
  return wrapper;
}

/**
 * A repeater's child with the row `id` left out through the unnamed
 * wrappers that lay it out: a named child that is one is the row key, and
 * one under an unnamed wrapper is the same key, so moving it under a row
 * must not make the repeater's shared fields read as translated text. A
 * named wrapper is left alone: an `id` inside it is its own field.
 */
function withoutRowKey(field: FieldConfig): FieldConfig {
  if (isNamedField(field)) return field;
  const own = field as { fields?: unknown };
  if (!Array.isArray(own.fields)) return field;
  return {
    ...field,
    fields: (own.fields as unknown[])
      .filter(child => !isNamedField(child) || child.name !== "id")
      .map(child => withoutRowKey(asGroupForTheWalk(child as FieldConfig))),
  };
}

/** `field` with every repeater's row `id` left out, down the tree. */
function withoutRowIdentity(field: FieldConfig): FieldConfig {
  const own = field as {
    fields?: unknown;
    componentFields?: unknown;
    componentSchemas?: unknown;
    type: string;
  };
  if (own.type === "repeater" && Array.isArray(own.fields)) {
    const kept = (own.fields as unknown[])
      .filter(child => !isNamedField(child) || child.name !== "id")
      .map(child =>
        withoutRowIdentity(
          withoutRowKey(asGroupForTheWalk(child as FieldConfig))
        )
      );
    return { ...field, fields: kept } as FieldConfig;
  }
  if (Array.isArray(own.fields)) {
    const kept = (own.fields as unknown[]).map(child =>
      withoutRowIdentity(asGroupForTheWalk(child as FieldConfig))
    );
    return { ...field, fields: kept } as FieldConfig;
  }
  if (Array.isArray(own.componentFields)) {
    const kept = (own.componentFields as unknown[]).map(child =>
      withoutRowIdentity(asGroupForTheWalk(child as FieldConfig))
    );
    return { ...field, componentFields: kept } as unknown as FieldConfig;
  }
  if (isRecord(own.componentSchemas)) {
    const schemas = Object.fromEntries(
      Object.entries(own.componentSchemas).map(([type, schema]) => {
        if (!isRecord(schema) || !Array.isArray(schema.fields)) {
          return [type, schema];
        }
        return [
          type,
          {
            ...schema,
            fields: (schema.fields as unknown[]).map(child =>
              withoutRowIdentity(asGroupForTheWalk(child as FieldConfig))
            ),
          },
        ];
      })
    );
    return { ...field, componentSchemas: schemas } as unknown as FieldConfig;
  }
  return field;
}

/** An unnamed record wrapper around unknown data. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether an unknown child is a named field, by the form's own walk's rule: a
 * name counts only as a non-empty string, so a wrapper named `""` is a layout
 * wrapper like one with no name.
 */
function isNamedField(child: unknown): child is { name: string } {
  return (
    typeof child === "object" &&
    child !== null &&
    "name" in child &&
    typeof child.name === "string" &&
    child.name.length > 0
  );
}

/** An empty value as the version stored it: its own "" or [], else null. */
function storedEmpty(stored: unknown): unknown {
  if (stored === "" || (Array.isArray(stored) && stored.length === 0)) {
    return stored;
  }
  return null;
}

function disabledAs(disabled: RestoreRowDisabled): {
  chosen: false;
  disabled: RestoreRowDisabled;
  reason: string;
} {
  return { chosen: false, disabled, reason: restoreRowReason(disabled) };
}

/** Why a field cannot be restored, as the person reads it. */
export function restoreRowReason(disabled: RestoreRowDisabled): string {
  return REASONS[disabled];
}

/**
 * A field's name as the editor shows it, by the editor's own rule: its label,
 * else its key made readable. The key itself ("metaTitle") is what the person
 * never sees in the form.
 */
function labelOf(field: NamedField): string {
  const label = (field as { label?: unknown }).label;
  return fieldLabel({
    name: field.name,
    ...(typeof label === "string" ? { label } : {}),
  });
}

/**
 * The containers a field is laid out in, by their labels, outermost first.
 * One nobody labelled draws no heading in the form, so it adds no step.
 */
export function placeOf(within: readonly FieldConfig[]): string[] {
  return within.flatMap(container => {
    const label = (container as { label?: unknown }).label;
    return typeof label === "string" && label.trim() !== ""
      ? [label.trim()]
      : [];
  });
}

/**
 * Whether a version can be restored into this editor: one of the language
 * being edited, or one that holds no language. Another language's version
 * would put its translated values into this language's fields, so it is
 * restored from that language's editor instead.
 */
export function restoresInEditor(
  versionLocale: string | null | undefined,
  editorLocale: string | undefined
): boolean {
  return !versionLocale || !editorLocale || versionLocale === editorLocale;
}

/**
 * The fields a comparison names as no longer in the content type: the server
 * tells them apart from the columns it keeps, which are named "system".
 */
export function removedFieldsOf(
  changes: VersionChanges | null
): ReadonlySet<string> {
  const removed = new Set<string>();
  for (const [name, node] of changes?.byField ?? []) {
    if (node.kind === "unknown" && node.reason === "removed") removed.add(name);
  }
  return removed;
}
