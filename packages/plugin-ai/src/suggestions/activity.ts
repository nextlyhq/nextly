import type {
  PluginAuditKindDeclaration,
  PluginContext,
} from "@nextlyhq/plugin-sdk";

import type { AIAttribution } from "./attribution";
import { aiMadeByWords } from "./words";

/*
 * Every kind begins with the package's slug in the activity log, as core
 * requires of a plugin's kinds (`@nextlyhq/plugin-ai` → `nextlyhq-plugin-ai`).
 */

/** The activity-log kinds suggestions and drafts write. */
export const SUGGESTION_AUDIT_KINDS = {
  made: "nextlyhq-plugin-ai.suggestion-made",
  draft: "nextlyhq-plugin-ai.draft-written",
  accepted: "nextlyhq-plugin-ai.suggestion-accepted",
  dismissed: "nextlyhq-plugin-ai.suggestion-dismissed",
} as const;

/**
 * The facts a row carries: where the result went and what made it, never the
 * proposed value, the field's content or anything a model was sent. The
 * person is the row's actor (the one it ran for, or who accepted or
 * dismissed), so erasing them reaches the row, and their name is never
 * copied into its facts.
 */
const FACTS = [
  "collection",
  "entryId",
  "field",
  "language",
  "suggestionId",
  "runId",
  "taskOwner",
  "task",
  "model",
  "provider",
  "agentId",
  "agent",
  "startedBy",
  "via",
] as const;

type Fact = (typeof FACTS)[number];

/** Every kind suggestions and drafts write, for the plugin's declaration. */
export const SUGGESTION_AUDIT_KIND_DECLARATIONS: PluginAuditKindDeclaration[] =
  [
    {
      kind: SUGGESTION_AUDIT_KINDS.made,
      type: "content",
      label: "AI suggestion made",
      metadataKeys: [...FACTS],
    },
    {
      kind: SUGGESTION_AUDIT_KINDS.draft,
      type: "content",
      label: "AI draft written",
      metadataKeys: [...FACTS],
    },
    {
      kind: SUGGESTION_AUDIT_KINDS.accepted,
      type: "content",
      label: "AI suggestion accepted",
      metadataKeys: [...FACTS],
    },
    {
      kind: SUGGESTION_AUDIT_KINDS.dismissed,
      type: "content",
      label: "AI suggestion dismissed",
      metadataKeys: [...FACTS],
    },
  ];

/** Where an AI result went, for a row's facts. */
export interface ResultPlace {
  readonly collection: string;
  readonly entryId: string;
  readonly field: string;
  readonly language: string | null;
  readonly suggestionId?: string;
}

/** A row's facts, as a row of these kinds stores them. */
export type AIActivityFacts = Partial<Record<Fact, string>>;

/** The facts of a row about `attribution`'s result at `place`. */
export function factsOf(
  attribution: AIAttribution,
  place: ResultPlace,
  via?: "session" | "api-key"
): AIActivityFacts {
  const facts: AIActivityFacts = {
    collection: place.collection,
    entryId: place.entryId,
    field: place.field,
    ...(place.language === null ? {} : { language: place.language }),
    ...(place.suggestionId === undefined
      ? {}
      : { suggestionId: place.suggestionId }),
    ...(attribution.runId === null ? {} : { runId: attribution.runId }),
    taskOwner: attribution.task.owner,
    task: attribution.task.name,
    ...(attribution.model === null ? {} : { model: attribution.model }),
    ...(attribution.provider === null
      ? {}
      : { provider: attribution.provider }),
    ...(attribution.agent === null
      ? {}
      : {
          agentId: attribution.agent.id,
          ...(attribution.agent.name === null
            ? {}
            : { agent: attribution.agent.name }),
        }),
    ...(attribution.startedBy === null
      ? {}
      : { startedBy: attribution.startedBy }),
    ...(via === undefined ? {} : { via }),
  };
  return facts;
}

/**
 * @experimental A row's line, as the activity log words it: who made the AI
 * result it is about (`AI (<task>, <model>) for <person>`, or `<agent> for
 * <person>, using the site's AI`), read from the row's facts and the name of
 * its actor, the person it ran for. Null facts that name no task are not one
 * of these rows.
 */
export function activityWords(
  facts: Readonly<Record<string, unknown>>,
  person: string | null
): string | null {
  const text = (key: Fact): string | null => {
    const value = facts[key];
    return typeof value === "string" ? value : null;
  };
  const task = text("task");
  if (task === null) return null;
  const agentId = text("agentId");
  return aiMadeByWords(
    {
      task: { owner: text("taskOwner") ?? "", name: task, version: null },
      model: text("model"),
      agent: agentId === null ? null : { id: agentId, name: text("agent") },
    },
    person
  );
}

/**
 * Writes one row of `kind` as `actorUserId`, best effort: the activity log
 * never throws, and a row it couldn't write never undoes the act it is about.
 */
export async function writeActivity(
  audit: PluginContext["audit"],
  kind: (typeof SUGGESTION_AUDIT_KINDS)[keyof typeof SUGGESTION_AUDIT_KINDS],
  actorUserId: string | null,
  facts: AIActivityFacts,
  request?: Request
): Promise<void> {
  await audit?.write({
    kind,
    actorUserId,
    ...(request === undefined ? {} : { request }),
    metadata: facts,
  });
}
