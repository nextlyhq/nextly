import type {
  PluginAuditKindDeclaration,
  PluginContext,
} from "@nextlyhq/plugin-sdk";

import type { SuggestionRow } from "./store";

/** The activity-log kinds a suggestion writes, each under the package's slug. */
export const SUGGESTION_KINDS = {
  made: "nextlyhq-plugin-ai.suggestion-made",
  accepted: "nextlyhq-plugin-ai.suggestion-accepted",
  dismissed: "nextlyhq-plugin-ai.suggestion-dismissed",
  replaced: "nextlyhq-plugin-ai.suggestion-replaced",
} as const;

const FACTS = [
  "madeBy",
  "task",
  "collection",
  "entryId",
  "field",
  "suggestionId",
];

/**
 * Each kind, with the metadata its rows may carry: names and ids, never what
 * was proposed. A row is told to whoever may read its entry, as core's are.
 */
export const SUGGESTION_AUDIT_KINDS: PluginAuditKindDeclaration[] = [
  {
    kind: SUGGESTION_KINDS.made,
    type: "content",
    label: "AI suggestion made",
    metadataKeys: FACTS,
    heldToEntry: true,
  },
  {
    kind: SUGGESTION_KINDS.accepted,
    type: "content",
    label: "AI suggestion accepted",
    metadataKeys: FACTS,
    heldToEntry: true,
  },
  {
    kind: SUGGESTION_KINDS.dismissed,
    type: "content",
    label: "AI suggestion dismissed",
    metadataKeys: FACTS,
    heldToEntry: true,
  },
  {
    kind: SUGGESTION_KINDS.replaced,
    type: "content",
    label: "AI suggestion replaced",
    metadataKeys: FACTS,
    heldToEntry: true,
  },
];

/** The longest name a line quotes whole, so the line fits the log. */
const NAME_MAX = 80;
const cut = (name: string): string =>
  name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1)}…` : name;

/**
 * What made a suggestion or a draft, in the log's words, beside the person it
 * was made for: `AI (alt-text, gpt-5-mini)`, or `Docs Agent, using the site's AI` where
 * an agent acted for them.
 */
export function madeByWords(
  made: Pick<SuggestionRow, "taskName" | "model" | "agentId" | "agentName">
): string {
  return made.agentId === null
    ? `AI (${cut(made.taskName)}, ${cut(made.model ?? "unknown model")})`
    : `${cut(made.agentName ?? made.agentId)}, using the site's AI`;
}

/** Writes one line about a suggestion, as the person it was made for, who decided on it, or whose run replaced it. */
export async function writeSuggestionLine(
  audit: PluginContext["audit"],
  kind: (typeof SUGGESTION_KINDS)[keyof typeof SUGGESTION_KINDS],
  actorUserId: string | null,
  suggestion: Pick<
    SuggestionRow,
    | "id"
    | "taskOwner"
    | "taskName"
    | "model"
    | "agentId"
    | "agentName"
    | "collection"
    | "entryId"
    | "field"
  >,
  request?: Request
): Promise<void> {
  await audit?.write({
    kind,
    actorUserId,
    ...(request === undefined ? {} : { request }),
    metadata: {
      madeBy: madeByWords(suggestion),
      task: `${suggestion.taskOwner}/${suggestion.taskName}`,
      collection: suggestion.collection,
      entryId: suggestion.entryId,
      field: suggestion.field,
      suggestionId: suggestion.id,
    },
  });
}
