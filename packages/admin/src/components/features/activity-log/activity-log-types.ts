/**
 * The Activity log read's answers, as the admin receives them.
 *
 * Mirrored from core's `ActivityLogItem` and `ActivityLogFilterChoices` as
 * JSON: the admin is built apart from core and reads them off the wire, so a
 * time arrives as an ISO string. A client module may not reach core's server
 * code, so the shapes are restated here rather than imported.
 *
 * Every field the read may leave out is optional, and the screen draws
 * nothing from one that is absent rather than a guess. Who acted is read from
 * the actor's own fields (`variant`, `person`, `key`), never parsed from its
 * words, which are only ever shown.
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
 * The person a row is by or for, as its words name them: a person's own row,
 * an agent's principal (or the maker of the key it acted through), an
 * automation's run-as person. `id` is null for a person a plugin defines, who
 * has no account here, so nothing that needs one is offered. Absent where the
 * words name no person: one erased or deleted, a key, the system.
 */
export interface ActivityLogPerson {
  id: string | null;
  name: string;
}

/**
 * The API key a row was made with: `name` is null once the key is gone, and
 * `madeBy` is null where the reader may not be told who made it.
 */
export interface ActivityLogKey {
  id: string;
  name: string | null;
  madeBy: string | null;
}

/**
 * Whether a row names who acted: `named`, or one of the two rows that name
 * nobody, a failed sign-in by someone not signed in and a row that recorded
 * no actor.
 */
export type ActivityLogActorVariant = "named" | "anonymous" | "unrecorded";

/** The actor of a row. */
export interface ActivityLogActor {
  kind: ActivityLogActorKind;
  variant: ActivityLogActorVariant;
  source: ActivityLogSource;
  /** In plain words, never blank: "Sara Malik", "Docs Agent, for Sara Malik". */
  words: string;
  agent?: ActivityLogAgent;
  deployment?: { host: string | null; commit: string | null };
  person?: ActivityLogPerson;
  /** Sent on a key's own row, and on an agent's through a key to a reader of key changes. */
  key?: ActivityLogKey;
}

/** An entry the read did not find deleted, by its collection, id and title. */
export interface ActivityLogLiveEntry {
  kind: "entry";
  slug: string;
  id: string;
  label?: string | null;
  exists: true;
}

/** A deleted entry: named by its collection alone, with no id or title. */
export interface ActivityLogGoneEntry {
  kind: "entry";
  slug: string;
  exists: false;
}

/** A Single, which is replaced rather than removed, so never gone. */
export interface ActivityLogSingleTarget {
  kind: "single";
  slug: string;
  label?: string | null;
}

/**
 * A collection itself, or an entry the read left out (named by its
 * collection).
 */
export interface ActivityLogAreaTarget {
  kind: "collection";
  slug: string;
}

/**
 * A settings area, with the name its row stored for what it is about (a
 * webhook's name, a content type's label), kept once that thing is gone.
 * Absent on a row that stored none.
 */
export interface ActivityLogSettingsTarget {
  kind: "settings";
  slug: string;
  label?: string;
}

/** A person or an API key, by id and name, and whether it still exists. */
export interface ActivityLogAccountTarget {
  kind: "user" | "key";
  id: string;
  label: string | null;
  exists: boolean;
}

/** What a row is about. */
export type ActivityLogTarget =
  | ActivityLogLiveEntry
  | ActivityLogGoneEntry
  | ActivityLogSingleTarget
  | ActivityLogAreaTarget
  | ActivityLogSettingsTarget
  | ActivityLogAccountTarget;

/** A row's choice, by its id and label: its Type, or its kind. */
export interface ActivityLogLabelled {
  id: string;
  label: string;
}

/**
 * What only an owner is sent: the sign-in's IP address and browser. The read
 * leaves both out for anyone else, so their presence says the reader is an
 * owner, and nothing is ever drawn from their absence.
 */
export interface ActivityLogOwnerDetails {
  ipAddress?: string | null;
  userAgent?: string | null;
}

/**
 * One row of the Activity log, from either record, in the order the screen
 * reads it: who, what happened and to what, when, then what it kept.
 */
export interface ActivityLogItem extends ActivityLogOwnerDetails {
  actor: ActivityLogActor;
  /** What happened: the stored action or security kind, and the event it was. */
  what: { action: string; event?: string };
  /** The kind of row: a security kind, a settings area, `collection`, `single`. */
  kind: ActivityLogLabelled;
  target: ActivityLogTarget | null;
  /** When it happened, ISO 8601. */
  at: string;
  type: ActivityLogLabelled;
  /** `<record>:<row id>`. */
  id: string;
  record: ActivityLogRecord;
  /**
   * The names of the fields a change touched, never their values; a safe
   * setting's before and after travel in `facts.values`.
   */
  changedFields?: string[];
  /** The row's declared facts. */
  facts?: Record<string, unknown>;
  /** The language the change was made in, where the row is about one. */
  locale?: string;
  /** Shown to an owner without the entry: its collection is closed to them. */
  closedToOwners?: true;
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
 * `false` for kept forever.
 */
export interface ActivityLogRetention {
  activityMaxAgeMs: number | false;
  securityMaxAgeMs: number | false;
  agentReadsMaxAgeMs: number | false;
}

/** Whom a row can be narrowed to: a person, or an API key. */
export interface ActivityLogWhoChoices {
  people: ActivityLogChoice[];
  keys: ActivityLogChoice[];
}

/**
 * What a row can be about: collections and Singles by slug, the rest by id
 * and label.
 */
export interface ActivityLogTargetChoices extends ActivityLogWhoChoices {
  collections: string[];
  singles: string[];
  settings: ActivityLogChoice[];
  roles: ActivityLogChoice[];
}

/** The filters a reader may use and the choices each offers. */
export interface ActivityLogFilterChoices {
  who: ActivityLogWhoChoices;
  targets: ActivityLogTargetChoices;
  types: ActivityLogChoice[];
  sources: ActivityLogChoice[];
  actions: ActivityLogChoice[];
  /** Absent while AI is turned off for the site. */
  agents?: string[];
  /** Absent while AI is turned off for the site. */
  doors?: string[];
  /** The running plugins' filters. Absent while AI is turned off. */
  plugins?: ActivityLogPluginFilter[];
  retention: ActivityLogRetention;
  /**
   * The site's time zone, from its general settings, or null where none is
   * set: the reader's own zone is used then.
   */
  timezone: string | null;
  incomplete: boolean;
}
