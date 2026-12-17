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
 * What a writer stores for each kind, the contract this reading relies on.
 * The actor columns are `activity_log.user_id` and, on the security log,
 * `audit_log.actor_user_id` and `actor_principal_kind` / `actor_principal_id`:
 *
 * - Person: the account's id (`user`, `staff`), or a plugin-defined person in
 *   the principal columns.
 * - Agent: the person (or the key) it acted for, as above, with the agent in
 *   `agent_name`.
 * - API key: on the activity log the key's own id; on the security log its
 *   maker, with the key's id in the row's facts.
 * - Automation (`automation`) and Release (`release`): the PERSON BEHIND THE
 *   RUN, in `user_id` / `actor_user_id`: whoever the job or schedule runs as,
 *   or whoever scheduled the release. So erasing that person reaches the row,
 *   as it reaches their own. The job's, schedule's or release's own name is
 *   the row's title. Never in the principal columns.
 * - Plugin (`plugin`), Deployment and System (`system`, `core`): NO PERSON.
 *   `user_id` holds the plugin's name, or `system` or the system caller's
 *   name; `actor_user_id` and the principal columns stay NULL. A deployment
 *   adds `deployment_host` and `deployment_commit`.
 *
 * @module domains/audit/actor-kinds
 */

import type { SecurityKind } from "./security-kinds";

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

/**
 * The `actor_type` values the machinery that acts on its own is stored with:
 * the actor kinds stored under their own id (a job or schedule, a scheduled
 * release, a plugin, a deployment). Every kind but those a request names (a
 * person, an agent acting for one, an API key) and System, which is stored as
 * the request actors' `system`. What each keeps in `user_id` is the contract
 * above.
 */
export type MachineActorType = Exclude<
  ActorKind,
  "person" | "agent" | "api-key" | "system"
>;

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
interface StoredActorColumnsBase {
  /** `activity_log.actor_type` or `audit_log.actor_kind`; NULL on older rows. */
  actorType: string | null | undefined;
  /**
   * `activity_log.user_id` or `audit_log.actor_user_id`: for Automation and
   * Release the person behind the run, for Plugin the plugin's name, for
   * System and Deployment `system` or nothing (see the module's contract).
   */
  actorId: string | null | undefined;
  /** `audit_log.actor_principal_kind`: a plugin-defined person's kind. */
  actorPrincipalKind?: string | null;
  /**
   * `audit_log.actor_principal_id`: that person's id in their plugin, or, once
   * they are erased, the digest that replaced it.
   */
  actorPrincipalId?: string | null;
  /** Whether the row's actor was erased (`identity_erased_at` is set). */
  identityErased?: boolean;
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

/** An activity row's actor columns: the activity log records no kind. */
export interface ActivityActorColumns extends StoredActorColumnsBase {
  trail?: "activity";
  kind?: never;
}

/**
 * A security row's actor columns, its `kind` REQUIRED: who a row naming
 * nobody is depends on it (a failed sign-in is someone who never signed in;
 * any other row naming nobody recorded no actor), so a security row read
 * without its kind would call a failed sign-in "Unknown (not recorded)".
 * Required by the type, so a reader that forgets it does not compile.
 */
export interface SecurityActorColumns extends StoredActorColumnsBase {
  trail: "security";
  /** `audit_log.kind`, as stored. */
  kind: string | null;
}

/** The columns of a stored row an actor is read from, by the trail it is on. */
export type StoredActorColumns = ActivityActorColumns | SecurityActorColumns;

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
  /**
   * The plugin-defined person a person's or an agent's row names, where it
   * names one rather than a user: their kind (`<plugin>:<name>`), their id in
   * that plugin, and whether they were erased.
   */
  principal: {
    kind: string;
    id: string | null;
    erased: boolean;
  } | null;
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

const PERSON = {
  kind: "person",
  variant: "named",
} as const satisfies BaseActor;
const UNRECORDED: BaseActor = { kind: "system", variant: "unrecorded" };

/**
 * What each stored actor value names, on either trail. Exported so a reader
 * that filters rows by Source in the database derives its conditions from
 * this one table rather than from a list of its own.
 */
export const STORED_ACTOR_VALUES: Readonly<
  Record<string, { readonly kind: ActorKind; readonly variant: "named" }>
> = Object.freeze({
  user: PERSON,
  staff: PERSON,
  principal: PERSON,
  apiKey: { kind: "api-key", variant: "named" },
  automation: { kind: "automation", variant: "named" },
  release: { kind: "release", variant: "named" },
  plugin: { kind: "plugin", variant: "named" },
  deployment: { kind: "deployment", variant: "named" },
  system: { kind: "system", variant: "named" },
  core: { kind: "system", variant: "named" },
});

/** The stored value of a row that identified nobody. */
export const ANONYMOUS_ACTOR_VALUE = "anonymous";

/**
 * The security kinds whose rows naming nobody are someone who tried to sign
 * in and did not: "Someone (not signed in)". Typed against the kinds, so a
 * renamed kind fails to compile here.
 */
export const SIGN_IN_FAILURE_KINDS: ReadonlySet<string> = new Set<SecurityKind>(
  ["login-failed"]
);

/**
 * Who a row naming nobody is. A failed sign-in is a person who never signed
 * in. Any other such row (a request refused by the cross-site check, say,
 * which may well come from a signed-in browser) recorded no actor, and says
 * so rather than claiming nobody was signed in.
 */
function anonymousActorOf(kind: string | null | undefined): BaseActor {
  return typeof kind === "string" && SIGN_IN_FAILURE_KINDS.has(kind)
    ? { kind: "person", variant: "anonymous" }
    : UNRECORDED;
}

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
  if (value === ANONYMOUS_ACTOR_VALUE) return anonymousActorOf(stored.kind);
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

/**
 * The plugin-defined person a person's or an agent's row names, from its
 * principal columns; none for any other actor, or a row naming none.
 */
function principalOf(
  stored: StoredActorColumns,
  kind: ActorKind
): RowActor["principal"] {
  const principalKind = present(stored.actorPrincipalKind);
  if (principalKind === null || (kind !== "person" && kind !== "agent")) {
    return null;
  }
  return {
    kind: principalKind,
    id: present(stored.actorPrincipalId),
    erased: stored.identityErased === true,
  };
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
    principal: principalOf(stored, kind),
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
  /**
   * For a plugin-defined person, the mark that tells them apart from others
   * of their kind (`principalMark`), never their id.
   */
  principalMark?: string | null;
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
  browser: "in the browser",
  admin: "in the admin",
});

/**
 * What was decided, as the row's words say it. A row that recorded no
 * decision reads as approved, as rows written before decisions were kept do.
 */
const APPROVAL_DECISIONS: Readonly<Record<string, string>> = Object.freeze({
  approved: "approved",
  refused: "refused",
});

/**
 * The word a table has for a stored value, read only from the table's own
 * entries, so a stored "toString" or "constructor" finds no word.
 */
function wordFor(
  words: Readonly<Record<string, string>>,
  key: string | null
): string | undefined {
  return key !== null && Object.hasOwn(words, key) ? words[key] : undefined;
}

/**
 * "approved on phone", or null for a row no approval stands behind, and null
 * for a place or a decision this build has no word for, rather than calling
 * an unknown decision an approval. The admin's history sentence reads the
 * same stored values the same way. An export's Approval column says it too.
 */
export function approvalWording(
  approvedVia: string | null,
  approvalDecision: string | null
): string | null {
  const place = wordFor(APPROVAL_PLACES, approvedVia);
  const decided = wordFor(APPROVAL_DECISIONS, approvalDecision ?? "approved");
  return place !== undefined && decided !== undefined
    ? `${decided} ${place}`
    : null;
}

/** ", approved on phone", or nothing: {@link approvalWording} in a phrase. */
function approvalWords(actor: RowActor): string {
  const words = approvalWording(actor.approvedVia, actor.approvalDecision);
  return words === null ? "" : `, ${words}`;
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

/**
 * A plugin-defined person in words: their kind's name and plugin, with the
 * mark the read gave them ("Customer 3f2a1c (accounts)"), or "Deleted user"
 * once they were erased. Their kind names no display name, so none is
 * claimed, and their id is never shown.
 */
function principalWords(
  principal: NonNullable<RowActor["principal"]>,
  mark: string | null
): string {
  if (principal.erased) return DELETED_USER;
  const colon = principal.kind.indexOf(":");
  const plugin = colon > 0 ? principal.kind.slice(0, colon) : null;
  const name = colon >= 0 ? principal.kind.slice(colon + 1) : principal.kind;
  const label = name === "" ? "Member" : name[0].toUpperCase() + name.slice(1);
  return `${label}${mark ? ` ${mark}` : ""}${plugin ? ` (${plugin})` : ""}`;
}

/** The person a person's row, or an agent acting as one, names. */
function personWords(actor: RowActor, names: ActorNames): string {
  if (actor.principal) {
    return principalWords(actor.principal, present(names.principalMark));
  }
  return present(names.name) ?? DELETED_USER;
}

/**
 * Who an agent acted for: the person, or the key's maker, or the key. With
 * neither the maker nor the key left, the key is what is gone, so it reads
 * "a deleted API key" rather than as a person deleted.
 */
function agentPrincipal(actor: RowActor, names: ActorNames): string {
  if (!actor.throughKey) return personWords(actor, names);
  const maker = present(names.forPerson);
  if (maker !== null) return maker;
  const key = present(names.name);
  return key === null ? DELETED_KEY_FOR_AGENT : `API key ${key}`;
}

/** What an agent acted for through a key whose maker and key are both gone. */
const DELETED_KEY_FOR_AGENT = "a deleted API key";

/**
 * A row's actor in words, never blank: the person's name; "<agent>, for
 * <person>" with where it was approved; "API key <name>"; "<job or
 * schedule>, for <person who set it up>"; "Plugin <name>"; "Release <name>";
 * "Deployment (<host>, commit <short sha>)"; or "System". A failed sign-in
 * reads "Someone (not signed in)" and a row with no recorded actor "Unknown
 * (not recorded)". A plugin-defined person reads as their kind, with a mark
 * telling them apart ("Customer 3f2a1c (accounts)"). A person who no longer
 * exists, or a plugin-defined person erased, reads "Deleted user", and an
 * agent's name stays beside them.
 */
export function actorWording(actor: RowActor, names: ActorNames = {}): string {
  const name = present(names.name);
  if (actor.variant === "anonymous") return ANONYMOUS_ACTOR;
  if (actor.variant === "unrecorded") return UNRECORDED_ACTOR;
  switch (actor.kind) {
    case "person":
      return personWords(actor, names);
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
