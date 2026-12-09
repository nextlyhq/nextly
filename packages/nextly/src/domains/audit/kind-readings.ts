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
  type ActivityKindDeclaration,
  type ActivityKindReading,
  type FactsAt,
} from "./activity-types";
import {
  publishedPluginAuditKindFacts,
  publishedPluginAuditKindReading,
} from "./plugin-audit-kinds";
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

/**
 * The metadata keys a security-log row's `kind` declares: core's declaration,
 * or a running plugin's, the same ones its rows are held to when written. A
 * kind nothing declares now (a plugin since removed, a value this version
 * does not know) declares none.
 */
export function auditKindFacts(kind: string): readonly string[] {
  if (isSecurityKind(kind)) return SECURITY_KINDS[kind].facts;
  return publishedPluginAuditKindFacts(kind) ?? [];
}

/** The columns of an activity row its kind is read from. */
export interface ActivityRowKind {
  /** `activity_log.subject_kind`: NULL on a row written before it existed. */
  subjectKind: string | null | undefined;
  /** `activity_log.collection`: the collection, the Single or the namespace. */
  collection: string;
  /**
   * `activity_log.action`, and the agent columns: an agent's read is filed by
   * them rather than by what it read (see {@link activityRowKindReading}).
   * Required, so a reader cannot forget them and file an agent's read under
   * Content.
   */
  action: string | null | undefined;
  agentName: string | null | undefined;
  agentSessionId: string | null | undefined;
}

/**
 * An agent's read, wherever it read: filed under Agents and AI access rather
 * than under the Type of what it read, so an agent's reads are found in one
 * place and a person's work under Content is not buried under them. A
 * person's own reads that are recorded (a search of the delivery log by
 * address) keep their namespace's Type.
 */
export const AGENT_READ_KIND_READING: Readonly<ActivityKindReading> =
  Object.freeze({ type: "agents", label: "Agent reads" });

/**
 * Whether an activity row is an agent's read: a `read` that names an agent,
 * by its name or, where the name was dropped (it held a credential), by its
 * session.
 */
export function isAgentRead(row: ActivityRowKind): boolean {
  return (
    row.action === "read" &&
    (present(row.agentName) || present(row.agentSessionId))
  );
}

function present(value: string | null | undefined): boolean {
  return typeof value === "string" && value !== "";
}

/**
 * The Type and label of an activity-log row.
 *
 * An agent's read is Agents and AI access, whatever it read. Otherwise, a
 * row written before `subject_kind` existed and filed under a settings
 * namespace is that namespace's, as the feed already reads it; any other
 * such row is a collection's entry. A kind this version does not know (a row
 * a newer version wrote) is Data and system, by its raw name.
 */
export function activityRowKindReading(
  row: ActivityRowKind
): ActivityKindReading {
  if (isAgentRead(row)) return { ...AGENT_READ_KIND_READING };
  const declared = activityRowDeclaration(row);
  return "declaration" in declared
    ? readingOf(declared.declaration)
    : undeclaredKindReading(declared.undeclared);
}

/**
 * The metadata keys an activity-log row's kind declares, the same ones its
 * rows are held to when written: an agent's read by what it read. A kind this
 * version does not know declares none.
 */
export function activityRowFacts(row: ActivityRowKind): readonly string[] {
  const declared = activityRowDeclaration(row);
  return "declaration" in declared ? declared.declaration.facts : [];
}

/**
 * Where an activity-log row's facts are projected when it is read: the
 * kind its writer projected them at, a settings namespace by its name and a
 * content row as `collection` or `single`. An agent's read is `agent-read`,
 * which keeps no before and after, and a kind this version does not know is
 * named by its raw name, which keeps none either.
 */
export function activityRowFactsAt(row: ActivityRowKind): FactsAt {
  if (isAgentRead(row)) return { trail: "activity", kind: "agent-read" };
  const declared = activityRowDeclaration(row);
  return {
    trail: "activity",
    kind: "declaration" in declared ? declared.kind : declared.undeclared,
  };
}

/**
 * The declaration of an activity row's kind, or the raw name of a kind none
 * declares. A row written before `subject_kind` existed and filed under a
 * settings namespace is that namespace's, as the feed already reads it; any
 * other such row is a collection's entry.
 */
function activityRowDeclaration(
  row: ActivityRowKind
):
  | { kind: string; declaration: ActivityKindDeclaration }
  | { undeclared: string } {
  const { subjectKind, collection } = row;
  const settingsRow =
    subjectKind === "settings" ||
    ((subjectKind === null || subjectKind === undefined) &&
      isSettingsActivityNamespace(collection));
  if (settingsRow) {
    return isSettingsActivityNamespace(collection)
      ? { kind: collection, declaration: SETTINGS_ACTIVITY_KINDS[collection] }
      : { undeclared: collection };
  }
  if (subjectKind === null || subjectKind === undefined) {
    return {
      kind: "collection",
      declaration: CONTENT_ACTIVITY_KINDS.collection,
    };
  }
  if (subjectKind === "collection" || subjectKind === "single") {
    return {
      kind: subjectKind,
      declaration: CONTENT_ACTIVITY_KINDS[subjectKind],
    };
  }
  return { undeclared: subjectKind };
}
