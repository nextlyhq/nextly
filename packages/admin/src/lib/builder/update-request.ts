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
    // Retention travels with the switch; the server resolves the two together. The default is sent
    // as null: a limit left out means "as it is", so one set back to the default would stay.
    ...(settings.versions === true
      ? { versionsMaxPerDoc: settings.versionsMaxPerDoc ?? null }
      : {}),
    // Cache revalidation and webhook recording are on unless turned off.
    revalidate: settings.revalidate !== false,
    webhooks: settings.webhooks !== false,
    // The review workflow it names, or null to remove it, only where this save changes it.
    ...(changes.some(change => change.key === "workflow")
      ? { workflow: namedWorkflow(settings) }
      : {}),
  };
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
    admin: { icon: settings.icon },
    ...sharedSettings(settings, changes),
  };
}
