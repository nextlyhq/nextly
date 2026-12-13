/**
 * The Activity log's filters as database conditions, one per trail: what a
 * Type, a Source and the reader's narrowing mean for `activity_log` and for
 * `audit_log`, so a filter is applied by the query that reads the rows rather
 * than to the rows once read.
 *
 * Every condition is DERIVED from the declarations a row is read by: the
 * Types from the kinds' own declarations (`security-kinds.ts`,
 * `settings-activity-namespaces.ts`, `record-activity.ts`, the running
 * plugins'), the Sources from `actor-kinds.ts`' table of stored actor values,
 * the agent's read from `kind-readings.ts`. None keeps a list of its own, so a
 * kind or an actor value added there is filtered here as it is read there.
 *
 * A condition is a `WhereClause`, `undefined` for one every row meets, or
 * `null` for one no row meets, which lets a reader skip a trail the filters
 * rule out before it asks the database anything.
 *
 * One known difference from the readings, on values no writer stores: a
 * reading takes an empty or blank value (an agent's name, an actor value) as
 * no value, and a condition here takes only NULL as none. Every writer stores
 * NULL for a value it has not got (`storedName` turns an empty name into
 * none), so no stored row reads differently. Asking `IS NULL` alone, rather
 * than `IS NULL OR = ''`, is what lets MySQL read an `(agent_name,
 * created_at)` index in order: the two together read as two ranges merged
 * and sorted, which on a large log sorts most of the table for one page.
 *
 * @module domains/audit/activity-log-predicates
 * @experimental
 */
import type {
  WhereClause,
  WhereCondition,
} from "@nextlyhq/adapter-drizzle/types";

import type { ActivityRowNarrowing } from "./activity-log-access";
import {
  undeclaredKindReading,
  type ActivityKindDeclaration,
  type ActivityKindReading,
  type ActivityType,
} from "./activity-types";
import {
  ACTOR_KIND_SOURCES,
  ANONYMOUS_ACTOR_VALUE,
  SIGN_IN_FAILURE_KINDS,
  STORED_ACTOR_VALUES,
  type ActivitySource,
  type ActorKind,
} from "./actor-kinds";
import { CORE_DOTTED_AUDIT_KINDS } from "./core-dotted-kinds";
import { AGENT_READ_KIND_READING } from "./kind-readings";
import { publishedPluginAuditKindReadings } from "./plugin-audit-kinds";
import { CONTENT_ACTIVITY_KINDS } from "./record-activity";
import { SECURITY_KINDS } from "./security-kinds";
import {
  SETTINGS_ACTIVITY_KINDS,
  SETTINGS_ACTIVITY_NAMESPACES,
} from "./settings-activity-namespaces";

/** The two trails the log reads: the activity record and the security record. */
export type ActivityTrail = "activity" | "security";

/**
 * A condition: a clause, `undefined` where every row meets it, or `null`
 * where none does.
 */
export type Condition = WhereClause | undefined | null;

type Part = WhereClause | WhereCondition;

/** Every one of `parts`. `null` if any is `null`; `undefined` if all are. */
export function allOf(...parts: (Part | undefined | null)[]): Condition {
  if (parts.some(part => part === null)) return null;
  const kept = parts.filter((part): part is Part => part !== undefined);
  if (kept.length === 0) return undefined;
  return { and: kept };
}

/** Any one of `parts`. `undefined` if any is `undefined`; `null` if all are. */
function anyOf(...parts: (Part | undefined | null)[]): Condition {
  if (parts.some(part => part === undefined)) return undefined;
  const kept = parts.filter((part): part is Part => part !== null);
  if (kept.length === 0) return null;
  return kept.length === 1 && "and" in kept[0] ? kept[0] : { or: kept };
}

/** `column` holding one of `values`; `null` for none, since `IN ()` is no SQL. */
function oneOf(column: string, values: readonly string[]): Part | null {
  if (values.length === 0) return null;
  return values.length === 1
    ? { column, op: "=", value: values[0] }
    : { column, op: "IN", value: [...values] };
}

/**
 * `column` holding none of `values`. Only for a column that is never NULL, or
 * beside a condition that it is not: `NOT IN` is unknown on NULL.
 */
function noneOf(column: string, values: readonly string[]): Part | undefined {
  if (values.length === 0) return undefined;
  return values.length === 1
    ? { column, op: "!=", value: values[0] }
    : { column, op: "NOT IN", value: [...values] };
}

const eq = (column: string, value: string): Part => ({
  column,
  op: "=",
  value,
});

const isNull = (column: string): Part => ({ column, op: "IS NULL" });

/** A value is stored (see the module's note on empty values). */
function present(column: string): Part {
  return { column, op: "IS NOT NULL" };
}

/** No value is stored (see the module's note on empty values). */
function absent(column: string): Part {
  return isNull(column);
}

// ---------------------------------------------------------------- Types --

/** Every security kind declared, core's and the running plugins', with its reading. */
function declaredSecurityKinds(): Map<string, ActivityKindReading> {
  const kinds = new Map<string, ActivityKindReading>();
  for (const [kind, declared] of Object.entries(SECURITY_KINDS)) {
    kinds.set(kind, declared);
  }
  for (const [kind, reading] of publishedPluginAuditKindReadings()) {
    if (!kinds.has(kind)) kinds.set(kind, reading);
  }
  return kinds;
}

/** The Type a kind nothing declares is filed under. */
const UNDECLARED_TYPE: ActivityType = undeclaredKindReading("").type;

/** The security kinds of `types`, as `auditKindReading` files them. */
function securityTypeCondition(types: readonly ActivityType[]): Condition {
  const declared = declaredSecurityKinds();
  const wanted = [...declared]
    .filter(([, reading]) => types.includes(reading.type))
    .map(([kind]) => kind);
  return anyOf(
    oneOf("kind", wanted),
    // A kind nothing declares, under its raw name. `kind` is never NULL.
    types.includes(UNDECLARED_TYPE)
      ? (noneOf("kind", [...declared.keys()]) ?? null)
      : null
  );
}

/** An activity row that is an agent's read (`isAgentRead`). */
const agentRead: Part = {
  and: [
    eq("action", "read"),
    { or: [present("agentName"), present("agentSessionId")] },
  ],
};

/** An activity row that is not an agent's read. `action` is never NULL. */
const notAgentRead: Part = {
  or: [
    { column: "action", op: "!=", value: "read" },
    { and: [absent("agentName"), absent("agentSessionId")] },
  ],
};

/** The content subject kinds, `collection` and `single`, with their Types. */
const CONTENT_SUBJECTS = Object.entries(CONTENT_ACTIVITY_KINDS) as [
  "collection" | "single",
  ActivityKindDeclaration,
][];

/** The activity rows of `types`, as `activityRowKindReading` files them. */
function activityTypeCondition(types: readonly ActivityType[]): Condition {
  const namespaces = SETTINGS_ACTIVITY_NAMESPACES as readonly string[];
  const namespacesOf = namespaces.filter(ns =>
    types.includes(
      SETTINGS_ACTIVITY_KINDS[ns as keyof typeof SETTINGS_ACTIVITY_KINDS].type
    )
  );
  const subjectsOf = CONTENT_SUBJECTS.filter(([, d]) =>
    types.includes(d.type)
  ).map(([subject]) => subject);
  const undeclared = types.includes(UNDECLARED_TYPE);
  // A row with no subject kind outside the namespaces is a collection's entry.
  const legacyEntry = types.includes(CONTENT_ACTIVITY_KINDS.collection.type);
  const byKind = anyOf(
    // A declared namespace's row: one stating it is a settings change, or
    // one from before rows stated their kind.
    allOf(
      oneOf("collection", namespacesOf),
      anyOf(eq("subjectKind", "settings"), isNull("subjectKind"))
    ),
    oneOf("subjectKind", subjectsOf),
    legacyEntry
      ? allOf(isNull("subjectKind"), noneOf("collection", namespaces))
      : null,
    // A settings row under a namespace nothing declares, and a subject kind
    // this version does not know.
    undeclared
      ? allOf(eq("subjectKind", "settings"), noneOf("collection", namespaces))
      : null,
    undeclared
      ? allOf(
          { column: "subjectKind", op: "IS NOT NULL" },
          noneOf("subjectKind", ["collection", "single", "settings"])
        )
      : null
  );
  return anyOf(
    types.includes(AGENT_READ_KIND_READING.type) ? agentRead : null,
    byKind === null ? null : allOf(notAgentRead, byKind ?? undefined)
  );
}

/** The rows of trail `trail` filed under one of `types`. */
export function typeCondition(
  trail: ActivityTrail,
  types: readonly ActivityType[]
): Condition {
  return trail === "security"
    ? securityTypeCondition(types)
    : activityTypeCondition(types);
}

// -------------------------------------------------------------- Sources --

/** The actor columns of each trail, by schema property. */
const ACTOR_COLUMNS = {
  activity: { value: "actorType", id: "userId", principal: undefined },
  security: {
    value: "actorKind",
    id: "actorUserId",
    principal: "actorPrincipalKind",
  },
} as const;

/** The stored actor values that name `kinds`, from `actor-kinds.ts`' table. */
function valuesNaming(kinds: readonly ActorKind[]): string[] {
  return Object.entries(STORED_ACTOR_VALUES)
    .filter(([, actor]) => kinds.includes(actor.kind))
    .map(([value]) => value);
}

/** A value in the actor column that the table names, or the anonymous one. */
const KNOWN_VALUES = [
  ...Object.keys(STORED_ACTOR_VALUES),
  ANONYMOUS_ACTOR_VALUE,
];

/** The conditions a trail's actor columns are read by. */
function actorConditions(trail: ActivityTrail) {
  const c = ACTOR_COLUMNS[trail];
  const principal = c.principal;
  // A plugin-defined person's kind (`<plugin>:<name>`) is the only value with
  // a colon, and no value in the table has one.
  const pluginPerson: Part = {
    and: [present(c.value), { column: c.value, op: "LIKE", value: "%:%" }],
  };
  const noValue = absent(c.value);
  // A row with no value, from before the column, naming somebody is a
  // person's; naming nobody, it recorded no actor.
  const namesSomebody =
    principal === undefined
      ? present(c.id)
      : { or: [present(c.id), present(principal)] };
  const namesNobody =
    principal === undefined
      ? absent(c.id)
      : { and: [absent(c.id), absent(principal)] };
  const namedPerson: Part = {
    or: [
      oneOf(c.value, valuesNaming(["person"])) as Part,
      pluginPerson,
      { and: [noValue, namesSomebody] },
    ],
  };
  const apiKey = oneOf(c.value, valuesNaming(["api-key"])) as Part;
  const anonymous = eq(c.value, ANONYMOUS_ACTOR_VALUE);
  const signInFailure =
    trail === "security"
      ? (oneOf("kind", [...SIGN_IN_FAILURE_KINDS]) as Part)
      : null;
  // A value this version does not know, which is no colon's.
  const unknownValue: Part = {
    and: [
      present(c.value),
      noneOf(c.value, KNOWN_VALUES) as Part,
      { not: { column: c.value, op: "LIKE", value: "%:%" } },
    ],
  };
  const unrecorded = anyOf(
    { and: [noValue, namesNobody] },
    unknownValue,
    // Somebody nobody identified: a failed sign-in is a person; any other
    // such row recorded no actor. An activity row has no kind, so none is a
    // sign-in.
    signInFailure === null
      ? anonymous
      : {
          and: [
            anonymous,
            {
              or: [
                isNull("kind"),
                noneOf("kind", [...SIGN_IN_FAILURE_KINDS]) as Part,
              ],
            },
          ],
        }
  ) as Part;
  return {
    namedPerson,
    apiKey,
    agent: present("agentName"),
    noAgent: absent("agentName"),
    anonymousSignIn:
      signInFailure === null
        ? null
        : ({ and: [anonymous, signInFailure] } as Part),
    unrecorded,
  };
}

/** The rows of trail `trail` whose actor is one of `kinds`, as `rowActor` reads it. */
function actorKindCondition(trail: ActivityTrail, kind: ActorKind): Condition {
  const a = actorConditions(trail);
  const value = ACTOR_COLUMNS[trail].value;
  switch (kind) {
    case "person":
      return anyOf(allOf(a.namedPerson, a.noAgent), a.anonymousSignIn);
    case "agent":
      return allOf(anyOf(a.namedPerson, a.apiKey), a.agent);
    case "api-key":
      return allOf(a.apiKey, a.noAgent);
    case "automation":
    case "release":
    case "plugin":
      return allOf(oneOf(value, valuesNaming([kind])));
    case "deployment":
    case "system": {
      // Core's own work, or a row that recorded no actor, is the deployment
      // when a deployment's host is stored, and the system otherwise; a
      // stored `deployment` value is always the deployment.
      const systemWork = anyOf(
        oneOf(value, valuesNaming(["system"])),
        a.unrecorded
      ) as Part;
      return kind === "deployment"
        ? anyOf(
            oneOf(value, valuesNaming(["deployment"])),
            allOf(systemWork, present("deploymentHost"))
          )
        : allOf(systemWork, absent("deploymentHost"));
    }
  }
}

/** The rows of trail `trail` whose actor is of one of `sources`. */
export function sourceCondition(
  trail: ActivityTrail,
  sources: readonly ActivitySource[]
): Condition {
  const kinds = (Object.keys(ACTOR_KIND_SOURCES) as ActorKind[]).filter(kind =>
    sources.includes(ACTOR_KIND_SOURCES[kind])
  );
  return anyOf(...kinds.map(kind => actorKindCondition(trail, kind)));
}

/**
 * The rows of trail `trail` a person did, themselves or through an agent
 * acting for them: their id as the actor, and the actor a person.
 */
export function personCondition(trail: ActivityTrail, id: string): Condition {
  const a = actorConditions(trail);
  return allOf(eq(ACTOR_COLUMNS[trail].id, id), a.namedPerson);
}

/** The rows of trail `trail` an API key acted in, an agent's through it included. */
export function apiKeyActorCondition(trail: ActivityTrail): Part {
  return actorConditions(trail).apiKey;
}

// ------------------------------------------------------------ Narrowing --

/** The rows of trail `trail` that `narrowing` could let a reader see. */
export function narrowingCondition(
  trail: ActivityTrail,
  narrowing: ActivityRowNarrowing
): Condition {
  if (narrowing.kind === "everything") return undefined;
  if (narrowing.kind === "nothing") return null;
  if (trail === "security") {
    return anyOf(
      oneOf("kind", narrowing.securityKinds),
      // The kinds whose actor reads their own rows: the reader's own alone.
      allOf(
        oneOf("kind", narrowing.ownRows.kinds),
        eq("actorUserId", narrowing.ownRows.actorUserId)
      ),
      narrowing.pluginKinds
        ? allOf(
            { column: "kind", op: "LIKE", value: "%.%" },
            noneOf("kind", [...CORE_DOTTED_AUDIT_KINDS])
          )
        : null
    );
  }
  const namespaces = SETTINGS_ACTIVITY_NAMESPACES as readonly string[];
  return anyOf(
    // A settings change in an area the reader reads. A row from before rows
    // stated their kind, under an area's name, is an owner's.
    allOf(
      eq("subjectKind", "settings"),
      oneOf("collection", narrowing.settingsAreas)
    ),
    // A collection's row: one stating so, or one from before rows did, under a
    // name that is no settings area.
    allOf(
      anyOf(
        eq("subjectKind", "collection"),
        allOf(isNull("subjectKind"), noneOf("collection", namespaces))
      ),
      oneOf("collection", narrowing.collections)
    ),
    allOf(eq("subjectKind", "single"), oneOf("collection", narrowing.singles))
  );
}
