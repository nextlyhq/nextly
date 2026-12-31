import { NextlyError } from "@nextlyhq/plugin-sdk";

import { newRunId } from "../ledger/run-id";
import type {
  AnsweredBy,
  KeptSuggestion,
  PipelineRun,
} from "../pipeline/types";
import type { AIRuntime } from "../runtime";

import { SUGGESTION_KINDS, writeSuggestionLine } from "./activity";
import { contentHashOf } from "./hash";
import { suggestionsOf, type SuggestionSite } from "./started";
import { keepSuggestion } from "./store";

/** The longest agent name kept, as the table holds it. */
const AGENT_NAME_MAX = 191;

/** The started site suggestions are kept in, or the refusal of a run asked before it. */
export function suggestionSiteOf(runtime: AIRuntime): SuggestionSite {
  const site = suggestionsOf(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-suggestions-not-started" },
    });
  }
  return site;
}

/**
 * Keeps a run's result as a suggestion beside its field: the value core made
 * of `checked`, the hash the field had when the run was admitted, so an edit
 * made while the model answered leaves the suggestion outdated, the fields it
 * was made from, and what made it. One waiting for the same field is replaced.
 * One activity line says it was made, and one what it replaced, as the person
 * of this run; the suggestion stands without them.
 */
export async function keepRunSuggestion(
  run: PipelineRun,
  checked: unknown,
  answeredBy: AnsweredBy,
  runtime: AIRuntime
): Promise<KeptSuggestion> {
  const { request, task } = run;
  const place = request.suggestion;
  if (place === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-suggestion-without-place" },
    });
  }
  const site = suggestionSiteOf(runtime);
  const field = request.target?.field ?? "";
  const runId = newRunId();
  // Made first: what it was made from is known only then.
  const value = await place.propose(checked);
  const suggestion = {
    collection: request.target?.collection ?? "",
    entryId: place.entry.id,
    field,
    // Inside an object, so any value reads back alike on every database.
    proposedValue: { value },
    contentHash: contentHashOf(place.entry[field]),
    readFields: [...place.reads],
    taskOwner: task.owner,
    taskName: task.name,
    taskVersion: task.version,
    provider: answeredBy.provider,
    model: answeredBy.model,
    personId: request.personId,
    agentId: request.agent?.id ?? null,
    agentName: request.agent?.name?.slice(0, AGENT_NAME_MAX) ?? null,
    runId,
  };
  const { id, replaced } = await keepSuggestion(
    site.db,
    site.dialect,
    suggestion
  );
  for (const row of replaced) {
    await writeSuggestionLine(
      site.audit,
      SUGGESTION_KINDS.replaced,
      request.personId,
      row
    ).catch(() => undefined);
  }
  await writeSuggestionLine(
    site.audit,
    SUGGESTION_KINDS.made,
    request.personId,
    {
      ...suggestion,
      id,
    }
  ).catch(() => undefined);
  return { id, runId };
}
