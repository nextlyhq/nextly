/**
 * The Activity log read's query: its parameters parsed at the boundary, and
 * turned into one condition per trail.
 *
 * Parameters, all optional, combined with AND:
 *
 * - `type`, `source`: one value or a comma-separated list, OR within the list.
 *   A value this version does not know is ignored, so an address made by a
 *   newer admin, or a shortcut naming a Type since renamed, still opens.
 * - `from`, `to`: ISO 8601 instants, inclusive.
 * - `who`: `user:<id>` (what a person did, an agent acting for them
 *   included) or `key:<id>` (what was done with an API key).
 * - `target`: `collection:<slug>`, `entry:<slug>:<id>`, `single:<slug>`,
 *   `settings:<area>`, `user:<id>`, `role:<id>` or `key:<id>`.
 * - `action`: an event (`created`, `saved`, `published`, `unpublished`,
 *   `deleted`), `read`, `settings`, `run`, `refused`, or a security kind
 *   (`login-failed`, a plugin's `<plugin>.<name>`). Never ignored: any other
 *   value is matched as the exact kind a row records, so it finds a removed
 *   plugin's rows, or none.
 * - the agent filter: `agent` (a name), `agents=only`, `for` (a person's id:
 *   the agents that acted for them), `door`, `session`.
 * - a plugin's filter, by its declared name: `<plugin>.<name>=<value>`.
 * - `limit` (1 to 100, 50 by default) and `before` (the previous page's
 *   `meta.nextBefore`).
 *
 * A value of a known parameter that cannot be what a row holds (a date that
 * is no date, a door no row records) is refused with a validation error, as
 * the dashboard's activity read refuses one, rather than answered with
 * nothing or with everything. While AI is turned off for the site, asking for
 * agents is refused with a plain error: the agent filter is not offered then.
 *
 * @module domains/audit/activity-log-query
 * @experimental
 */
import { z } from "zod";

import { NextlyError } from "../../errors/nextly-error";
import {
  activityEventOf,
  activityMetadataOf,
} from "../../services/dashboard/activity-changes";

import type {
  ActivityLogRow,
  ActivityRowNarrowing,
} from "./activity-log-access";
import {
  allOf,
  apiKeyActorCondition,
  narrowingCondition,
  personCondition,
  sourceCondition,
  typeCondition,
  type ActivityTrail,
  type Condition,
} from "./activity-log-predicates";
import { isActivityType, type ActivityType } from "./activity-types";
import { ACTIVITY_SOURCES, type ActivitySource } from "./actor-kinds";
import {
  holdsControlCharacter,
  isAttributionDoor,
  isAttributionId,
  storedId,
  storedName,
} from "./attribution";
import { SECURITY_KINDS, type SecurityKind } from "./security-kinds";
import {
  SETTINGS_ACTIVITY_NAMESPACES,
  isSettingsActivityNamespace,
} from "./settings-activity-namespaces";

/** The longest page a read returns, and the page it returns unasked. */
export const ACTIVITY_LOG_MAX_LIMIT = 100;
const ACTIVITY_LOG_DEFAULT_LIMIT = 50;

/** What happened to a document, as an activity row's event names it. */
const CONTENT_EVENTS = [
  "created",
  "saved",
  "published",
  "unpublished",
  "deleted",
] as const;

/** The action words that are not a security kind. */
export const ACTIVITY_ACTIONS = [
  ...CONTENT_EVENTS,
  "read",
  "settings",
  "run",
  "refused",
] as const;

/** What a target filter names. */
export type ActivityTarget =
  | { kind: "collection"; slug: string }
  | { kind: "entry"; slug: string; id: string }
  | { kind: "single"; slug: string }
  | { kind: "settings"; area: string }
  | { kind: "user" | "role" | "key"; id: string };

/** The Activity log read's query, parsed. */
export interface ActivityLogQuery {
  /** Empty for every Type. */
  types: ActivityType[];
  /** Empty for every Source. */
  sources: ActivitySource[];
  from?: Date;
  to?: Date;
  who?: { kind: "user" | "key"; id: string };
  target?: ActivityTarget;
  /** An action word or a security kind. */
  action?: string;
  agentName?: string;
  agentSessionId?: string;
  agentsOnly?: boolean;
  agentsFor?: string;
  door?: string;
  /** A plugin's filters: `<plugin>.<name>` → its column and value. */
  plugin: { name: string; column: string; value: string }[];
  limit: number;
  before?: string;
}

/** A plugin's filter, as the query parser is told of it. */
export interface QueryPluginFilter {
  /** The query parameter: `<plugin>.<name>`. */
  name: string;
  /** The attribution column it matches, by schema property. */
  column: string;
}

/** What the parser needs to know beyond the parameters. */
export interface ActivityLogQueryContext {
  /** Whether AI is turned off for this site. */
  aiOff: boolean;
  /** The running plugins' filters. */
  pluginFilters: readonly QueryPluginFilter[];
}

/** The longest value a filter takes: the widest id column a row holds. */
const MAX_VALUE = 255;

/** Text a row could hold: non-empty, bounded, with no control character. */
const storable = z
  .string()
  .min(1)
  .max(MAX_VALUE)
  .refine(value => !holdsControlCharacter(value), "Not a stored value.");

const instant = z
  .string()
  .datetime({ offset: true })
  .transform(v => new Date(v));

/** Refuses the value a transform was given, with `message`. */
function refuse(ctx: z.RefinementCtx, message: string): never {
  ctx.addIssue({ code: "custom", message });
  return z.NEVER;
}

/** An agent's name, matched as the rows store it. */
const agentName = z
  .string()
  .transform(
    (value, ctx) => storedName(value) ?? refuse(ctx, "Not an agent's name.")
  );

/** An agent session's id, in the one spelling the rows store it in. */
const sessionId = z
  .string()
  .refine(isAttributionId, "Not an agent session's id.")
  .transform(storedId);

/** A door the rows record. */
const doorWord = z
  .string()
  .refine(isAttributionDoor, "Not a door the activity log records.");

const PARAMS = z.object({
  type: z.string().optional(),
  source: z.string().optional(),
  from: instant.optional(),
  to: instant.optional(),
  who: z.string().optional(),
  target: z.string().optional(),
  action: z.string().max(MAX_VALUE).optional(),
  agent: agentName.optional(),
  session: sessionId.optional(),
  agents: z.literal("only").optional(),
  for: storable.optional(),
  door: doorWord.optional(),
  limit: z.coerce.number().int().min(1).max(ACTIVITY_LOG_MAX_LIMIT).optional(),
  before: z.string().min(1).max(2_000).optional(),
});

type Params = z.infer<typeof PARAMS>;

/** The parameters the read takes, by name. */
const PARAM_NAMES = Object.keys(PARAMS.shape) as (keyof Params)[];

/** The parameters that ask for agents. */
const AGENT_PARAMS = ["agent", "session", "agents", "for", "door"] as const;

/** The known values of a comma-separated list, unknown ones ignored. */
function listOf<T extends string>(
  raw: string | undefined,
  known: (value: string) => value is T
): T[] {
  if (raw === undefined) return [];
  const values = raw
    .split(",")
    .map(value => value.trim())
    .filter(known);
  return [...new Set(values)];
}

const isSource = (value: string): value is ActivitySource =>
  (ACTIVITY_SOURCES as readonly string[]).includes(value);

/** `kind:rest` split at the first colon, or undefined. */
function prefixed(raw: string): [string, string] | undefined {
  const at = raw.indexOf(":");
  if (at <= 0 || at === raw.length - 1) return undefined;
  return [raw.slice(0, at), raw.slice(at + 1)];
}

/** A value of a typed filter, refused when it is not one a row could hold. */
function storableOrRefuse(value: string, path: string): string {
  if (!storable.safeParse(value).success) {
    throw validation(path, "Not a value the activity log records.");
  }
  return value;
}

/** What `who` takes, as its refusal says. */
const WHO_FORM = "Name a person as user:<id>, or an API key as key:<id>.";

/**
 * The person or key `who` names. A value of another form is refused, naming
 * the filter, rather than dropped: a dropped filter would answer with every
 * row the reader may see, as though they had asked for all of them.
 */
function whoOf(raw: string | undefined): ActivityLogQuery["who"] {
  if (raw === undefined) return undefined;
  const split = prefixed(raw);
  if (!split) throw validation("who", WHO_FORM);
  const [kind, id] = split;
  if (kind !== "user" && kind !== "key") throw validation("who", WHO_FORM);
  return { kind, id: storableOrRefuse(id, "who") };
}

/** What `target` takes, as its refusal says. */
const TARGET_FORM =
  "Name a target as collection:<slug>, entry:<collection>:<id>, single:<slug>, settings:<area>, user:<id>, role:<id> or key:<id>.";

/**
 * The target `target` names. A value of another form, or of a kind of target
 * this version does not know, is refused, naming the filter, rather than
 * dropped (see `whoOf`).
 */
function targetOf(raw: string | undefined): ActivityTarget | undefined {
  if (raw === undefined) return undefined;
  const split = prefixed(raw);
  if (!split) throw validation("target", TARGET_FORM);
  const [kind, rest] = split;
  switch (kind) {
    case "collection":
    case "single":
      return { kind, slug: storableOrRefuse(rest, "target") };
    case "settings":
      return { kind, area: storableOrRefuse(rest, "target") };
    case "entry": {
      const entry = prefixed(rest);
      if (!entry) throw validation("target", TARGET_FORM);
      return {
        kind,
        slug: storableOrRefuse(entry[0], "target"),
        id: storableOrRefuse(entry[1], "target"),
      };
    }
    case "user":
    case "role":
    case "key":
      return { kind, id: storableOrRefuse(rest, "target") };
    default:
      throw validation("target", TARGET_FORM);
  }
}

/** One field's refusal, as a validation error lists it. */
function invalid(path: string, message: string, code = "INVALID") {
  return { path, code, message };
}

function validation(path: string, message: string): NextlyError {
  return NextlyError.validation({ errors: [invalid(path, message)] });
}

/** The parameters `params` holds, each checked; refuses any that cannot be. */
function paramsOf(params: URLSearchParams): Params {
  const given = Object.fromEntries(
    PARAM_NAMES.map(name => [name, params.get(name) ?? undefined])
  );
  const checked = PARAMS.safeParse(given);
  if (checked.success) return checked.data;
  throw NextlyError.validation({
    errors: checked.error.issues.map(issue =>
      invalid(String(issue.path[0] ?? ""), issue.message)
    ),
  });
}

/** The running plugins' filters `params` asks for. */
function pluginFiltersOf(
  params: URLSearchParams,
  context: ActivityLogQueryContext
): ActivityLogQuery["plugin"] {
  return context.pluginFilters.flatMap(filter => {
    const value = params.get(filter.name);
    return value === null
      ? []
      : [
          {
            name: filter.name,
            column: filter.column,
            value: storableOrRefuse(value, filter.name),
          },
        ];
  });
}

/** Whether a query asks for agents, by any of the agent filter's parameters. */
function asksForAgents(
  p: Params,
  sources: readonly ActivitySource[],
  plugin: ActivityLogQuery["plugin"]
): boolean {
  return (
    sources.includes("agents") ||
    plugin.length > 0 ||
    AGENT_PARAMS.some(name => p[name] !== undefined)
  );
}

/** The date, who, target and action filters `p` asks for. */
function narrowingFieldsOf(p: Params): Partial<ActivityLogQuery> {
  // An action is never dropped: one this version names is read by its word,
  // and any other as the exact kind a row records, so a removed plugin's
  // rows are still found by it, and an action no row holds finds none. An
  // empty one names nothing, and is refused rather than read as no filter.
  if (p.action === "") {
    throw validation("action", "Name an action, or leave the filter out.");
  }
  const action = p.action;
  const who = whoOf(p.who);
  const target = targetOf(p.target);
  return {
    ...(p.from ? { from: p.from } : {}),
    ...(p.to ? { to: p.to } : {}),
    ...(who ? { who } : {}),
    ...(target ? { target } : {}),
    ...(action ? { action } : {}),
  };
}

/** The agent filter's fields `p` asks for. */
function agentFieldsOf(p: Params): Partial<ActivityLogQuery> {
  return {
    ...(p.agent === undefined ? {} : { agentName: p.agent }),
    ...(p.session === undefined ? {} : { agentSessionId: p.session }),
    ...(p.agents === undefined ? {} : { agentsOnly: true }),
    ...(p.for === undefined ? {} : { agentsFor: p.for }),
    ...(p.door === undefined ? {} : { door: p.door }),
  };
}

/**
 * The query `params` ask for. Refuses a malformed value of a known
 * parameter, and agents while AI is turned off; ignores an unknown parameter
 * and an unknown value of a list.
 */
export function parseActivityLogQuery(
  params: URLSearchParams,
  context: ActivityLogQueryContext
): ActivityLogQuery {
  const p = paramsOf(params);
  const sources = listOf(p.source, isSource);
  const plugin = pluginFiltersOf(params, context);
  if (context.aiOff && asksForAgents(p, sources, plugin)) {
    throw NextlyError.validation({
      errors: [
        invalid(
          "source",
          "AI is turned off for this site, so the activity log has no agent filter.",
          "AI_OFF"
        ),
      ],
    });
  }
  return {
    types: listOf(p.type, isActivityType),
    sources,
    ...narrowingFieldsOf(p),
    ...agentFieldsOf(p),
    plugin,
    limit: p.limit ?? ACTIVITY_LOG_DEFAULT_LIMIT,
    ...(p.before === undefined ? {} : { before: p.before }),
  };
}

/**
 * The query without its paging, in one fixed spelling: what a cursor is bound
 * to, so a page's cursor cannot be read under other filters.
 */
export function filtersDigestInput(query: ActivityLogQuery): string {
  const { limit: _limit, before: _before, ...filters } = query;
  return JSON.stringify(filters, (_key, value: unknown) =>
    value instanceof Date ? value.toISOString() : value
  );
}

// ----------------------------------------------------- conditions per trail --

const eq = (column: string, value: string) => ({
  column,
  op: "=" as const,
  value,
});

/** A settings change: stated so, or from before rows stated their kind. */
const settingsRow = {
  or: [
    { column: "subjectKind", op: "=" as const, value: "settings" },
    {
      and: [
        { column: "subjectKind", op: "IS NULL" as const },
        {
          column: "collection",
          op: "IN" as const,
          value: [...SETTINGS_ACTIVITY_NAMESPACES],
        },
      ],
    },
  ],
};

/** Not a settings change. `collection` is never NULL. */
const notSettingsRow = {
  and: [
    {
      or: [
        { column: "subjectKind", op: "IS NULL" as const },
        { column: "subjectKind", op: "!=" as const, value: "settings" },
      ],
    },
    {
      or: [
        { column: "subjectKind", op: "IS NOT NULL" as const },
        {
          column: "collection",
          op: "NOT IN" as const,
          value: [...SETTINGS_ACTIVITY_NAMESPACES],
        },
      ],
    },
  ],
};

/** A collection's row: stated so, or from before rows stated their kind. */
const collectionRow = {
  or: [
    { column: "subjectKind", op: "IS NULL" as const },
    { column: "subjectKind", op: "=" as const, value: "collection" },
  ],
};

/**
 * The facts a security row names its target by, as the read's target reader
 * (`securityTargetOf`) reads them: a collection or Single by its slug, an
 * entry by its collection and its id.
 */
const TARGET_FACTS = {
  collection: [["collection"]],
  single: [["single"]],
  entry: [["collection"], ["entryId", "id"]],
} as const satisfies Record<string, readonly (readonly string[])[]>;

/** Whether `facts` hold one of each group of `TARGET_FACTS[kind]`. */
function namesTarget(
  kind: keyof typeof TARGET_FACTS,
  facts: ReadonlySet<string>
): boolean {
  return TARGET_FACTS[kind].every(group => group.some(fact => facts.has(fact)));
}

/**
 * The security rows that can name a target of `kind`: those of core's kinds
 * whose declared facts hold one of each group of `TARGET_FACTS`, read from
 * the declarations, and those of every kind core does not declare. A
 * plugin's rows keep the facts they were written with, whether the plugin
 * still runs, was removed, or has since narrowed what its kind may carry, so
 * the database leaves them to the refinement in memory rather than judge
 * them by any declaration now.
 */
function candidatesOf(kind: keyof typeof TARGET_FACTS): Condition {
  const core = Object.keys(SECURITY_KINDS);
  const named = Object.entries(SECURITY_KINDS)
    .filter(([, declared]) =>
      namesTarget(kind, new Set<string>(declared.facts))
    )
    .map(([name]) => name);
  return allOf({
    or: [
      ...(named.length > 0 ? [kindIn(named)] : []),
      { column: "kind", op: "NOT IN" as const, value: core },
    ],
  });
}

const ROLE_TARGET_KINDS: readonly SecurityKind[] = [
  "role-assigned",
  "role-revoked",
];
const KEY_TARGET_KINDS: readonly SecurityKind[] = [
  "api-key-created",
  "api-key-updated",
  "api-key-revoked",
];

const kindIn = (kinds: readonly string[]) => ({
  column: "kind",
  op: "IN" as const,
  value: [...kinds],
});

function actionCondition(trail: ActivityTrail, action: string): Condition {
  if (action === "refused") return allOf(eq("approvalDecision", "refused"));
  const event = (CONTENT_EVENTS as readonly string[]).includes(action);
  if (trail === "security") {
    // Every other action word is the activity log's; a security kind is the
    // security log's.
    return event || (ACTIVITY_ACTIONS as readonly string[]).includes(action)
      ? null
      : allOf(eq("kind", action));
  }
  if (event) {
    const stored = { created: "create", deleted: "delete" }[
      action as "created" | "deleted"
    ];
    // A save, a publish and an unpublish are each an update, told apart by
    // the marks the row carries: narrowed here, told apart in `refines`.
    return allOf(eq("action", stored ?? "update"), notSettingsRow);
  }
  switch (action) {
    case "read":
      return allOf(eq("action", "read"));
    case "settings":
      return allOf(settingsRow, {
        column: "action",
        op: "!=",
        value: "read",
      });
    case "run":
      return allOf(eq("action", "run"));
    default:
      return null;
  }
}

function targetCondition(
  trail: ActivityTrail,
  target: ActivityTarget
): Condition {
  if (trail === "activity") {
    switch (target.kind) {
      case "collection":
        return allOf(eq("collection", target.slug), collectionRow);
      case "entry":
        return allOf(
          eq("collection", target.slug),
          eq("entryId", target.id),
          collectionRow
        );
      case "single":
        return allOf(
          eq("collection", target.slug),
          eq("subjectKind", "single")
        );
      case "settings":
        return isSettingsActivityNamespace(target.area)
          ? allOf(eq("collection", target.area), settingsRow)
          : null;
      default:
        // People, roles and keys are recorded on the security log.
        return null;
    }
  }
  switch (target.kind) {
    case "collection":
    case "entry":
    case "single":
      return candidatesOf(target.kind);
    case "user":
      return allOf(eq("targetUserId", target.id));
    case "role":
      return allOf(kindIn(ROLE_TARGET_KINDS));
    case "key":
      return allOf(kindIn(KEY_TARGET_KINDS));
    default:
      return null;
  }
}

function whoCondition(
  trail: ActivityTrail,
  who: NonNullable<ActivityLogQuery["who"]>
): Condition {
  if (who.kind === "user") return personCondition(trail, who.id);
  // A key's own id is the actor on the activity log; on the security log
  // the actor is the key's maker, and the key is named in the row's facts.
  return trail === "activity"
    ? allOf(eq("userId", who.id), apiKeyActorCondition(trail))
    : allOf(apiKeyActorCondition(trail));
}

/** An agent's row: by its name, or, where that was dropped, by its session. */
const anAgent = {
  or: [
    { column: "agentName", op: "IS NOT NULL" as const },
    { column: "agentSessionId", op: "IS NOT NULL" as const },
  ],
};

/**
 * The condition `query` and `narrowing` put on trail `trail`'s rows: `null`
 * when no row of it could match, so it is not read at all.
 */
export function trailCondition(
  trail: ActivityTrail,
  query: ActivityLogQuery,
  narrowing: ActivityRowNarrowing
): Condition {
  const { from, to } = query;
  const agentFor =
    query.agentsFor === undefined
      ? undefined
      : allOf(anAgent, personCondition(trail, query.agentsFor) ?? undefined);
  return allOf(
    narrowingCondition(trail, narrowing),
    query.types.length > 0 ? typeCondition(trail, query.types) : undefined,
    query.sources.length > 0
      ? sourceCondition(trail, query.sources)
      : undefined,
    from ? { column: "createdAt", op: ">=", value: from } : undefined,
    to ? { column: "createdAt", op: "<=", value: to } : undefined,
    query.who ? whoCondition(trail, query.who) : undefined,
    query.target ? targetCondition(trail, query.target) : undefined,
    query.action ? actionCondition(trail, query.action) : undefined,
    query.agentName ? eq("agentName", query.agentName) : undefined,
    query.agentSessionId
      ? eq("agentSessionId", query.agentSessionId)
      : undefined,
    query.agentsOnly ? anAgent : undefined,
    agentFor,
    query.door ? eq("door", query.door) : undefined,
    ...query.plugin.map(filter => eq(filter.column, filter.value))
  );
}

// ------------------------------------------------------ in-memory refinement --

/** Text from metadata, or undefined. */
function textIn(
  metadata: Record<string, unknown> | null,
  key: string
): string | undefined {
  const value = metadata?.[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * Whether a row the database matched also meets the parts of `query` no
 * column holds: whether an update was a save, a publish or an unpublish
 * (marks in the row's metadata), and the targets and keys a security row
 * names only in its facts. The database has already narrowed the rows to
 * those that could; this decides the rest, over that small set.
 */
export function meetsRefinements(
  entry: ActivityLogRow,
  query: ActivityLogQuery
): boolean {
  if (entry.source === "activity") return eventMatches(entry.row, query);
  const metadata = activityMetadataOf(entry.row.metadata);
  return (
    actingKeyMatches(String(entry.row.kind), metadata, query) &&
    (query.target === undefined || targetInFacts(query.target, metadata))
  );
}

/**
 * Whether a row as the reader is shown it still carries the entry `query`
 * asks for, when it asks for one. The database and `meetsRefinements` match
 * the stored row, but a row redacted for its reader has lost its entry, and
 * finding it by that entry would tell the reader which entry it was about.
 * Read after the rows are judged, on what they show.
 */
export function keepsTarget(
  entry: ActivityLogRow,
  query: ActivityLogQuery
): boolean {
  const target = query.target;
  if (target?.kind !== "entry") return true;
  if (entry.source === "activity") {
    return (
      entry.row.collection === target.slug && entry.row.entryId === target.id
    );
  }
  return targetInFacts(target, activityMetadataOf(entry.row.metadata));
}

/** The actions an update is told apart by: the event its marks name. */
const UPDATE_EVENTS: readonly string[] = ["saved", "published", "unpublished"];

/** Whether an activity row's event is the one `query` asks for, if it asks for one. */
function eventMatches(
  row: Record<string, unknown>,
  query: ActivityLogQuery
): boolean {
  if (query.action === undefined || !UPDATE_EVENTS.includes(query.action)) {
    return true;
  }
  const event = activityEventOf({
    action: row.action,
    metadata: activityMetadataOf(row.metadata),
    subjectKind: row.subjectKind,
    collection: row.collection,
  });
  return event === query.action;
}

/**
 * Whether a security row was done with the API key `query` asks for, if it
 * asks for one. On a row about a key, `apiKeyId` names that key and
 * `actorApiKeyId` the key that acted; on any other row `apiKeyId` names the
 * key that acted.
 */
function actingKeyMatches(
  kind: string,
  metadata: Record<string, unknown> | null,
  query: ActivityLogQuery
): boolean {
  if (query.who?.kind !== "key") return true;
  const acted = (KEY_TARGET_KINDS as readonly string[]).includes(kind)
    ? textIn(metadata, "actorApiKeyId")
    : textIn(metadata, "apiKeyId");
  return acted === query.who.id;
}

/** Whether a security row's facts name `target`. */
function targetInFacts(
  target: ActivityTarget,
  metadata: Record<string, unknown> | null
): boolean {
  switch (target.kind) {
    case "collection":
      return textIn(metadata, "collection") === target.slug;
    case "entry":
      return (
        textIn(metadata, "collection") === target.slug &&
        (textIn(metadata, "entryId") ?? textIn(metadata, "id")) === target.id
      );
    case "single":
      return textIn(metadata, "single") === target.slug;
    case "role":
      return textIn(metadata, "roleId") === target.id;
    case "key":
      return textIn(metadata, "apiKeyId") === target.id;
    default:
      return true;
  }
}
