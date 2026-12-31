/**
 * Which settings namespaces a reader may read: the one answer the activity
 * log and the dashboard's feed both ask.
 *
 * Each namespace states who reads its rows (`readWith`): a reader is asked
 * for that permission, never for the namespace's name, which no content type
 * is kept from taking. A namespace that states none is read by owners alone.
 * A check that cannot be answered rejects, so the caller fails closed rather
 * than reading the area as refused.
 *
 * @module domains/audit/settings-area-readers
 */

import {
  callerHoldsPermission,
  callerIsSuperAdmin,
  type ReadAccessCaller,
} from "../../auth/entity-read-access";

import {
  SETTINGS_ACTIVITY_NAMESPACES,
  settingsNamespaceReadWith,
  type SettingsActivityNamespace,
} from "./settings-activity-namespaces";

/**
 * The settings namespaces `access` may read, each by the reader it states.
 *
 * `owner` says whether the reader is an owner, where the caller has already
 * answered that; otherwise it is asked here. An owner reads every namespace,
 * as an owner passes every other check. A caller whose owners pass apart
 * (the activity log's reader) passes `false`, so every area's check still
 * runs and one that cannot be answered still fails the reader.
 */
export async function readableSettingsAreas(
  access: ReadAccessCaller,
  owner?: boolean
): Promise<Set<SettingsActivityNamespace>> {
  if (owner ?? (await callerIsSuperAdmin(access))) {
    return new Set(SETTINGS_ACTIVITY_NAMESPACES);
  }
  const verdicts = await Promise.all(
    SETTINGS_ACTIVITY_NAMESPACES.map(async area => {
      const readWith = settingsNamespaceReadWith(area);
      // Stated as owners alone, and this reader is not one.
      if (readWith === null) return [area, false] as const;
      return [area, await callerHoldsPermission(readWith, access)] as const;
    })
  );
  return new Set(verdicts.filter(([, may]) => may).map(([area]) => area));
}
