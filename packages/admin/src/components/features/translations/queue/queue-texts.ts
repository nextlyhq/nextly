/**
 * Where a queue item's text stands in its document, as the translation page
 * draws it: a field written one value per language, or a text inside a group,
 * a repeater row or a component. And the field's note, which the queue says in
 * its column rather than under the control.
 *
 * Pure, over the page's own reading of the document (its field set, its form's
 * rows and the server's units), so the queue finds a text where the page would.
 *
 * @module components/features/translations/queue/queue-texts
 */

import type { FieldConfig } from "nextly/config";

import type {
  NestedText,
  TextLevel,
} from "@admin/components/features/translations/page/nested-text";
import { textsIn } from "@admin/components/features/translations/page/nested-text";
import type {
  TranslationField,
  TranslationFieldSet,
} from "@admin/components/features/translations/page/translation-fields";
import {
  unitAt,
  type unitsByAddress,
} from "@admin/components/features/translations/page/units";
import type { TranslationUnit } from "@admin/services/translationUnits";

/** Where the item's text is: a field of its own, or inside a container. */
export type ItemPlace =
  | { kind: "row"; row: TranslationField }
  | { kind: "inside"; container: TranslationField };

/**
 * The place of the text at `path`: a row of the field set by its name, else
 * the container the server's unit of that path starts in. Undefined where
 * neither holds it, such as a field with an editor of its own.
 *
 * Where the units no longer list the path (the text's row was removed, or a
 * fresh read left it out), the container is the one the path itself starts
 * with, so an item being written keeps its form, and its words, through the
 * read that dropped it.
 */
export function placeOf(
  set: TranslationFieldSet,
  units: readonly TranslationUnit[],
  path: string
): ItemPlace | undefined {
  const row = set.rows.find(candidate => candidate.name === path);
  if (row !== undefined) return { kind: "row", row };
  const container = containerOf(set, units, path);
  return container === undefined ? undefined : { kind: "inside", container };
}

/** The container the text at `path` is inside, by its unit, else by its path. */
function containerOf(
  set: TranslationFieldSet,
  units: readonly TranslationUnit[],
  path: string
): TranslationField | undefined {
  const unit = units.find(candidate => candidate.path === path);
  if (unit === undefined) {
    // A unit's path names its container first, then a row (`#`) or a field
    // (`.`) inside it.
    return set.nested.find(
      ({ name }) => path.startsWith(`${name}#`) || path.startsWith(`${name}.`)
    );
  }
  // A text inside a container is addressed from the container down: one step
  // alone is a field, not a text inside one.
  if (unit.address.length < 2) return undefined;
  const first = unit.address[0];
  if (first === undefined || !("field" in first)) return undefined;
  return set.nested.find(({ name }) => name === first.field);
}

/** The level `level` with only what leads to the text at `path`, or none. */
export function levelTo(level: TextLevel, path: string): TextLevel | undefined {
  const texts = level.texts.filter(text => text.path === path);
  const levels = level.levels.flatMap(inside => {
    const kept = levelTo(inside, path);
    return kept === undefined ? [] : [kept];
  });
  return texts.length === 0 && levels.length === 0
    ? undefined
    : { ...level, texts, levels };
}

/**
 * The text inside `level` whose unit is the one at `path`, found through the
 * form's rows: the server names a row by its id, the form by its place.
 */
export function nestedTextOf(
  level: TextLevel | undefined,
  units: ReturnType<typeof unitsByAddress>,
  shown: Readonly<Record<string, unknown>>,
  path: string
): NestedText | undefined {
  return textsIn(level).find(
    text => unitAt(units, text.path, shown)?.path === path
  );
}

/** The note a field's schema gives it, or undefined where it gives none. */
export function noteOf(
  text: { field: FieldConfig } | undefined
): string | undefined {
  const note = (
    text?.field as { admin?: { description?: unknown } } | undefined
  )?.admin?.description;
  return typeof note === "string" && note.trim() !== "" ? note : undefined;
}

/**
 * The field as the queue draws its control: without its note, which the
 * queue's column says once, beside the text, as the queue is designed.
 */
export function withoutNote(field: FieldConfig): FieldConfig {
  if (noteOf({ field }) === undefined) return field;
  const admin = (field as { admin?: Record<string, unknown> }).admin;
  return { ...field, admin: { ...admin, description: undefined } };
}
