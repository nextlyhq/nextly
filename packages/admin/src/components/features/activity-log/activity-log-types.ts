/**
 * The Activity log read's answers, as the admin receives them.
 *
 * Mirrored from core's `ActivityLogItem` and `ActivityLogFilterChoices` as
 * JSON: the admin is built apart from core and reads them off the wire, so a
 * time arrives as an ISO string. A client module may not reach core's server
 * code, so the shapes are restated here rather than imported.
 *
 * Every field the read may leave out is optional, and the screen draws
 * nothing from one that is absent rather than a guess. A few are not sent by
 * the read yet and are typed here so the screen already reads them where they
 * arrive: who an actor stood for and its API key by id (`actor.person`,
 * `actor.key`), and how long each record's rows are kept
 * (`ActivityLogFilterChoices.retention`). Until then the screen derives the
 * person from the read's own words, offers no link that needs an id, and
 * says the windows are set in the configuration without naming them.
 *
 * @module components/features/activity-log/activity-log-types
 */

import type { PaginationMeta } from "@admin/lib/api/response-types";

/** Which of the two records a row is from. */
export type ActivityLogRecord = "activity" | "security";

/**
 * The six Types, by the id the read filters on, in the order a reader is
 * shown them. Their labels come from the read.
 */
export const ACTIVITY_LOG_TYPES = [
  "content",
  "settings",
  "people",
  "security",
  "agents",
  "data",
] as const;

/** One of the six Types. */
export type ActivityLogType = (typeof ACTIVITY_LOG_TYPES)[number];

/** The five Sources, by the id the read filters on. */
export const ACTIVITY_LOG_SOURCES = [
  "people",
  "agents",
  "keys",
  "automations",
  "system",
] as const;

/** One of the five Sources. */
export type ActivityLogSource = (typeof ACTIVITY_LOG_SOURCES)[number];

/**
 * The doors a row records, by the value the read filters on: on the person's
 * own machine, the command line, an AI app, an agent's API key, a deploy.
 */
export const ACTIVITY_LOG_DOORS = [
  "local",
  "command",
  "chat-app",
  "rest-key",
  "deploy",
] as const;

/** The eight kinds of actor. */
export type ActivityLogActorKind =
  | "person"
  | "agent"
  | "api-key"
  | "automation"
  | "plugin"
  | "release"
  | "deployment"
  | "system";

/** Who stood behind an agent's row. */
export interface ActivityLogAgent {
  name: string | null;
  door: string | null;
  session: string | null;
  approvedVia: string | null;
  decision: string | null;
}

/**
 * The person a row is by or for: a person's own row, an agent's principal,
 * an automation's run-as person, a release's scheduler. `id` is null for a
 * person who no longer exists.
 */
export interface ActivityLogPerson {
  id: string | null;
  name: string;
}

/** The API key a row was made with, and who made the key. */
export interface ActivityLogKey {
  id: string;
  name: string | null;
  madeBy: string | null;
}

/** The actor of a row. */
export interface ActivityLogActor {
  kind: ActivityLogActorKind;
  source: ActivityLogSource;
  /** In plain words, never blank: "Sara Malik", "Claude Code, for Sara Malik". */
  words: string;
  agent?: ActivityLogAgent;
  deployment?: { host: string | null; commit: string | null };
  /** Not sent by the read yet; drawn where it arrives. */
  person?: ActivityLogPerson;
  /** Not sent by the read yet; drawn where it arrives. */
  key?: ActivityLogKey;
}

/** What a row is about. */
export interface ActivityLogTarget {
  kind: "entry" | "single" | "collection" | "settings" | "user" | "key";
  /** The collection or Single, or the settings area. */
  slug?: string;
  /** The entry, person or key. */
  id?: string;
  /** Its title or name, as the row recorded it or as it is now. */
  label?: string | null;
  /** Whether it still exists, where the read can say. */
  exists?: boolean;
}

/** One row of the Activity log, from either record. */
export interface ActivityLogItem {
  /** `<record>:<row id>`. */
  id: string;
  record: ActivityLogRecord;
  /** When it happened, ISO 8601. */
  at: string;
  type: { id: string; label: string };
  /** The kind of row: a security kind, a settings area, `collection`, `single`. */
  kind: { id: string; label: string };
  /** What happened: the stored action or security kind, and the event it was. */
  what: { action: string; event?: string };
  actor: ActivityLogActor;
  target: ActivityLogTarget | null;
  /** The names of the fields a change touched, never their values. */
  changedFields?: string[];
  /** The row's declared facts. */
  facts?: Record<string, unknown>;
  locale?: string;
  /** Shown to an owner without the entry: its collection is closed to them. */
  closedToOwners?: true;
  /** An owner's alone. */
  ipAddress?: string | null;
  userAgent?: string | null;
}

/** A page's meta: a cursor walk, and whether rows were left out. */
export type ActivityLogMeta = PaginationMeta & { incomplete: boolean };

/** One page of the log. */
export interface ActivityLogPage {
  items: ActivityLogItem[];
  meta: ActivityLogMeta;
}

/** One choice of a filter. */
export interface ActivityLogChoice {
  id: string;
  label: string;
}

/** A plugin filter's choice. */
export interface ActivityLogPluginChoice {
  value: string;
  label: string;
}

/** A running plugin's filter, offered inside the Agents box. */
export interface ActivityLogPluginFilter {
  /** The query parameter: `<plugin>.<name>`. */
  parameter: string;
  label: string;
  /** Absent for a filter that offers no list: its value comes from an address. */
  choices?: ActivityLogPluginChoice[];
}

/**
 * How long each record's rows are kept, as configured: milliseconds, or
 * `false` for kept forever. Not sent by the read yet.
 */
export interface ActivityLogRetention {
  activityMaxAgeMs: number | false;
  securityMaxAgeMs: number | false;
  agentReadsMaxAgeMs: number;
}

/** The filters a reader may use and the choices each offers. */
export interface ActivityLogFilterChoices {
  types: ActivityLogChoice[];
  sources: ActivityLogChoice[];
  actions: ActivityLogChoice[];
  /** Absent while AI is turned off for the site. */
  doors?: string[];
  /** Absent while AI is turned off for the site. */
  agents?: string[];
  who: { people: ActivityLogChoice[]; keys: ActivityLogChoice[] };
  targets: {
    collections: string[];
    singles: string[];
    settings: ActivityLogChoice[];
    people: ActivityLogChoice[];
    roles: ActivityLogChoice[];
    keys: ActivityLogChoice[];
  };
  /** The running plugins' filters. Absent while AI is turned off. */
  plugins?: ActivityLogPluginFilter[];
  /** Not sent by the read yet. */
  retention?: ActivityLogRetention;
  incomplete: boolean;
}
