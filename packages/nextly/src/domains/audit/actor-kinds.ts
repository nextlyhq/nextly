/**
 * Who or what did it: every activity and security row read as one of eight
 * actor kinds, with the Source it is filtered by and the words it is shown in.
 *
 * Worked out from the columns a row already stores, never stored itself:
 * `activity_log.actor_type` / `audit_log.actor_kind`, the actor's id, a
 * plugin-defined person's kind, and the attribution columns (the agent's
 * name, the approval, the deployment). So every row ever written, old ones
 * included, reads as one of the eight, and a row that recorded no actor says
 * so in words rather than showing a blank.
 *
 * Pure: the names a row is worded with (a person's, a key's, a job's) are
 * resolved by the read and handed in, so this decides the words alone.
 *
 * @module domains/audit/actor-kinds
 */

/** The eight kinds of actor, by id. */
export const ACTOR_KINDS = [
  "person",
  "agent",
  "api-key",
  "automation",
  "plugin",
  "release",
  "deployment",
  "system",
] as const;

/** One of the eight kinds of actor. */
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** Each kind of actor as a reader is shown it. */
export const ACTOR_KIND_LABELS: Readonly<Record<ActorKind, string>> =
  Object.freeze({
    person: "Person",
    agent: "Agent",
    "api-key": "API key",
    automation: "Automation",
    plugin: "Plugin",
    release: "Release",
    deployment: "Deployment",
    system: "System",
  });

/** The five Sources a reader filters actors by. */
export const ACTIVITY_SOURCES = [
  "people",
  "agents",
  "keys",
  "automations",
  "system",
] as const;

/** One of the five Sources. */
export type ActivitySource = (typeof ACTIVITY_SOURCES)[number];

/** Each Source as a reader is shown it. */
export const ACTIVITY_SOURCE_LABELS: Readonly<Record<ActivitySource, string>> =
  Object.freeze({
    people: "People",
    agents: "Agents",
    keys: "Keys",
    automations: "Automations",
    system: "System",
  });

/**
 * The Source each kind of actor belongs to: a scheduled release runs for the
 * person who scheduled it, as an automation does; a plugin acting for itself
 * and a deployment are the site's own machinery.
 */
export const ACTOR_KIND_SOURCES: Readonly<Record<ActorKind, ActivitySource>> =
  Object.freeze({
    person: "people",
    agent: "agents",
    "api-key": "keys",
    automation: "automations",
    release: "automations",
    plugin: "system",
    deployment: "system",
    system: "system",
  });

/** The columns of a stored row an actor is read from, on either trail. */
export interface StoredActorColumns {
  /** `activity_log.actor_type` or `audit_log.actor_kind`; NULL on older rows. */
  actorType: string | null | undefined;
  /** `activity_log.user_id` or `audit_log.actor_user_id`. */
  actorId: string | null | undefined;
  /** `audit_log.actor_principal_kind`: a plugin-defined person's kind. */
  actorPrincipalKind?: string | null;
  /** The agent that acted for the actor, by name. */
  agentName?: string | null;
  /** Where the approval behind the row was decided: phone, browser or admin. */
  approvedVia?: string | null;
  /** What was decided there; NULL reads as approved. */
  approvalDecision?: string | null;
  /** The deployment's host, or the machine's name. */
  deploymentHost?: string | null;
  /** The commit a pipeline deployment built. */
  deploymentCommit?: string | null;
}

/**
 * How a row's actor is read: its kind and Source, and what it is worded
 * from. `variant` sets apart the two rows that name nobody: a failed sign-in,
 * which is a person who never signed in ("anonymous"), and a row that
 * recorded no actor this version can read ("unrecorded", a System row).
 */
export interface RowActor {
  kind: ActorKind;
  source: ActivitySource;
  variant: "named" | "anonymous" | "unrecorded";
  /** The stored actor reference: a plugin's name for a plugin actor. */
  actorId: string | null;
  /** The agent, for an agent's row. */
  agentName: string | null;
  /** Whether the agent acted through an API key rather than as a person. */
  throughKey: boolean;
  approvedVia: string | null;
  approvalDecision: string | null;
  deploymentHost: string | null;
  deploymentCommit: string | null;
}

/** The kind a stored actor value names, before attribution is read. */
type BaseActor = { kind: ActorKind; variant: RowActor["variant"] };

const PERSON: BaseActor = { kind: "person", variant: "named" };
const UNRECORDED: BaseActor = { kind: "system", variant: "unrecorded" };

/** What each stored actor value names, on either trail. */
const STORED_ACTOR_VALUES: Readonly<Record<string, BaseActor>> = Object.freeze({
  user: PERSON,
  staff: PERSON,
  principal: PERSON,
  anonymous: { kind: "person", variant: "anonymous" },
  apiKey: { kind: "api-key", variant: "named" },
  automation: { kind: "automation", variant: "named" },
  release: { kind: "release", variant: "named" },
  plugin: { kind: "plugin", variant: "named" },
  deployment: { kind: "deployment", variant: "named" },
  system: { kind: "system", variant: "named" },
  core: { kind: "system", variant: "named" },
});

/** Non-empty text, or null. */
function present(value: string | null | undefined): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * The actor a stored value names. A plugin-defined person's kind
 * (`<plugin>:<name>`, the only value holding a colon) is a person. A row with
 * no value was written before the column existed: one naming an actor is a
 * person, as only people were recorded then, and one naming nobody recorded
 * no actor. A value this version does not know is read as unrecorded, never
 * guessed.
 */
function baseActorOf(stored: StoredActorColumns): BaseActor {
  const value = present(stored.actorType);
  if (value === null) {
    return present(stored.actorId) !== null ||
      present(stored.actorPrincipalKind) !== null
      ? PERSON
      : UNRECORDED;
  }
  if (Object.prototype.hasOwnProperty.call(STORED_ACTOR_VALUES, value)) {
    return STORED_ACTOR_VALUES[value];
  }
  return value.includes(":") ? PERSON : UNRECORDED;
}

/**
 * The kind once attribution is read: a person, or a key, with an agent's name
 * is that agent acting for them; core's own work, or a row naming nobody,
 * with a deployment's host is that deployment.
 */
function attributedKind(
  base: BaseActor,
  stored: StoredActorColumns
): BaseActor {
  const agent = present(stored.agentName);
  const actsForSomeone =
    (base.kind === "person" && base.variant === "named") ||
    base.kind === "api-key";
  if (agent !== null && actsForSomeone)
    return { kind: "agent", variant: "named" };
  if (present(stored.deploymentHost) !== null && base.kind === "system") {
    return { kind: "deployment", variant: "named" };
  }
  return base;
}

/** A stored row's actor: its kind, its Source and what it is worded from. */
export function rowActor(stored: StoredActorColumns): RowActor {
  const base = baseActorOf(stored);
  const { kind, variant } = attributedKind(base, stored);
  return {
    kind,
    source: ACTOR_KIND_SOURCES[kind],
    variant,
    actorId: present(stored.actorId),
    agentName: kind === "agent" ? present(stored.agentName) : null,
    throughKey: kind === "agent" && base.kind === "api-key",
    approvedVia: present(stored.approvedVia),
    approvalDecision: present(stored.approvalDecision),
    deploymentHost: present(stored.deploymentHost),
    deploymentCommit: present(stored.deploymentCommit),
  };
}

/**
 * The names a row is worded with, as the read resolved them. `null` or
 * absent when the thing named no longer exists: an erased or deleted person
 * reads "Deleted user".
 */
export interface ActorNames {
  /**
   * The actor's own name: the person's (or, for an agent, the person it
   * acted for), the key's, the job's or schedule's, the plugin's, the
   * release's.
   */
  name?: string | null;
  /**
   * The person behind the actor: who set up an automation, or who made the
   * key an agent used.
   */
  forPerson?: string | null;
}

/** What a person reads as once they no longer exist. */
const DELETED_USER = "Deleted user";

/** What a row that recorded no actor reads as. */
const UNRECORDED_ACTOR = "Unknown (not recorded)";

/** What a failed sign-in, by nobody identified, reads as. */
const ANONYMOUS_ACTOR = "Someone (not signed in)";

/** Where an approval was given, as the row's words say it. */
const APPROVAL_PLACES: Readonly<Record<string, string>> = Object.freeze({
  phone: "on phone",
  browser: "in a browser",
  admin: "in the admin",
});

/** ", approved on phone", or nothing for a row no approval stands behind. */
function approvalWords(actor: RowActor): string {
  const place = actor.approvedVia
    ? APPROVAL_PLACES[actor.approvedVia]
    : undefined;
  if (place === undefined) return "";
  const decided = actor.approvalDecision === "refused" ? "refused" : "approved";
  return `, ${decided} ${place}`;
}

/** The commit as a reader is shown it: its first seven digits. */
const SHORT_COMMIT = 7;

function deploymentWords(actor: RowActor): string {
  const host = actor.deploymentHost;
  if (host === null) return "Deployment";
  const commit = actor.deploymentCommit;
  return commit === null
    ? `Deployment (${host})`
    : `Deployment (${host}, commit ${commit.slice(0, SHORT_COMMIT)})`;
}

/** Who an agent acted for: the person, or the key's maker, or the key. */
function agentPrincipal(actor: RowActor, names: ActorNames): string {
  if (!actor.throughKey) return present(names.name) ?? DELETED_USER;
  const maker = present(names.forPerson);
  if (maker !== null) return maker;
  const key = present(names.name);
  return key === null ? DELETED_USER : `API key ${key}`;
}

/**
 * A row's actor in words, never blank: the person's name; "<agent>, for
 * <person>" with where it was approved; "API key <name>"; "<job or
 * schedule>, for <person who set it up>"; "Plugin <name>"; "Release <name>";
 * "Deployment (<host>, commit <short sha>)"; or "System". A failed sign-in
 * reads "Someone (not signed in)" and a row with no recorded actor "Unknown
 * (not recorded)". A person who no longer exists reads "Deleted user", and an
 * agent's name stays beside them.
 */
export function actorWording(actor: RowActor, names: ActorNames = {}): string {
  const name = present(names.name);
  if (actor.variant === "anonymous") return ANONYMOUS_ACTOR;
  if (actor.variant === "unrecorded") return UNRECORDED_ACTOR;
  switch (actor.kind) {
    case "person":
      return name ?? DELETED_USER;
    case "agent":
      return `${actor.agentName ?? "Agent"}, for ${agentPrincipal(actor, names)}${approvalWords(actor)}`;
    case "api-key":
      return name === null ? "Deleted API key" : `API key ${name}`;
    case "automation":
      return `${name ?? "Automation"}, for ${present(names.forPerson) ?? DELETED_USER}`;
    case "plugin":
      return `Plugin ${name ?? actor.actorId ?? "(unnamed)"}`;
    case "release":
      return name === null ? "Deleted release" : `Release ${name}`;
    case "deployment":
      return deploymentWords(actor);
    case "system":
      return "System";
  }
}
