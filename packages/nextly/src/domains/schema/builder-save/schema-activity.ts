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
 * The row checks the person's account under a lock when it is written,
 * after the file's statements. Every recorded change locks that account
 * first, before the rows it changes, as a deletion of the account does
 * (`lockActivityActor`), so the transaction that runs a save's migration
 * file and records the save locks it before the file's first statement
 * (`lockSchemaSaver`). Otherwise the file would hold its table while waiting
 * for the account, and a deletion of the person would hold the account while
 * emptying a relationship column of that table. On MySQL each schema
 * statement commits on its own, which lets go of the lock, so it is taken
 * again where the transaction opens again after one. A save a push applied is
 * recorded in a transaction that writes only ledger rows before the row,
 * which no deletion reaches.
 *
 * @module domains/schema/builder-save/schema-activity
 */

import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { currentRequestCaller } from "../../../auth/caller-scope";
import type { RequestActor } from "../../../auth/request-actor";
import { getNextlyLogger } from "../../../observability/logger";
import { resolveBuilderRevalidate } from "../../../revalidation/builder-revalidate";
import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import { lockActivityActor } from "../../audit/activity-actor-lock";
import {
  recordableActor,
  recordSettingsActivity,
  type SettingsActivityInput,
} from "../../audit/record-settings-activity";
import { resolveBuilderVersions } from "../../versions/builder-versions";
import { resolveBuilderWebhooks } from "../../webhooks/builder-webhooks";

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
 * A definition as it compares: its keys in one order, and a key left unset
 * (`undefined` or `null`) read as left out. The definition file, the registry
 * row and the request each spell the same definition their own way, and keys
 * come back in another order. A value is never read as a default here: what
 * a setting's absence means is that setting's own business
 * ({@link SETTING_IN_EFFECT}).
 */
function definitionShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(definitionShape);
  if (value === null || typeof value !== "object") return value;
  const kept: Array<[string, unknown]> = [];
  for (const key of Object.keys(value).sort()) {
    const inner = definitionShape((value as Record<string, unknown>)[key]);
    if (inner === undefined || inner === null) continue;
    kept.push([key, inner]);
  }
  return Object.fromEntries(kept);
}

/** A value as it compares (`definitionShape`). */
function comparable(value: unknown): string {
  return JSON.stringify(definitionShape(value) ?? null);
}

/**
 * The type settings whose absence means something other than nothing, each
 * read as it takes effect, through the resolver the save itself stores it
 * with: so left out and its default compare equal, and a switch turned off
 * does not. Webhook recording and revalidation are on when left out;
 * history's cap is 50 when left out and unlimited when `false`; translation
 * and Draft/Published are off when left out.
 */
const SETTING_IN_EFFECT: Readonly<
  Partial<Record<keyof UiSchemaEntity, (entity: UiSchemaEntity) => unknown>>
> = {
  webhooks: entity => resolveBuilderWebhooks(entity.webhooks),
  revalidate: entity => resolveBuilderRevalidate(entity.revalidate),
  versions: entity => resolveBuilderVersions(entity.versions) !== null,
  versionsMaxPerDoc: entity =>
    resolveBuilderVersions(entity.versions, entity.versionsMaxPerDoc)
      ?.maxPerDoc ?? null,
  localized: entity => entity.localized === true,
  status: entity => entity.status === true,
};

/** Whether `key` is set alike on both definitions, as it takes effect. */
function sameSetting(
  key: string,
  previous: UiSchemaEntity,
  entity: UiSchemaEntity
): boolean {
  const inEffect = SETTING_IN_EFFECT[key as keyof UiSchemaEntity];
  if (inEffect !== undefined) {
    return comparable(inEffect(previous)) === comparable(inEffect(entity));
  }
  return (
    comparable((previous as Record<string, unknown>)[key]) ===
    comparable((entity as Record<string, unknown>)[key])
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

/** What a save did to a type's fields, by name, and to their order. */
interface FieldChanges {
  fieldsAdded: string[];
  fieldsRemoved: string[];
  fieldsChanged: string[];
  /** The list in its order changed: fields moved, or into or out of a layout field. */
  layoutChanged: boolean;
}

/**
 * The names of the fields a save added, removed and changed, and whether it
 * changed the field list as laid out. Compared, never kept: a field's
 * options, defaults and rules stay in the definition.
 */
function fieldChanges(save: CollectionSave): FieldChanges {
  const before = fieldsByName(save.previous?.fields);
  const after = fieldsByName(save.entity?.fields);
  const same = (a: unknown, b: unknown) => comparable(a) === comparable(b);
  return {
    fieldsAdded: [...after.keys()].filter(name => !before.has(name)).sort(),
    fieldsRemoved: [...before.keys()].filter(name => !after.has(name)).sort(),
    fieldsChanged: [...after.keys()]
      .filter(
        name => before.has(name) && !same(before.get(name), after.get(name))
      )
      .sort(),
    // The list in its order, each field as it compares: a save that only
    // moves fields leaves every field as it was by name, and still changes
    // the form the type is edited and shown in.
    layoutChanged:
      comparable(save.previous?.fields ?? []) !==
      comparable(save.entity?.fields ?? []),
  };
}

/** The type's own settings an update changed, by name. */
function settingsChanged(save: CollectionSave): string[] {
  const { previous, entity } = save;
  if (!previous || !entity) return [];
  const settings = new Set([...Object.keys(previous), ...Object.keys(entity)]);
  settings.delete("fields");
  return [...settings]
    .filter(key => !sameSetting(key, previous, entity))
    .sort();
}

/** Whether a save moved anything in the type's fields. */
function fieldsMoved(changes: FieldChanges): boolean {
  return (
    changes.layoutChanged ||
    changes.fieldsAdded.length > 0 ||
    changes.fieldsRemoved.length > 0 ||
    changes.fieldsChanged.length > 0
  );
}

/** What a save did to its type, as its row's action names it. */
function saveAction(save: CollectionSave): "create" | "update" | "delete" {
  if (save.entity === null) return "delete";
  return save.previous === null ? "create" : "update";
}

/** `names` under `key`, or nothing where there are none. */
function named(key: string, names: string[]): Record<string, string[]> {
  return names.length > 0 ? { [key]: names } : {};
}

/** The settings row a save records, made by `actor`. */
function schemaSaveRow(
  save: CollectionSave,
  actor: RequestActor
): SettingsActivityInput {
  const changes = fieldChanges(save);
  const action = saveAction(save);
  return {
    action,
    collection: SCHEMA_ACTIVITY_COLLECTION,
    entityId: save.slug,
    entityTitle: (save.entity ?? save.previous)?.labels?.singular ?? save.slug,
    ...(action === "update"
      ? {
          changedFields: [
            ...(fieldsMoved(changes) ? ["fields"] : []),
            ...settingsChanged(save),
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
 * Lock, in the transaction `tx` (a Drizzle handle or a transaction context),
 * the account the save's row will check: the caller's, where the caller is a
 * person the row names (`recordableActor`). Taken before anything else the
 * transaction locks. Nothing for a key, the site's own work or no caller,
 * whose rows check no account; nothing on SQLite, which takes no row lock.
 */
export function lockSchemaSaver(
  adapter: DrizzleAdapter,
  tx: unknown
): Promise<void> {
  const actor = currentRequestCaller()?.actor;
  if (recordableActor(actor)?.type !== "user") return Promise.resolve();
  return lockActivityActor(
    tx,
    actor,
    adapter,
    adapter.getCapabilities().dialect
  );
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
