/**
 * The settings a Schema Builder save of a saved collection, Single or field group sends, from the
 * settings as the Builder holds them: one projection for both of each page's saves (after a schema
 * apply, and a save of the settings alone), so the two cannot send different settings.
 *
 * The order is deliberately never sent, so a value set in code-first config is not wiped by a
 * settings save, and the Content menu group is sent only where the save changes it, or to write an
 * older `sidebarGroup` back as `group` (`groupSent`). Every switch is sent as a boolean, so turning one off reaches the server
 * too; the server resolves each into what it stores. The review workflow is sent only when the
 * save changes it (`changes`, the save's own reviewed changes): the page's reading of it can be
 * none for one the definition still names (one that fell back), and sending that would remove it.
 * The icon, a field group's category and the number of versions kept go by the same rule: an
 * update keeps what it isn't sent, and one nobody chose is shown as something (no icon, the
 * server's default limit) that would be stored as if it had been chosen.
 *
 * @module lib/builder/update-request
 */
import { namedWorkflow } from "@admin/components/features/schema-builder/builder-settings-modal/workflow-choice";
import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";
import type { SettingChange } from "@admin/lib/builder/settings-changes";
import type { UpdateComponentPayload } from "@admin/services/fieldGroupApi";
import type { UpdateCollectionPayload } from "@admin/types/collection";
import type { UpdateSinglePayload } from "@admin/types/entities";

/** Whether the save changes the setting `key`, as its review lists the changes. */
const changed = (
  changes: readonly SettingChange[],
  key: SettingChange["key"]
) => changes.some(change => change.key === key);

/** The switches, and the workflow where the save changes it, as both kinds send them. */
function sharedSettings(
  settings: BuilderSettingsValues,
  changes: readonly SettingChange[]
) {
  return {
    status: settings.status === true,
    // Toggling translation on provisions the companion locales table.
    localized: settings.i18n === true,
    versions: settings.versions === true,
    // Retention goes along where this save changes it, or turns the history on: the server gives a
    // history turned on the default where no limit is sent. The default is sent as null: a limit
    // left out means "as it is", so one set back to the default would stay.
    ...(settings.versions === true &&
    (changed(changes, "versionsMaxPerDoc") || changed(changes, "versions"))
      ? { versionsMaxPerDoc: settings.versionsMaxPerDoc ?? null }
      : {}),
    // Cache revalidation and webhook recording are on unless turned off.
    revalidate: settings.revalidate !== false,
    webhooks: settings.webhooks !== false,
    // The review workflow it names, or null to remove it, only where this save changes it.
    ...(changed(changes, "workflow")
      ? { workflow: namedWorkflow(settings) }
      : {}),
  };
}

/**
 * Whether a stored admin block names its Content menu group only through the
 * older `sidebarGroup`, which a save writes back as `group`.
 */
function groupOnlyAsAlias(storedAdmin: unknown): boolean {
  if (storedAdmin === null || typeof storedAdmin !== "object") return false;
  const { group, sidebarGroup } = storedAdmin as Record<string, unknown>;
  const named = (value: unknown) =>
    typeof value === "string" && value.trim() !== "";
  return named(sidebarGroup) && !named(group);
}

/**
 * The Content menu group an update sends: the one the form holds where this
 * save changes it, an empty one where it clears it, and otherwise only to
 * write a group the definition holds as the older `sidebarGroup` back as
 * `group`. An unchanged group is not sent: the form reads it from the Content
 * menu's answer, which can be older than the definition, and sending it would
 * put back a group changed elsewhere since.
 */
function groupSent(
  settings: BuilderSettingsValues,
  changes: readonly SettingChange[],
  storedAdmin: unknown
): { group?: string } {
  if (changed(changes, "group")) return { group: settings.group ?? "" };
  return settings.group && groupOnlyAsAlias(storedAdmin)
    ? { group: settings.group }
    : {};
}

/** A Single's admin options this save sends: the icon when it changed, and its group. */
function singleAdminSent(
  settings: BuilderSettingsValues,
  changes: readonly SettingChange[],
  storedAdmin: unknown
): { admin?: { icon?: string; group?: string } } {
  const admin = {
    ...(changed(changes, "icon") ? { icon: settings.icon } : {}),
    ...groupSent(settings, changes, storedAdmin),
  };
  return Object.keys(admin).length > 0 ? { admin } : {};
}

/** A saved collection's settings, as its update sends them. */
export function collectionSettingsUpdate(
  settings: BuilderSettingsValues,
  /** The setting changes this save makes, as its review lists them. */
  changes: readonly SettingChange[],
  /** The admin block as stored, which tells whether the group is held as the older alias. */
  storedAdmin?: unknown
): UpdateCollectionPayload {
  return {
    labels: { singular: settings.singularName, plural: settings.pluralName },
    description: settings.description,
    ...(changed(changes, "icon") ? { icon: settings.icon } : {}),
    ...groupSent(settings, changes, storedAdmin),
    ...sharedSettings(settings, changes),
  };
}

/** A saved Single's settings, as its update sends them. */
export function singleSettingsUpdate(
  settings: BuilderSettingsValues,
  /** The setting changes this save makes, as its review lists them. */
  changes: readonly SettingChange[],
  /** The admin block as stored, which tells whether the group is held as the older alias. */
  storedAdmin?: unknown
): UpdateSinglePayload {
  return {
    label: settings.singularName,
    description: settings.description,
    ...singleAdminSent(settings, changes, storedAdmin),
    ...sharedSettings(settings, changes),
  };
}

/** A saved field group's settings, as its update sends them, beside its translation. */
export function fieldGroupSettingsUpdate(
  settings: BuilderSettingsValues,
  /** The setting changes this save makes, as its review lists them. */
  changes: readonly SettingChange[]
): UpdateComponentPayload {
  const admin = {
    ...(changed(changes, "category") ? { category: settings.category } : {}),
    ...(changed(changes, "icon") ? { icon: settings.icon } : {}),
  };
  return {
    label: settings.singularName,
    description: settings.description,
    ...(Object.keys(admin).length === 0 ? {} : { admin }),
  };
}
