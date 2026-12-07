/**
 * What a Schema Builder save records about itself: one row per save, naming
 * the collection, Single or component and the fields it added, removed and
 * changed, by name.
 *
 * Every save of the three kinds goes through `writeCollectionSave`, which
 * records it here, so no entry point (the Builder, the REST routes, the
 * Direct API) can save without its row. Where the save's files run in a
 * transaction, the row is written in it, with the files' ledger rows and
 * the registry row: a save rolled back leaves none. A save whose files are
 * only written, for the deploy's `nextly migrate` to apply, has no such
 * transaction, and is recorded once it returns.
 *
 * Who saved is the request's caller, as the transport pinned it. Work with
 * no caller (a script, the CLI, the site's own start) names no one, and is
 * recorded by its run rather than here.
 *
 * @module domains/schema/builder-save/schema-activity
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { currentRequestCaller } from "../../../auth/caller-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { getNextlyLogger } from "../../../observability/logger";
import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import {
  recordSettingsActivity,
  type SettingsActivityInput,
} from "../../audit/record-settings-activity";

import type { CollectionSave } from "./collection-save";

/** The activity-log `collection` Schema Builder saves are filed under. */
export const SCHEMA_ACTIVITY_COLLECTION = "schema";

/** The kind of type a save was of, as its row names it. */
type SavedKind = "collection" | "single" | "component";

const KIND_OF: Record<NonNullable<CollectionSave["kind"]>, SavedKind> = {
  collection: "collection",
  single: "single",
  fieldGroup: "component",
};

type FieldList = UiSchemaEntity["fields"];

/**
 * A definition as it compares: its keys in one order, and a setting left at
 * its default read as the setting left out. The definition file, the
 * registry row and the request each spell the same definition their own
 * way: one leaves `localized` out where another says `false`, and keys come
 * back in another order. Neither is a change.
 */
function definitionShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(definitionShape);
  if (value === null || typeof value !== "object") return value;
  const kept: Array<[string, unknown]> = [];
  for (const key of Object.keys(value).sort()) {
    const inner = definitionShape((value as Record<string, unknown>)[key]);
    if (isDefault(inner)) continue;
    kept.push([key, inner]);
  }
  return Object.fromEntries(kept);
}

/** A setting as it compares, its default and its absence alike. */
function comparable(value: unknown): string {
  const shape = definitionShape(value);
  return isDefault(shape) ? "" : JSON.stringify(shape);
}

/** Whether a setting's value is what leaving it out means. */
function isDefault(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  );
}

/**
 * The fields of a list by name. A group that lays its fields out has no name
 * of its own and stores them where it sits, so its fields are read as the
 * list's.
 */
function fieldsByName(fields: FieldList | undefined): Map<string, unknown> {
  const byName = new Map<string, unknown>();
  for (const field of fields ?? []) {
    const node = field as { name?: string; fields?: FieldList };
    if (node.name === undefined) {
      for (const [name, inner] of fieldsByName(node.fields)) {
        byName.set(name, inner);
      }
    } else {
      byName.set(node.name, field);
    }
  }
  return byName;
}

/**
 * The names of the fields a save added, removed and changed, and of the
 * type's own settings it changed. Compared, never kept: a field's options,
 * defaults and rules stay in the definition.
 */
function schemaSaveChanges(save: CollectionSave): {
  fieldsAdded: string[];
  fieldsRemoved: string[];
  fieldsChanged: string[];
  settingsChanged: string[];
} {
  const before = fieldsByName(save.previous?.fields);
  const after = fieldsByName(save.entity?.fields);
  const same = (a: unknown, b: unknown) => comparable(a) === comparable(b);
  const settings = new Set([
    ...Object.keys(save.previous ?? {}),
    ...Object.keys(save.entity ?? {}),
  ]);
  settings.delete("fields");
  return {
    fieldsAdded: [...after.keys()].filter(name => !before.has(name)).sort(),
    fieldsRemoved: [...before.keys()].filter(name => !after.has(name)).sort(),
    fieldsChanged: [...after.keys()]
      .filter(
        name => before.has(name) && !same(before.get(name), after.get(name))
      )
      .sort(),
    settingsChanged:
      save.previous && save.entity
        ? [...settings]
            .filter(
              key =>
                !same(
                  (save.previous as Record<string, unknown>)[key],
                  (save.entity as Record<string, unknown>)[key]
                )
            )
            .sort()
        : [],
  };
}

/** The settings row a save records, made by `actor`. */
function schemaSaveRow(
  save: CollectionSave,
  actor: RequestActor
): SettingsActivityInput {
  const changes = schemaSaveChanges(save);
  const action =
    save.entity === null
      ? "delete"
      : save.previous === null
        ? "create"
        : "update";
  const fieldsMoved =
    changes.fieldsAdded.length +
      changes.fieldsRemoved.length +
      changes.fieldsChanged.length >
    0;
  const named = (key: string, names: string[]) =>
    names.length > 0 ? { [key]: names } : {};
  return {
    action,
    collection: SCHEMA_ACTIVITY_COLLECTION,
    entityId: save.slug,
    entityTitle: (save.entity ?? save.previous)?.labels?.singular ?? save.slug,
    ...(action === "update"
      ? {
          changedFields: [
            ...(fieldsMoved ? ["fields"] : []),
            ...changes.settingsChanged,
          ],
        }
      : {}),
    metadata: {
      kind: KIND_OF[save.kind ?? "collection"],
      ...named("fieldsAdded", changes.fieldsAdded),
      ...named("fieldsRemoved", changes.fieldsRemoved),
      ...named("fieldsChanged", changes.fieldsChanged),
    },
    actor,
  };
}

/**
 * Record `save` once it has landed: in the transaction the calling flow has
 * open on `adapter` (the files' own), joined through the adapter as their
 * registry rows are, or on its own where none is open. A row that cannot be
 * written in the files' transaction fails it, as their registry row does.
 */
export async function recordSchemaSave(
  adapter: DrizzleAdapter,
  save: CollectionSave
): Promise<void> {
  const actor = currentRequestCaller()?.actor;
  if (actor === undefined) return;
  const input = schemaSaveRow(save, actor);
  if (adapter.inTransaction()) {
    await adapter.transaction(tx =>
      recordSettingsActivity(input, { tx: tx.getDrizzle() })
    );
    return;
  }
  // Nothing to join: the save's files are written and wait for the deploy.
  // Recorded on its own, and a failure is logged rather than reported as a
  // save that did not happen.
  try {
    await recordSettingsActivity(input);
  } catch (error) {
    getNextlyLogger().warn({
      kind: "schema-activity-failed",
      slug: save.slug,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
