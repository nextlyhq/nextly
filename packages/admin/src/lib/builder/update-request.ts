/**
 * The settings a Schema Builder save of a saved collection or Single sends, from the settings
 * as the Builder holds them: one projection for both of each page's saves (after a schema apply,
 * and a save of the settings alone), so the two cannot send different settings.
 *
 * Group and order are deliberately never sent, so values set in code-first config are not wiped
 * by a settings save. Every switch is sent as a boolean, so turning one off reaches the server
 * too; the server resolves each into what it stores. The review workflow is sent only when the
 * save changes it (`changes`, the save's own reviewed changes): the page's reading of it can be
 * none for one the definition still names (one that fell back), and sending that would remove it.
 *
 * @module lib/builder/update-request
 */
import { namedWorkflow } from "@admin/components/features/schema-builder/builder-settings-modal/workflow-choice";
import type { BuilderSettingsValues } from "@admin/components/features/schema-builder/BuilderSettingsModal";
import type { SettingChange } from "@admin/lib/builder/settings-changes";
import type { UpdateCollectionPayload } from "@admin/types/collection";
import type { UpdateSinglePayload } from "@admin/types/entities";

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
    // Retention travels with the switch; the server resolves the two together.
    versionsMaxPerDoc: settings.versionsMaxPerDoc,
    // Cache revalidation and webhook recording are on unless turned off.
    revalidate: settings.revalidate !== false,
    webhooks: settings.webhooks !== false,
    // The review workflow it names, or null to remove it, only where this save changes it.
    ...(changes.some(change => change.key === "workflow")
      ? { workflow: namedWorkflow(settings) }
      : {}),
  };
}

/**
 * The Content menu group an update sends: the one the form holds, so a group
 * read through the older `sidebarGroup` is written back as `group`; an empty
 * one only where this save clears it; and none for an entity with no group,
 * so a save never removes a group it did not show.
 */
function groupSent(
  settings: BuilderSettingsValues,
  changes: readonly SettingChange[]
): { group?: string } {
  if (settings.group) return { group: settings.group };
  return changes.some(change => change.key === "group") ? { group: "" } : {};
}

/** A saved collection's settings, as its update sends them. */
export function collectionSettingsUpdate(
  settings: BuilderSettingsValues,
  /** The setting changes this save makes, as its review lists them. */
  changes: readonly SettingChange[]
): UpdateCollectionPayload {
  return {
    labels: { singular: settings.singularName, plural: settings.pluralName },
    description: settings.description,
    icon: settings.icon,
    ...groupSent(settings, changes),
    ...sharedSettings(settings, changes),
  };
}

/** A saved Single's settings, as its update sends them. */
export function singleSettingsUpdate(
  settings: BuilderSettingsValues,
  /** The setting changes this save makes, as its review lists them. */
  changes: readonly SettingChange[]
): UpdateSinglePayload {
  return {
    label: settings.singularName,
    description: settings.description,
    // The icon on every save: without it an icon changed in the same save as a field never
    // reached the server.
    admin: { icon: settings.icon, ...groupSent(settings, changes) },
    ...sharedSettings(settings, changes),
  };
}
