"use client";

/**
 * Components a plugin draws once in each document editor whose fields
 * include one of its field types, whether that field is drawn or not.
 *
 * A field's own component is drawn only while the field is: a field in a
 * collapsed group, an unopened tab or a repeater row not yet shown has none
 * on screen. Something a plugin must do for every such field of the
 * document at once (ask about all of them before a publish, say) cannot
 * then live in the field. A companion is mounted by the editor instead,
 * once, as long as the document's schema declares a field of the type at any
 * depth, and reads the fields it acts for through the document's form
 * (`useDocumentFieldsOfType`).
 *
 * Drawn only in the document's own editor, never in a nested form such as a
 * related entry created in a dialog, so a companion acts for the document
 * the editor's actions act for.
 *
 * @experimental Until publishing per language is complete.
 *
 * @module lib/plugins/field-type-companions
 */
import {
  createElement,
  Fragment,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
  type JSX,
} from "react";
import type { Control, FieldValues } from "react-hook-form";

import { holdsFieldOfType } from "./document-view-registry";

/** @experimental What a field type's companion is drawn with. */
export interface FieldTypeCompanionProps {
  /** The document's form. */
  readonly control: Control<FieldValues>;
}

/**
 * @experimental A component drawn once in each document editor whose fields
 * include a field of the type it is registered for. It draws nothing of its
 * own on screen as a rule: it registers what the editor asks of it.
 */
export type FieldTypeCompanion = ComponentType<FieldTypeCompanionProps>;

/** The companions by field type, replaced whole on each change. */
let registered: ReadonlyMap<string, readonly FieldTypeCompanion[]> = new Map();
const listeners = new Set<() => void>();

/**
 * @experimental Draw `companion` once in each document editor whose fields
 * include a field of `fieldType`. Registered as a plugin's admin entry loads,
 * as its components are; one registered twice is drawn once.
 */
export function registerFieldTypeCompanion(
  fieldType: string,
  companion: FieldTypeCompanion
): void {
  const current = registered.get(fieldType) ?? [];
  if (current.includes(companion)) return;
  const next = new Map(registered);
  next.set(fieldType, [...current, companion]);
  registered = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The companions of every field type `fields` declare, each drawn once with
 * the document's form. Drawn by the document editor, beside its fields.
 */
export function FieldTypeCompanions({
  fields,
  control,
}: {
  fields: readonly object[] | undefined;
  control: Control<FieldValues>;
}): JSX.Element {
  const companions = useSyncExternalStore(
    subscribe,
    () => registered,
    () => registered
  );
  const drawn = useMemo(
    () =>
      [...companions.entries()].flatMap(([fieldType, list]) =>
        holdsFieldOfType(fieldType, fields)
          ? list.map((companion, at) => ({
              key: `${fieldType}:${String(at)}`,
              companion,
            }))
          : []
      ),
    [companions, fields]
  );
  return createElement(
    Fragment,
    null,
    ...drawn.map(({ key, companion }) =>
      createElement(companion, { key, control })
    )
  );
}
