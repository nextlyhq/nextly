import { NextlyError, type PluginTransaction } from "@nextlyhq/plugin-sdk";

import { newRunId } from "../ledger/run-id";
import { startedByOf } from "../ledger/started-by";
import type { AnsweredBy, KeptResult, PipelineRun } from "../pipeline/types";
import type { AIRuntime } from "../runtime";
import { attributionOf } from "../versions/attribution";
import { recordOrigin } from "../versions/record";

import { SUGGESTION_KINDS, writeSuggestionLine } from "./activity";
import { contentHashOf } from "./hash";
import { suggestionsOf, type SuggestionSite } from "./started";
import { keepSuggestion } from "./store";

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
 * was made from, what made it, and the bulk job it was made in, which finds it
 * again by that where the server stops before the run is in the ledger. One waiting for the same field is replaced.
 * One activity line says it was made, and one what it replaced, as the person
 * of this run; the suggestion stands without them.
 */
export async function keepRunSuggestion(
  run: PipelineRun,
  checked: unknown,
  answeredBy: AnsweredBy,
  runtime: AIRuntime
): Promise<KeptResult> {
  const { request } = run;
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
    ...attributionOf(run, answeredBy, runId),
    jobId: startedByOf(request).jobId,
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
  return { runId, suggestionId: id };
}

/**
 * Saves a run's result as its person's draft, from `checked`, and records what
 * made the version that save recorded, in the save's own transaction: no draft
 * of a run's stands without the record, and a refused one leaves none.
 */
export async function keepRunDraft(
  run: PipelineRun,
  checked: unknown,
  answeredBy: AnsweredBy,
  runtime: AIRuntime
): Promise<KeptResult> {
  const { draft, target } = run.request;
  if (draft === undefined) {
    throw NextlyError.internal({
      logContext: { reason: "ai-draft-without-place" },
    });
  }
  const runId = newRunId();
  await draft.save(checked, {
    db: suggestionSiteOf(runtime).db,
    write: (tx: PluginTransaction, { versionNo }) =>
      recordOrigin(tx, {
        ...attributionOf(run, answeredBy, runId),
        collection: target?.collection ?? "",
        entryId: draft.entry.id,
        field: target?.field ?? "",
        versionNo,
        via: "draft",
        acceptedBy: null,
        suggestionId: null,
      }),
  });
  return { runId, suggestionId: null };
}
