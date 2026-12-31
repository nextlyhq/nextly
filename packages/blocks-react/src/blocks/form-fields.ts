/**
 * A simple form's fields, read once from what is stored, for the two that
 * must agree on them: the Form block draws them, and the page builder's
 * receiver checks a post against them.
 *
 * Each field is read into the one shape every form is drawn from
 * ({@link FormFieldDrawing}), a provider's included, so the rules the
 * browser applies to a drawn control (required, an email, a link, a number,
 * the listed choices) are the rules the receiver checks: both read them from
 * the same description.
 *
 * **A field's sent name is written into it once** ({@link withSentNames}):
 * made from its label when the field is added ("Your email" is sent as
 * `your-email`) and kept from then on, so renaming, translating or moving
 * the field never changes the key its answers arrive under. A field stored
 * with none is sent under the name made from its label, and every name is
 * made unique within the form, so two fields never send under one name.
 *
 * @module blocks/form-fields
 */
import type { FormFieldDrawing } from "../context";

import { flag, oneOf, text } from "./props";

/** The control types a simple form's field may declare. */
export const FORM_FIELD_TYPES = [
  "text",
  "email",
  "tel",
  "number",
  "url",
  "date",
  "textarea",
  "select",
  "checkbox",
  "radio",
] as const;

/** One of the control types a simple form's field may declare. */
export type FormFieldType = (typeof FORM_FIELD_TYPES)[number];

/** The types whose field is a choice from a list of options. */
export const FORM_CHOICE_TYPES: readonly FormFieldType[] = ["select", "radio"];

/** One field of a simple form, as stored. */
export interface FormFieldSpec {
  /** The visible label. */
  label?: string;
  /**
   * The name the value is sent under, written when the field is added and
   * kept when its label changes; made from the label while none is stored.
   */
  name?: string;
  /** Which control is drawn. */
  type?: FormFieldType;
  /** Whether an empty answer is refused. */
  required?: boolean;
  /** A Dropdown's or Choice's options, one per entry. */
  options?: string[];
}

/** One field as the form draws it and its receiver checks it: every default applied. */
export interface FormField {
  /** The name the value is sent under: unique within the form. */
  readonly name: string;
  /** What the label says. */
  readonly label: string;
  /** Which control is drawn. */
  readonly type: FormFieldType;
  /** Whether an empty answer is refused. */
  readonly required: boolean;
  /** A Dropdown's or Choice's options; empty for any other type. */
  readonly options: readonly string[];
}

/**
 * How many fields are read from one stored array.
 *
 * A stored array has no length of its own, so `fields` arrives at whatever
 * length was written, and past the renderer's inspection budget the
 * normalizer refuses the WHOLE output and the block becomes a placeholder:
 * an accidentally long form would lose every field rather than the ones past
 * the end. Well above any form a person fills in, and well below the budget.
 */
export const MAX_FIELDS = 100;

/** How many options one field reads, for the same reason as {@link MAX_FIELDS}. */
const MAX_OPTIONS = 100;

/** The longest sent name: past it a name is cut, then made unique. */
const MAX_NAME_LENGTH = 64;

/** Whether a stored array member is shaped like a field at all. */
function isFieldSpec(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The name a label is sent under: lower case, its letters and digits kept
 * and everything between them one `-`, so "Your email" is `your-email` and
 * "Café & menu" is `cafe-menu`. `field` for a label with no letter or digit.
 */
export function sentNameOf(label: string): string {
  const name = label
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/^-+|-+$/g, "");
  return name === "" ? "field" : name;
}

/**
 * Whether the receiver keeps `name` for itself: every name starting with `_`
 * (`_form`, `_hp`), so a field sent under one would be read as the
 * receiver's own and its answer lost, or read as the spam trap.
 */
export function receiverKeepsName(name: string): boolean {
  return name.startsWith("_");
}

/**
 * A name made unique by its number, as {@link uniqueName} writes it: a name
 * of at most {@link MAX_NAME_LENGTH} characters, then "-2" up to the most
 * fields a form reads. Read whole, so a name written back from
 * {@link formFields} (a long one among them) is read as it was sent.
 */
function isNumberedName(name: string): boolean {
  const numbered = /^(.+)-(\d{1,3})$/.exec(name);
  if (numbered === null) return false;
  const [, base = "", count = ""] = numbered;
  const n = Number(count);
  return base.length <= MAX_NAME_LENGTH && n >= 2 && n <= MAX_FIELDS;
}

/**
 * A stored name as it may be sent, or `""` where it cannot be: a name the
 * receiver keeps is made from the label instead. Past the longest name it is
 * cut, unless it is a name made unique by its number.
 */
function storedName(value: unknown): string {
  const whole = text(value).trim();
  const name = isNumberedName(whole) ? whole : whole.slice(0, MAX_NAME_LENGTH);
  return receiverKeepsName(name) ? "" : name;
}

/** `name`, or the first of `name-2`, `name-3`… that `taken` does not hold. */
function uniqueName(name: string, taken: Set<string>): string {
  let unique = name;
  for (let n = 2; taken.has(unique); n += 1) unique = `${name}-${n}`;
  taken.add(unique);
  return unique;
}

/** A field's options: its non-empty, distinct entries, at most {@link MAX_OPTIONS}. */
function optionsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const options: string[] = [];
  for (const raw of value.slice(0, MAX_OPTIONS)) {
    const option = text(raw).trim();
    if (option !== "" && !options.includes(option)) options.push(option);
  }
  return options;
}

/**
 * The fields a simple form's stored props describe, each with its defaults
 * applied: at most {@link MAX_FIELDS}, a member that is no field read as an
 * empty one, an unknown type as text, a missing name made from the label,
 * every name unique, a missing label as the name, and options only for a
 * Dropdown or a Choice.
 *
 * One reading for the two that must agree on it: the block draws these
 * fields, and the page builder's receiver checks a post against them. Two
 * copies of the defaults would let a field drawn under one name be checked
 * under another.
 */
export function formFields(props: { readonly fields?: unknown }): FormField[] {
  // A stored array can hold anything: a migration, a hand edit, or an older
  // version of this block can all leave a member that is not a field. Sliced
  // BEFORE the walk so an oversized array is never read in full.
  const stored: unknown = props.fields;
  const fields = Array.isArray(stored) ? stored.slice(0, MAX_FIELDS) : [];
  const taken = new Set<string>();
  return fields.map((raw: unknown) => {
    const field = isFieldSpec(raw) ? raw : {};
    const labelled = text(field.label).trim();
    const written = storedName(field.name);
    const name = uniqueName(
      written === "" ? sentNameOf(labelled) : written,
      taken
    );
    const type = oneOf(field.type, FORM_FIELD_TYPES, "text");
    return {
      name,
      // A label with no text announces nothing, so the sent name stands in.
      // It is a worse label than one an author wrote and a far better one
      // than silence.
      label: labelled === "" ? name : labelled,
      type,
      required: flag(field.required),
      options: FORM_CHOICE_TYPES.includes(type) ? optionsOf(field.options) : [],
    };
  });
}

/**
 * A stored `fields` list with each field's sent name written into it: the
 * name {@link formFields} sends it under now, made from its label where no
 * usable name was stored.
 *
 * A field's name is its identity. Made from the label on every read, it
 * changed whenever the label was renamed or translated, and two fields of
 * one label swapped names when moved, so answers arrived under new keys.
 * Written once, the name stays whatever later happens to the label or the
 * order. Members that are no field, and those past {@link MAX_FIELDS}, are
 * left as they are; the list itself is returned where nothing changes.
 */
export function withSentNames(stored: unknown): unknown {
  if (!Array.isArray(stored)) return stored;
  const sent = formFields({ fields: stored });
  let changed = false;
  const next: unknown[] = stored.map((raw: unknown, index) => {
    const field = sent[index];
    if (field === undefined || !isFieldSpec(raw) || raw.name === field.name) {
      return raw;
    }
    changed = true;
    return { ...raw, name: field.name };
  });
  return changed ? next : stored;
}

/**
 * A simple form's fields as every form is drawn and checked: the one
 * description its controls are drawn from and the receiver checks a post
 * against. A Dropdown or Choice offers exactly its options, each sent as
 * its own words.
 */
export function formFieldDrawings(props: {
  readonly fields?: unknown;
}): FormFieldDrawing[] {
  return formFields(props).map(field => ({
    name: field.name,
    label: field.label,
    kind: field.type,
    required: field.required,
    ...(FORM_CHOICE_TYPES.includes(field.type)
      ? {
          options: field.options.map(option => ({
            value: option,
            label: option,
          })),
        }
      : {}),
  }));
}
