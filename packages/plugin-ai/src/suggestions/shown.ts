import {
  aiSuggestionsShownTo,
  type AISuggestionShown,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { contentHashOf } from "./hash";
import type { SuggestionRow } from "./store";

/** @experimental What made a suggestion: the task, the model that answered, and who it was made for. */
export interface AISuggestionMadeBy {
  readonly task: {
    readonly owner: string;
    readonly name: string;
    readonly version: number | null;
  };
  readonly provider: string | null;
  readonly model: string | null;
  /** The person the run acted for, by id. */
  readonly personId: string | null;
  /** The agent acting for them, where one did. */
  readonly agent: { readonly id: string; readonly name: string | null } | null;
  readonly runId: string | null;
}

/** @experimental A suggestion as a route answers it, beside its field's value now. */
export interface AISuggestionView {
  readonly id: string;
  readonly collection: string;
  readonly entryId: string;
  readonly field: string;
  readonly proposed: unknown;
  /** The field's value as it stands, any waiting draft in place, and its hash. */
  readonly current: unknown;
  readonly currentHash: string;
  /** `outdated` once the field isn't what it was when the suggestion was made. */
  readonly state: "waiting" | "outdated";
  /**
   * Whether a person's accept is live at once: the entry keeps no draft of a
   * change. An accept has to say it back, so a screen says it first.
   */
  readonly goesLive: boolean;
  readonly madeBy: AISuggestionMadeBy;
  readonly createdAt: string;
}

/** A stored suggestion's proposed value, out of the object it is kept in. */
export const proposedOf = (row: SuggestionRow): unknown =>
  (row.proposedValue as { value?: unknown } | null)?.value ?? null;

/** One field a suggestion was made from, as it is kept. */
interface ReadField {
  field: string;
  mark: string;
}

const READS: z.ZodType<ReadField[]> = z.array(
  z.object({ field: z.string(), mark: z.string() })
);

/**
 * The fields a suggestion was made from, as it was kept. A row that doesn't
 * say answers undefined, and is shown to nobody.
 */
export function readFieldsOf(row: SuggestionRow): ReadField[] | undefined {
  return READS.safeParse(row.readFields).data;
}

/**
 * Of `rows`, one entry's suggestions, those the route's caller is shown, each
 * beside its field's value now. Core judges each for them; one they aren't to
 * be told of is left out without a word.
 */
export async function shownSuggestions(
  ctx: PluginRouteContext,
  entry: { readonly collection: string; readonly entryId: string },
  rows: readonly SuggestionRow[]
): Promise<{ row: SuggestionRow; view: AISuggestionView }[]> {
  if (ctx.caller === null) return [];
  const asked = rows.flatMap(row => {
    const reads = readFieldsOf(row);
    return reads === undefined ? [] : [{ row, reads }];
  });
  const answers = await aiSuggestionsShownTo(
    await ctx.caller.identity(),
    { collection: entry.collection, id: entry.entryId },
    asked.map(({ row, reads }) => ({
      field: row.field,
      proposed: proposedOf(row),
      reads,
      madeFor: row.personId,
    }))
  );
  return asked.flatMap(({ row }, at) => {
    const shown = answers[at];
    return shown ? [{ row, view: viewOf(row, shown) }] : [];
  });
}

function viewOf(
  row: SuggestionRow,
  { current, goesLive }: AISuggestionShown
): AISuggestionView {
  const currentHash = contentHashOf(current);
  return {
    id: row.id,
    collection: row.collection,
    entryId: row.entryId,
    field: row.field,
    proposed: proposedOf(row),
    current,
    currentHash,
    state: currentHash === row.contentHash ? "waiting" : "outdated",
    goesLive,
    madeBy: {
      task: {
        owner: row.taskOwner,
        name: row.taskName,
        version: row.taskVersion,
      },
      provider: row.provider,
      model: row.model,
      personId: row.personId,
      agent:
        row.agentId === null ? null : { id: row.agentId, name: row.agentName },
      runId: row.runId,
    },
    createdAt: row.createdAt.toISOString(),
  };
}
