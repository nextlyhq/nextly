/**
 * A collection's update (`updateCollection`: the admin's settings save, a
 * plugin's or the API's update) as the definition records it after the save:
 * the collection as it stood, with each setting the update names and its
 * fields as they are now, spelled as a create's definition is
 * (`manifestEntityFor`).
 *
 * @module domains/schema/builder-save/update-save
 */
import type { UiSchemaEntity } from "../../../schemas/_zod/ui-schema";
import type { FieldDefinition } from "../../../schemas/dynamic-collections";
import type { UpdateCollectionInput } from "../../dynamic-collections/services/dynamic-collection-service";

/**
 * The settings an update may name, as the update's input spells them: taken
 * from `UpdateCollectionInput`, so the two cannot disagree on a setting.
 */
export type UpdateSettings = Pick<
  UpdateCollectionInput,
  | "label"
  | "labels"
  | "description"
  | "icon"
  | "group"
  | "useAsTitle"
  | "hidden"
  | "order"
  | "sidebarGroup"
  | "status"
  | "localized"
  | "versions"
  | "versionsMaxPerDoc"
  | "revalidate"
  | "webhooks"
  | "workflow"
  | "hooks"
>;

/**
 * An entity's admin options after an update: those it sends laid over the stored ones, so an
 * option the update does not name stays. The one rule for a Single and a field group, whose
 * updates send their options as one object; a collection's names each on its own
 * (`entityAfterUpdate`). An option is cleared by sending its empty value.
 */
export function adminAfterUpdate(
  stored: unknown,
  sent: object
): Record<string, unknown> {
  const before = stored !== null && typeof stored === "object" ? stored : {};
  return {
    ...before,
    ...Object.fromEntries(
      Object.entries(sent).filter(([, value]) => value !== undefined)
    ),
  };
}

/**
 * A Single's admin options after an update (`adminAfterUpdate`), with the Content menu group it
 * sends kept as a collection's is (`withContentMenuGroup`): as shown, an empty one as none, and
 * replacing the older `sidebarGroup`. A field group is listed in no Content menu, so its update
 * keeps `adminAfterUpdate` alone.
 */
export function singleAdminAfterUpdate(
  stored: unknown,
  sent: object
): Record<string, unknown> {
  const group: unknown = (sent as { group?: unknown }).group;
  return withContentMenuGroup(
    adminAfterUpdate(stored, sent),
    typeof group === "string" ? group : undefined
  );
}

/**
 * An admin block after an update that names a Content menu group, or as it
 * was when the update names none. The group is kept as shown, with only its
 * surrounding spaces dropped, and an empty one is no group: the default
 * heading. A named group replaces the older `sidebarGroup`, which is only read
 * as its alias from then on.
 */
export function withContentMenuGroup<T extends Record<string, unknown>>(
  admin: T,
  group: string | undefined
): Record<string, unknown> {
  if (group === undefined) return admin;
  const { group: _group, sidebarGroup: _sidebarGroup, ...rest } = admin;
  const shown = group.trim();
  return shown === "" ? rest : { ...rest, group: shown };
}

/** `previous` after the update: each named setting replaced, its fields as they are now. */
export function entityAfterUpdate(
  previous: UiSchemaEntity,
  update: UpdateSettings,
  fields: readonly FieldDefinition[]
): UiSchemaEntity {
  const adminSettings: Record<string, unknown> = { ...previous.admin };
  for (const key of [
    "useAsTitle",
    "icon",
    "hidden",
    "order",
    "sidebarGroup",
  ] as const) {
    if (update[key] !== undefined) adminSettings[key] = update[key];
  }
  const admin = withContentMenuGroup(adminSettings, update.group);
  const named: Record<string, unknown> = {};
  for (const key of [
    "description",
    "status",
    "localized",
    "versions",
    "revalidate",
    "webhooks",
    "hooks",
  ] as const) {
    if (update[key] !== undefined) named[key] = update[key];
  }
  // A workflow removed (null) leaves the key out, as the definition records no workflow.
  if (update.workflow !== undefined)
    named.workflow = update.workflow ?? undefined;
  Object.assign(named, draftsAfterUpdate(previous, update));
  Object.assign(named, historyLimitAfterUpdate(previous, update));
  const labels =
    update.labels ??
    (update.label === undefined
      ? previous.labels
      : { singular: update.label, plural: `${update.label}s` });
  const entity = {
    ...previous,
    ...named,
    labels,
    admin,
    fields: [...fields],
  };
  if (entity.workflow === undefined) delete entity.workflow;
  if (entity.drafts === undefined) delete entity.drafts;
  if (entity.versionsMaxPerDoc === undefined) delete entity.versionsMaxPerDoc;
  return entity;
}

/**
 * The history limit an update writes, where it changes it, as the registry row resolves it
 * (`builderVersionsOnSave`), so the definition and the row keep the same number of versions:
 * - an update that does not name the history switch says nothing of the limit;
 * - the limit it sends is the limit; null is the default, which the definition leaves out;
 * - with none sent, a history that stays on keeps its limit, and one turned on now has the default;
 * - a history turned off has none.
 */
function historyLimitAfterUpdate(
  previous: UiSchemaEntity,
  update: UpdateSettings
): { versionsMaxPerDoc?: number | false | undefined } {
  if (update.versions === undefined) return {};
  if (update.versions === false) return { versionsMaxPerDoc: undefined };
  if (update.versionsMaxPerDoc !== undefined) {
    return { versionsMaxPerDoc: update.versionsMaxPerDoc ?? undefined };
  }
  return previous.versions === true ? {} : { versionsMaxPerDoc: undefined };
}

/**
 * The drafts setting an update writes, where it writes one. Naming a workflow turns drafts on;
 * removing it leaves them on, whether the definition said drafts or only named the workflow that
 * kept them (`resolveBuilderVersions`). Only switching history off turns them off.
 */
function draftsAfterUpdate(
  previous: UiSchemaEntity,
  update: UpdateSettings
): { drafts?: true | undefined } {
  if (update.versions === false) return { drafts: undefined };
  const kept =
    typeof update.workflow === "string" ||
    (update.workflow === null && typeof previous.workflow === "string");
  return kept ? { drafts: true } : {};
}

/**
 * The fills an update gives the rows already there for each Required field it
 * adds (`pushAnswers.fills`), as the writer takes them: the value its push
 * fills them with, which its file must fill them with too, before the column
 * becomes NOT NULL. A unique field takes no one value, and a field the push
 * gives no value (a relationship) has none to write: the push and the file
 * refuse those alike.
 */
export function updateFills(
  fills: ReadonlyArray<{ field: string; value: unknown; required: boolean }>,
  fields: readonly FieldDefinition[]
): Array<{ column: string; kind: "fill"; value: unknown }> {
  return fills
    .filter(
      fill =>
        fill.required &&
        fill.value !== null &&
        fill.value !== undefined &&
        fields.find(f => f.name === fill.field)?.unique !== true
    )
    .map(fill => ({
      column: fill.field,
      kind: "fill" as const,
      value: fill.value,
    }));
}
