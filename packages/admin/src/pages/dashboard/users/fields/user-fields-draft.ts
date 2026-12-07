/**
 * The user fields page's pending changes: the fields as the person has
 * arranged them (the draft), against the fields as last saved. Every pending
 * change is read off the difference between the two, so a save that does
 * part of its work leaves exactly what it did not do still pending.
 *
 * The save sends the changes through the existing routes, one at a time and
 * in an order that lets each succeed: deletes first (so a new field may take
 * a deleted one's name), then creates, then updates, then one reorder with
 * every field's place. Each change's outcome is reported on its own.
 *
 * @module pages/dashboard/users/fields/user-fields-draft
 */
import {
  fieldToFormValues,
  formValuesToCreatePayload,
  formValuesToUpdatePayload,
  type UserFieldFormValues,
} from "@admin/components/features/settings/UserFieldForm";
import type {
  CreateUserFieldPayload,
  UpdateUserFieldPayload,
  UserFieldDefinitionRecord,
} from "@admin/services/userFieldsApi";

/** One field of the draft. */
export interface DraftUserField {
  /** The saved field's id, or a key of its own for a field not yet saved. */
  key: string;
  /** The saved field's id; absent until the field is created. */
  id?: string;
  values: UserFieldFormValues;
  /** Fields defined in code are shown and placed, never changed here. */
  source: "code" | "ui";
}

/** The fields in the order the person has put them. */
export type UserFieldsDraft = readonly DraftUserField[];

/** One change the save makes, through one route. */
export type UserFieldsChange =
  | { kind: "delete"; id: string; label: string }
  | {
      kind: "create";
      key: string;
      label: string;
      payload: CreateUserFieldPayload;
    }
  | {
      kind: "update";
      id: string;
      label: string;
      payload: UpdateUserFieldPayload;
    }
  | { kind: "reorder"; label: string };

/** The saved fields in their saved order. */
function inSavedOrder(
  saved: readonly UserFieldDefinitionRecord[]
): UserFieldDefinitionRecord[] {
  return [...saved].sort((a, b) => a.sortOrder - b.sortOrder);
}

/** The draft as it stands when nothing has changed since the last save. */
export function draftFromSaved(
  saved: readonly UserFieldDefinitionRecord[]
): UserFieldsDraft {
  return inSavedOrder(saved).map(record => ({
    key: record.id,
    id: record.id,
    values: fieldToFormValues(record),
    source: record.source,
  }));
}

let nextKey = 0;

/** A new field, added at `index`, not yet saved. */
export function addField(
  draft: UserFieldsDraft,
  values: UserFieldFormValues,
  index: number = draft.length
): { draft: UserFieldsDraft; key: string } {
  nextKey += 1;
  const key = `new-user-field-${nextKey}`;
  const next = [...draft];
  next.splice(index, 0, { key, values, source: "ui" });
  return { draft: next, key };
}

export function editField(
  draft: UserFieldsDraft,
  key: string,
  values: UserFieldFormValues
): UserFieldsDraft {
  return draft.map(field => (field.key === key ? { ...field, values } : field));
}

/** The field moved to `index`, the others keeping their order. */
export function moveField(
  draft: UserFieldsDraft,
  key: string,
  index: number
): UserFieldsDraft {
  const from = draft.findIndex(field => field.key === key);
  if (from === -1) return draft;
  const next = [...draft];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, moved);
  return next;
}

export function removeField(
  draft: UserFieldsDraft,
  key: string
): UserFieldsDraft {
  return draft.filter(field => field.key !== key);
}

/** What the update route would be sent for these values. */
function asUpdate(values: UserFieldFormValues): string {
  return JSON.stringify(formValuesToUpdatePayload(values));
}

/** A field's name for the person, in each change's outcome. */
function nameOf(values: UserFieldFormValues): string {
  return values.label || values.name;
}

/**
 * The changes that take the saved fields to the draft, in the order the save
 * makes them.
 */
export function changesOf(
  draft: UserFieldsDraft,
  saved: readonly UserFieldDefinitionRecord[]
): UserFieldsChange[] {
  const savedById = new Map(saved.map(record => [record.id, record]));
  const kept = new Set(draft.flatMap(field => (field.id ? [field.id] : [])));
  const changes: UserFieldsChange[] = [];

  for (const record of inSavedOrder(saved)) {
    if (!kept.has(record.id)) {
      changes.push({
        kind: "delete",
        id: record.id,
        label: record.label || record.name,
      });
    }
  }
  for (const field of draft) {
    if (field.id === undefined) {
      changes.push({
        kind: "create",
        key: field.key,
        label: nameOf(field.values),
        payload: formValuesToCreatePayload(field.values),
      });
    }
  }
  for (const field of draft) {
    const record = field.id === undefined ? undefined : savedById.get(field.id);
    if (
      field.id !== undefined &&
      record !== undefined &&
      field.source === "ui" &&
      asUpdate(field.values) !== asUpdate(fieldToFormValues(record))
    ) {
      changes.push({
        kind: "update",
        id: field.id,
        label: nameOf(field.values),
        payload: formValuesToUpdatePayload(field.values),
      });
    }
  }
  // The order changes when a new field is placed anywhere but last, or the
  // kept fields stand in another order than they were saved in.
  const savedOrder = inSavedOrder(saved)
    .map(record => record.id)
    .filter(id => kept.has(id));
  const keptDraftOrder = draft.flatMap(field => (field.id ? [field.id] : []));
  // A new field is created last; one placed before a saved field needs its
  // place given.
  let lastSaved = -1;
  draft.forEach((field, index) => {
    if (field.id !== undefined) lastSaved = index;
  });
  const newNotLast = draft.some(
    (field, index) => field.id === undefined && index < lastSaved
  );
  if (newNotLast || keptDraftOrder.join("\n") !== savedOrder.join("\n")) {
    changes.push({ kind: "reorder", label: "The order of the fields" });
  }
  return changes;
}

/** The routes the save calls: the user fields service's own functions. */
export interface UserFieldsRoutes {
  createField: (data: CreateUserFieldPayload) => Promise<{ id: string }>;
  updateField: (id: string, data: UpdateUserFieldPayload) => Promise<unknown>;
  deleteField: (id: string) => Promise<unknown>;
  reorderFields: (ids: string[]) => Promise<unknown>;
}

/**
 * The draft against saved fields that changed under it while its changes
 * waited: a field it holds that the saved fields no longer have (deleted
 * elsewhere) is taken out, and named, rather than left to be "saved" by
 * sending nothing; and a field saved elsewhere since `before` is taken in, at
 * the end, so it is never read as one this draft deleted.
 */
export function rebaseDraft(
  draft: UserFieldsDraft,
  before: readonly UserFieldDefinitionRecord[],
  saved: readonly UserFieldDefinitionRecord[]
): { draft: UserFieldsDraft; vanished: string[] } {
  const ids = new Set(saved.map(record => record.id));
  const known = new Set(before.map(record => record.id));
  const vanished = draft.filter(
    field => field.id !== undefined && !ids.has(field.id)
  );
  const added = draftFromSaved(
    saved.filter(record => !known.has(record.id))
  ).filter(field => !draft.some(held => held.id === field.id));
  if (vanished.length === 0 && added.length === 0) {
    return { draft, vanished: [] };
  }
  return {
    draft: [...draft.filter(field => !vanished.includes(field)), ...added],
    vanished: vanished.map(field => field.values.label || field.values.name),
  };
}

/** One change's outcome. */
export interface UserFieldsOutcome {
  change: UserFieldsChange;
  ok: boolean;
  error?: unknown;
}

/**
 * Make every change, one at a time, and say how each went. A field created
 * here is known by its new id in the returned draft, as its id and its key,
 * so the order sent last, any later save, and whatever is open on it, know it. A change that failed leaves the draft as it was,
 * so it is still pending against what the server now holds.
 */
export async function saveChanges(
  draft: UserFieldsDraft,
  changes: readonly UserFieldsChange[],
  routes: UserFieldsRoutes
): Promise<{ draft: UserFieldsDraft; outcomes: UserFieldsOutcome[] }> {
  let next = draft;
  const outcomes: UserFieldsOutcome[] = [];
  for (const change of changes) {
    try {
      if (change.kind === "delete") await routes.deleteField(change.id);
      else if (change.kind === "update") {
        await routes.updateField(change.id, change.payload);
      } else if (change.kind === "create") {
        const created = await routes.createField(change.payload);
        next = next.map(field =>
          field.key === change.key
            ? { ...field, id: created.id, key: created.id }
            : field
        );
      } else {
        // Only fields the server holds have a place to be given.
        await routes.reorderFields(
          next.flatMap(field => (field.id ? [field.id] : []))
        );
      }
      outcomes.push({ change, ok: true });
    } catch (error) {
      outcomes.push({ change, ok: false, error });
    }
  }
  return { draft: next, outcomes };
}
