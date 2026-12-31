import {
  defineOperation,
  NextlyError,
  type OperationAICaller,
  type OperationDefinition,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { USE_PERMISSION } from "../../bulk/access";
import type { AIRuntime } from "../../runtime";
import {
  acceptSuggestion,
  dismissSuggestion,
  SEEN,
  suggestionToAccept,
  suggestionToDismiss,
  type Decider,
} from "../../suggestions/decide";
import { shownSuggestions } from "../../suggestions/shown";
import { suggestionsOf, type SuggestionSite } from "../../suggestions/started";
import { waitingFor } from "../../suggestions/store";
import { aiCallerOf } from "../caller";

/** What the suggestions reach; refused before the plugin started, which a running site's never is. */
function siteOf(runtime: AIRuntime): SuggestionSite {
  const site = suggestionsOf(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-suggestions-not-started" },
    });
  }
  return site;
}

/** Who decides: themselves only where no key and no agent acts for them. */
async function deciderOf(caller: OperationAICaller): Promise<Decider> {
  return {
    identity: await caller.identity(),
    inPerson: caller.apiKeyId === undefined && caller.agent === null,
  };
}

const SUGGESTION_ID = z
  .string()
  .min(1)
  .max(36)
  .describe("The suggestion, by its id");

const SUGGESTION = z.object({
  id: z.string(),
  collection: z.string(),
  entryId: z.string(),
  field: z.string(),
  proposed: z.unknown(),
  current: z.unknown(),
  currentHash: z.string(),
  state: z.enum(["waiting", "outdated"]),
  goesLive: z.boolean(),
  madeBy: z.unknown(),
  createdAt: z.string(),
});

const EFFECTS = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
} as const;

/** What a decision's plan counts: the one suggestion it is about. */
const summaryOf = (action: string, { field }: { readonly field: string }) => ({
  action,
  count: 1,
  unit: { one: "AI suggestion", other: "AI suggestions" },
  detail: field,
});

/** Each asks for "Use AI"; what a person may see and change is asked of the entry, as the routes ask it. */
const USE = { kind: "permission", name: USE_PERMISSION } as const;

/**
 * The suggestions' operations: what waits beside one entry, and accepting or
 * dismissing one of them. None asks a model for anything.
 *
 * A person alone accepts. The accept is an act kept for a person, so a door
 * refuses it to every agent pass and API key before anything is read; it asks
 * again itself; and it runs only through a site's command door, since on this
 * machine nothing tells a person at the keyboard from an agent.
 */
export function suggestionOperations(
  runtime: AIRuntime
): OperationDefinition[] {
  const list = defineOperation({
    id: "ai.suggestions.list",
    version: 1,
    command: ["ai", "suggestions", "list"],
    aliases: [],
    summary: "List what AI suggests for one entry",
    description:
      "Lists the AI suggestions waiting beside one entry's fields that you are shown, newest first, each with the field's value now and the hash an accept says back. Changes nothing.",
    input: z.strictObject({
      collection: z.string().min(1).max(100),
      id: z.string().min(1).max(64).describe("The entry, by its id"),
    }),
    output: z.object({
      items: z.array(SUGGESTION),
      meta: z.object({
        limit: z.number(),
        next: z.null(),
        total: z.number(),
        truncated: z.literal(false),
      }),
    }),
    level: "read",
    showsSiteData: true,
    effects: EFFECTS,
    doors: ["local", "site"],
    permission: USE,
    dryRun: false,
    long: false,
    examples: [
      {
        summary: "What waits beside one post",
        input: { collection: "posts", id: "<entry-id>" },
      },
    ],
    exitCodes: [],
    stability: "experimental",
    run: async (context, { collection, id }) => {
      const identity = await aiCallerOf(context).identity();
      const { db } = siteOf(runtime);
      const entry = { collection, entryId: id };
      const shown = await shownSuggestions(
        identity,
        entry,
        await waitingFor(db, entry)
      );
      return {
        items: shown.map(({ view }) => view),
        // One per field at most, so one page holds them all. It counts what it
        // answers, and nothing it left out.
        meta: {
          limit: Math.max(1, shown.length),
          next: null,
          total: shown.length,
          truncated: false as const,
        },
      };
    },
  });

  const accept = defineOperation({
    id: "ai.suggestions.accept",
    version: 1,
    command: ["ai", "suggestions", "accept"],
    aliases: [],
    summary: "Accept an AI suggestion, as a person",
    description:
      "Puts an AI suggestion's value in its field, as the person's own draft. Kept for a person: refused to every agent and API key. Never publishes a draft. An entry that keeps no drafts takes it live at once, which the accept has to say it knows (goesLive), and which a site that isn't on this machine refuses here, as it needs a safety copy first.",
    input: z.strictObject({ id: SUGGESTION_ID, ...SEEN }),
    output: z.object({
      id: z.string(),
      keptBack: z.array(z.string()),
      live: z.boolean(),
    }),
    positional: ["id"],
    // A person's decision, so it is asked about before it is sent to a site.
    level: "change",
    effects: { ...EFFECTS, destroys: true, idempotent: false },
    doors: ["site"],
    personOnly: true,
    permission: USE,
    dryRun: true,
    long: false,
    examples: [
      {
        summary: "Accept one, as it was listed",
        input: { id: "<suggestion-id>", seenHash: "0".repeat(64) },
      },
    ],
    exitCodes: [],
    stability: "experimental",
    plan: async (context, { id, ...seen }) => {
      const { row, found } = await suggestionToAccept(
        siteOf(runtime),
        await deciderOf(aiCallerOf(context)),
        id,
        seen
      );
      const place = `"${row.field}" of ${row.collection}/${row.entryId}`;
      return {
        steps: [
          found.goesLive
            ? `Put the suggested value in ${place}, live at once: this entry keeps no drafts`
            : `Put the suggested value in ${place}, as your draft`,
        ],
        triggers: [],
        target: { id: row.id, ...seen, goesLive: found.goesLive },
        // A draft's earlier value stays in the entry's history; a live one of
        // an entry that keeps none is gone.
        removesForGood: found.goesLive,
        summary: summaryOf("Accept", row),
      };
    },
    run: async (context, { id, ...seen }) => {
      const { keptBack, ...accepted } = await acceptSuggestion(
        siteOf(runtime),
        await deciderOf(aiCallerOf(context)),
        id,
        seen
      );
      return { ...accepted, keptBack: [...keptBack] };
    },
  });

  const dismiss = defineOperation({
    id: "ai.suggestions.dismiss",
    version: 1,
    command: ["ai", "suggestions", "dismiss"],
    aliases: [],
    summary: "Dismiss an AI suggestion",
    description:
      "Takes an AI suggestion away; the field stays as it is. An agent or an API key dismisses only those made for its own person.",
    input: z.strictObject({ id: SUGGESTION_ID }),
    output: z.object({ id: z.string() }),
    positional: ["id"],
    level: "draft",
    effects: { ...EFFECTS, destroys: true, idempotent: false },
    doors: ["local", "site"],
    permission: USE,
    dryRun: true,
    long: false,
    examples: [{ summary: "Dismiss one", input: { id: "<suggestion-id>" } }],
    exitCodes: [],
    stability: "experimental",
    plan: async (context, { id }) => {
      const row = await suggestionToDismiss(
        siteOf(runtime),
        await deciderOf(aiCallerOf(context)),
        id
      );
      return {
        steps: [
          `Take away the suggestion for "${row.field}" of ${row.collection}/${row.entryId}. The field stays as it is`,
        ],
        triggers: [],
        target: { id: row.id },
        // A proposal nobody took up: running its task again makes another.
        removesForGood: false,
        summary: summaryOf("Dismiss", row),
      };
    },
    run: async (context, { id }) =>
      dismissSuggestion(
        siteOf(runtime),
        await deciderOf(aiCallerOf(context)),
        id
      ),
  });

  return [list, accept, dismiss];
}
