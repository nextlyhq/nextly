/**
 * A stored row's Type and label, read from the declaration of its kind.
 *
 * The one place a row is placed in a Type. Each kind is declared once, where
 * it is written (`security-kinds.ts`, `settings-activity-namespaces.ts`,
 * `record-activity.ts`, a plugin's `contributes.audit`); this reads those
 * declarations and keeps nothing of its own, so a reader and a writer cannot
 * disagree about where a kind belongs.
 *
 * @module domains/audit/kind-readings
 */
import {
  undeclaredKindReading,
  type ActivityKindReading,
} from "./activity-types";
import { publishedPluginAuditKindReading } from "./plugin-audit-kinds";
import { CONTENT_ACTIVITY_KINDS } from "./record-activity";
import { isSecurityKind, SECURITY_KINDS } from "./security-kinds";
import {
  isSettingsActivityNamespace,
  SETTINGS_ACTIVITY_KINDS,
} from "./settings-activity-namespaces";

/** The Type and label a declaration gives, without its facts. */
function readingOf(declaration: ActivityKindReading): ActivityKindReading {
  return { type: declaration.type, label: declaration.label };
}

/**
 * The Type and label of a security-log row's `kind`: core's declaration, a
 * running plugin's, or, for a kind nothing declares (a plugin declaring its
 * kinds the older way, or one no longer installed), Data and system under
 * its raw name.
 */
export function auditKindReading(kind: string): ActivityKindReading {
  if (isSecurityKind(kind)) return readingOf(SECURITY_KINDS[kind]);
  return publishedPluginAuditKindReading(kind) ?? undeclaredKindReading(kind);
}

/** The columns of an activity row its kind is read from. */
export interface ActivityRowKind {
  /** `activity_log.subject_kind`: NULL on a row written before it existed. */
  subjectKind: string | null | undefined;
  /** `activity_log.collection`: the collection, the Single or the namespace. */
  collection: string;
}

/**
 * The Type and label of an activity-log row.
 *
 * A row written before `subject_kind` existed and filed under a settings
 * namespace is that namespace's, as the feed already reads it; any other
 * such row is a collection's entry. A kind this version does not know (a row
 * a newer version wrote) is Data and system, by its raw name.
 */
export function activityRowKindReading(
  row: ActivityRowKind
): ActivityKindReading {
  const { subjectKind, collection } = row;
  const settingsRow =
    subjectKind === "settings" ||
    ((subjectKind === null || subjectKind === undefined) &&
      isSettingsActivityNamespace(collection));
  if (settingsRow) {
    return isSettingsActivityNamespace(collection)
      ? readingOf(SETTINGS_ACTIVITY_KINDS[collection])
      : undeclaredKindReading(collection);
  }
  if (subjectKind === null || subjectKind === undefined) {
    return readingOf(CONTENT_ACTIVITY_KINDS.collection);
  }
  if (subjectKind === "collection" || subjectKind === "single") {
    return readingOf(CONTENT_ACTIVITY_KINDS[subjectKind]);
  }
  return undeclaredKindReading(subjectKind);
}
