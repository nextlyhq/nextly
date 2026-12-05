/**
 * The text inside a document's repeaters, groups and components, as its
 * translation page writes it: each text of each row the language is given, and
 * a save that changes that text and nothing around it.
 *
 * Such a container has one structure in every language: the rows, their order
 * and their shared values. So the rows are read off the value being written,
 * never added, removed or moved here, and a row is the same row in another
 * language by its id, wherever it stands there.
 *
 * Which fields are text, and which row is which, are read by the two answers
 * the editor and storage read them by (`container-text`).
 *
 * @module components/features/translations/page/nested-text
 */

import type { FieldConfig } from "nextly/config";
import {
  isFieldGroupFieldType,
  readFieldGroupType,
} from "nextly/field-group-type";

import {
  holdsTranslatedText,
  sourceValueAt,
} from "@admin/components/features/entries/container-text";
import { fieldAdminGates } from "@admin/components/features/entries/fields/field-admin-gates";
import { isFieldTranslated } from "@admin/components/features/entries/translation-meta";
import { sameFieldValue } from "@admin/components/features/versions/same-form-value";
import { fieldLabel } from "@admin/lib/field-label";
import {
  getDefaultValues,
  storedValueOf,
} from "@admin/lib/form/default-values";

import type { TranslationField } from "./translation-fields";
import {
  PROVENANCE_KEY,
  type ProvenanceClaim,
  type TextClaim,
} from "./translation-save";

/** One text inside a container: the form's path to it, and what it is called. */
export interface NestedText {
  /** Its path in the form, such as `slides.1.caption`. */
  path: string;
  /** The path of the row or group it sits in, which its condition reads beside. */
  basePath: string;
  field: FieldConfig;
  /** What it is called where it stands alone: "Slide 2, Caption". */
  label: string;
}

/**
 * One level of a container: the container itself, a row, or a group that only
 * lays fields out, with the texts in it and the levels inside.
 */
export interface TextLevel {
  /** Names the level among its siblings. */
  key: string;
  /** What it is called; absent for a group that only lays fields out. */
  label: string | undefined;
  /** The container the level is of, whose own gates apply; absent for a row. */
  field: FieldConfig | undefined;
  /** The path its condition reads beside. */
  basePath: string;
  texts: NestedText[];
  levels: TextLevel[];
}

/** What is read of a container or a component beyond its declaration's union. */
interface ContainerShape {
  type: string;
  name?: string;
  label?: unknown;
  labels?: { singular?: unknown };
  localized?: boolean;
  repeatable?: boolean;
  fields?: FieldConfig[];
  componentFields?: FieldConfig[];
  componentSchemas?: Record<string, { fields?: FieldConfig[] } | undefined>;
}

/**
 * Field types whose text is written in an editor of its own. The walk leaves
 * them to that editor wherever they stand, as the top of the document does.
 */
export const OWN_EDITOR_TYPES: ReadonlySet<string> = new Set(["blocks"]);

const shapeOf = (field: FieldConfig): ContainerShape =>
  field as unknown as ContainerShape;

type Row = Readonly<Record<string, unknown>>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a field holds translated text: its own, or inside it. Asked as a
 * group holding it alone, which is how a field inside a container is asked.
 */
export function holdsText(field: FieldConfig): boolean {
  return holdsTranslatedText({ type: "group", fields: [field] }, true);
}

function labelOf(field: FieldConfig): string {
  const { name, label } = shapeOf(field);
  return fieldLabel({
    name,
    label: typeof label === "string" ? label : undefined,
  });
}

/** What one row of a list is called: "Slide 2". */
function rowLabel(field: FieldConfig, index: number): string {
  const singular = shapeOf(field).labels?.singular;
  const one =
    typeof singular === "string" && singular.trim() !== ""
      ? singular
      : labelOf(field);
  return `${one} ${index + 1}`;
}

/** The fields of the component an instance is. */
function instanceFields(field: ContainerShape, instance: Row): FieldConfig[] {
  if (field.componentFields) return field.componentFields;
  const type = readFieldGroupType(instance);
  return (
    (type === undefined ? undefined : field.componentSchemas?.[type])?.fields ??
    []
  );
}

/** The fields one row, instance or group value holds. */
function fieldsIn(field: FieldConfig, value: Row): FieldConfig[] {
  const shape = shapeOf(field);
  return isFieldGroupFieldType(shape.type)
    ? instanceFields(shape, value)
    : (shape.fields ?? []);
}

/** What every level is read with. */
interface Reading {
  /** The container's value, under its name, which rows are known by. */
  root: Row;
  /** The names of what is around, outermost first, for a text's own label. */
  around: readonly string[];
  /** Whether the value is a row of a list, which its `id` tells apart. */
  inList: boolean;
}

/** One level being read. */
type Contents = Pick<TextLevel, "texts" | "levels">;

/**
 * A group with no name, whose fields are laid out at the level it stands in,
 * under its own condition.
 */
function addLayout(
  into: Contents,
  field: FieldConfig,
  key: string,
  value: Row,
  basePath: string,
  reading: Reading
): void {
  const fields = shapeOf(field).fields ?? [];
  const inside = contentsOf(fields, value, basePath, reading);
  if (isEmptyLevel(inside)) return;
  into.levels.push({ key, label: undefined, field, basePath, ...inside });
}

/** One named field of a level: its text, or the container it is. */
function addNamed(
  into: Contents,
  field: FieldConfig,
  name: string,
  value: Row,
  basePath: string,
  reading: Reading
): void {
  // What tells a row from the others is the same in every language, though its
  // repeater declares it as a field of its own.
  if (reading.inList && name === "id") return;
  // A value the reader may not see is not in the row at all.
  if (!Object.hasOwn(value, name)) return;
  const path = `${basePath}.${name}`;
  if (isContainer(shapeOf(field))) {
    const level = levelOf(field, value[name], path, basePath, reading);
    if (level !== undefined) into.levels.push(level);
    return;
  }
  into.texts.push({
    path,
    basePath,
    field,
    label: [...reading.around, labelOf(field)].join(", "),
  });
}

/** The texts and levels of one row, instance or group. */
function contentsOf(
  fields: readonly FieldConfig[],
  value: Row,
  basePath: string,
  reading: Reading
): Contents {
  const contents: Contents = { texts: [], levels: [] };
  fields.forEach((field, index) => {
    if (fieldAdminGates(field).hidden || !holdsText(field)) return;
    // A field whose text is written in an editor of its own is named for it,
    // wherever it stands — inside a container as at the top — and is no text
    // of this page's to draw or to send.
    const { type } = shapeOf(field);
    if (typeof type === "string" && OWN_EDITOR_TYPES.has(type)) return;
    const { name } = shapeOf(field);
    if (name) addNamed(contents, field, name, value, basePath, reading);
    else {
      const key = `layout-${index}`;
      addLayout(contents, field, key, value, basePath, reading);
    }
  });
  return contents;
}

function isContainer({ type }: ContainerShape): boolean {
  return type === "repeater" || type === "group" || isFieldGroupFieldType(type);
}

function isEmptyLevel({
  texts,
  levels,
}: Pick<TextLevel, "texts" | "levels">): boolean {
  return texts.length === 0 && levels.length === 0;
}

/** One container at `path`, or undefined where it holds no text to write. */
function levelOf(
  field: FieldConfig,
  value: unknown,
  path: string,
  basePath: string,
  reading: Reading
): TextLevel | undefined {
  const label = labelOf(field);
  const level = (inside: Pick<TextLevel, "texts" | "levels">) =>
    isEmptyLevel(inside)
      ? undefined
      : { key: path, label, field, basePath, ...inside };
  if (Array.isArray(value)) {
    return level({ texts: [], levels: rowsOf(field, value, path, reading) });
  }
  if (!isRow(value)) return undefined;
  return level(
    contentsOf(fieldsIn(field, value), value, path, {
      ...reading,
      around: [...reading.around, label],
      inList: false,
    })
  );
}

/** The rows of a list that hold text to write. */
function rowsOf(
  field: FieldConfig,
  rows: readonly unknown[],
  path: string,
  reading: Reading
): TextLevel[] {
  return rows.flatMap((row, index) => {
    const rowPath = `${path}.${index}`;
    // A row no id tells from the others keeps its text shared by every
    // language, so it has none of this language's to write.
    const known =
      sourceValueAt(reading.root, reading.root, rowPath) !== undefined;
    if (!isRow(row) || !known) return [];
    const label = rowLabel(field, index);
    const inside = contentsOf(fieldsIn(field, row), row, rowPath, {
      ...reading,
      around: [...reading.around, label],
      inList: true,
    });
    if (isEmptyLevel(inside)) return [];
    return [
      {
        key: rowPath,
        label,
        field: undefined,
        basePath: rowPath,
        ...inside,
      },
    ];
  });
}

/**
 * A group nothing was ever written in: its texts, empty. Nothing every language
 * shares is in it, so writing a text there writes no default beside it.
 */
function emptyGroup(field: FieldConfig): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  for (const child of shapeOf(field).fields ?? []) {
    if (!holdsText(child)) continue;
    const { name, type } = shapeOf(child);
    if (type === "group") {
      const inside = emptyGroup(child);
      if (name) value[name] = inside;
      else Object.assign(value, inside);
    } else if (name && !isContainer(shapeOf(child))) {
      value[name] = null;
    }
  }
  return value;
}

/**
 * A container's value as the form holds it: the one instance of a component
 * that holds one, which a read may answer as a list of one. Nothing stays
 * nothing but for a group, whose texts can be written all the same.
 */
export function heldValue(field: FieldConfig, value: unknown): unknown {
  const { name, type } = shapeOf(field);
  if (!name) return null;
  if (value === null || value === undefined) {
    return type === "group" ? emptyGroup(field) : null;
  }
  return getDefaultValues([field], { [name]: value })[name];
}

/**
 * A document's values as the form starts from them. A group nothing was written
 * in holds its texts, empty, where the form's own start would hold the defaults
 * declared inside it.
 */
export function formValues(
  fields: FieldConfig[],
  containers: readonly TranslationField[],
  document: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const values = getDefaultValues(fields, document);
  for (const { name, field } of containers) {
    const stored = storedValueOf(document, name);
    if (stored !== null && stored !== undefined) continue;
    if (shapeOf(field).type === "group")
      values[name] = heldValue(field, stored);
  }
  return values;
}

/** The text inside a container's `value`, or undefined where it holds none. */
export function textLevel(
  { field, name }: TranslationField,
  value: unknown
): TextLevel | undefined {
  return levelOf(field, value, name, "", {
    root: { [name]: value },
    around: [],
    inList: false,
  });
}

/** Every text of a level, in the order it is drawn. */
export function textsIn(level: TextLevel | undefined): NestedText[] {
  if (level === undefined) return [];
  return [...level.texts, ...level.levels.flatMap(textsIn)];
}

/** `value` with `written` at `path`, every object on the way copied. */
function withValueAt(
  value: unknown,
  [step, ...rest]: readonly string[],
  written: unknown
): unknown {
  if (step === undefined) return written;
  if (Array.isArray(value)) {
    return value.map((row: unknown, index) =>
      String(index) === step ? withValueAt(row, rest, written) : row
    );
  }
  return isRow(value)
    ? { ...value, [step]: withValueAt(value[step], rest, written) }
    : value;
}

/** A container's value with its text written. */
export interface WrittenContainer {
  value: unknown;
  /** The texts that differ from `base`. */
  changed: NestedText[];
  /** Those of them that hold something. */
  wrote: NestedText[];
}

/**
 * `base`, a container's value, with each text the form `shown` holds differently
 * written into it, the row known by its id: the rows, their order and their
 * shared values are `base`'s. An emptied text is written as no value, as a
 * field of its own is.
 */
export function writtenContainer(
  container: TranslationField,
  base: unknown,
  shown: Readonly<Record<string, unknown>>
): WrittenContainer {
  const { name } = container;
  const root = { [name]: base };
  let value = base;
  const wrote: NestedText[] = [];
  const changed = textsIn(textLevel(container, base)).filter(text => {
    const now = sourceValueAt(shown, root, text.path);
    const was = sourceValueAt(root, root, text.path);
    // Absent is a row the form does not hold, not one it emptied.
    if (now === undefined) return false;
    const type: string = text.field.type;
    if (sameFieldValue(type, now, was)) return false;
    const stored = now === "" ? null : now;
    value = withValueAt(value, text.path.split(".").slice(1), stored);
    if (isFieldTranslated(stored)) wrote.push(text);
    return true;
  });
  return { value, changed, wrote };
}

/** What saving the containers sends. */
export interface NestedPayload {
  values: Record<string, unknown>;
  claims: Record<string, ProvenanceClaim>;
}

/**
 * What is claimed of the texts written in a container: each by its own name.
 * Where none of its texts has one, the container is claimed as original, and
 * only where none of its text had a source to be made from, since the claim
 * then speaks for the whole of it.
 */
function containerClaims(
  container: TranslationField,
  base: unknown,
  wrote: readonly NestedText[],
  claimOf: (path: string) => TextClaim
): Record<string, ProvenanceClaim> {
  const all = textsIn(textLevel(container, base)).map(text =>
    claimOf(text.path)
  );
  if (all.every(({ name }) => name === undefined)) {
    const original = all.every(({ claim }) => claim?.origin === "original");
    return wrote.length > 0 && original
      ? { [container.name]: { origin: "original" } }
      : {};
  }
  const claims: Record<string, ProvenanceClaim> = {};
  for (const { path } of wrote) {
    const { name, claim } = claimOf(path);
    if (name !== undefined && claim !== undefined) claims[name] = claim;
  }
  return claims;
}

/**
 * The containers whose text changed, each whole, since a container is written
 * whole: `startedFrom`'s with its changed text, and what is claimed of it.
 */
export function nestedPayload(
  containers: readonly TranslationField[],
  shown: Readonly<Record<string, unknown>>,
  startedFrom: Readonly<Record<string, unknown>>,
  claimOf: (path: string) => TextClaim
): NestedPayload {
  const payload: NestedPayload = { values: {}, claims: {} };
  for (const container of containers) {
    const base = startedFrom[container.name];
    const written = writtenContainer(container, base, shown);
    if (written.changed.length === 0) continue;
    payload.values[container.name] = written.value;
    Object.assign(
      payload.claims,
      containerClaims(container, base, written.wrote, claimOf)
    );
  }
  return payload;
}

/** What a claim names the texts by that `held`, a container as it stands now, lacks. */
function namesGone(
  container: TranslationField,
  held: unknown,
  shown: Readonly<Record<string, unknown>>,
  claimOf: (path: string) => TextClaim
): string[] {
  const now = { [container.name]: held };
  return textsIn(textLevel(container, shown[container.name]))
    .filter(({ path }) => sourceValueAt(now, shown, path) === undefined)
    .flatMap(({ path }) => claimOf(path).name ?? []);
}

/** `values` without its claims under `names`. */
function withoutClaims(
  values: Readonly<Record<string, unknown>>,
  names: readonly string[]
): Record<string, unknown> {
  const { [PROVENANCE_KEY]: claims, ...rest } = values;
  if (!isRow(claims)) return rest;
  const kept = Object.entries(claims).filter(([name]) => !names.includes(name));
  return kept.length === 0
    ? rest
    : { ...rest, [PROVENANCE_KEY]: Object.fromEntries(kept) };
}

/**
 * `values`, what a refused save sent, with the text of each container `shown`
 * holds written into that container as it stands now (`current`), so a row
 * someone added or moved since stays. A container gone since is left out: there
 * is nothing left to write its text on. Nothing is claimed of a text that is
 * gone.
 */
export function ontoCurrent(
  containers: readonly TranslationField[],
  values: Readonly<Record<string, unknown>>,
  shown: Readonly<Record<string, unknown>>,
  current: Readonly<Record<string, unknown>>,
  claimOf: (path: string) => TextClaim
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...values };
  const gone: string[] = [];
  for (const container of containers) {
    const { name, field } = container;
    if (!Object.hasOwn(out, name)) continue;
    const held = heldValue(field, current[name]);
    gone.push(...namesGone(container, held, shown, claimOf));
    if (held === null) {
      delete out[name];
      gone.push(name);
    } else {
      out[name] = writtenContainer(container, held, shown).value;
    }
  }
  return withoutClaims(out, gone);
}

/** One text's value in each language the reader may read the container in. */
export function textPerLanguage(
  container: TranslationField,
  path: string,
  perLanguage: Readonly<Record<string, unknown>>,
  shown: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const { name, field } = container;
  return Object.fromEntries(
    Object.entries(perLanguage).map(([code, value]) => [
      code,
      sourceValueAt({ [name]: heldValue(field, value) }, shown, path),
    ])
  );
}
