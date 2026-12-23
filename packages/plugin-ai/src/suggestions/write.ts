import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { AIRunTarget } from "nextly/ai-contract";

import { runHasNoReader, targetNotFound } from "../pipeline/errors";
import type { StepDeps } from "../pipeline/steps/deps";
import type { AnsweredBy, HandedAnswer, PipelineRun } from "../pipeline/types";

import { factsOf, SUGGESTION_AUDIT_KINDS, writeActivity } from "./activity";
import { attributionOf, type AttributionColumns } from "./attribution";
import { contentHashOf } from "./hash";
import { recordVersionOrigin } from "./origins";
import { suggestionsOf, type SuggestionSite } from "./started";
import { keepSuggestion } from "./store";

/** The longest agent name kept, as the suggestions table holds it. */
const AGENT_NAME_MAX = 191;

/**
 * Each suggestion or draft run's target as its caller could edit it when
 * the run was admitted, before a model was asked (the working draft where
 * one is held and they may edit it), and the content hash of its target
 * field there: the snapshot the run's model is sent
 * ({@link admittedEditorView}) and the baseline a suggestion is kept
 * against. One read for both, so a
 * suggestion is current only against the value its model read. An edit made
 * while the model answers is newer than the suggestion: it is kept
 * outdated, and accepting it asks for the value the person was shown. Held
 * per run, and gone with it.
 */
const snapshots = new WeakMap<
  PipelineRun,
  { readonly entry: Record<string, unknown>; readonly baseline: string }
>();

/**
 * The target of a suggestion or draft run as its caller could edit it when
 * the run was admitted, as {@link checkResultPlace} read it, or undefined
 * for any other run.
 */
export function admittedEditorView(
  run: PipelineRun
): Record<string, unknown> | undefined {
  return snapshots.get(run)?.entry;
}

/** Field names no AI result is ever written to: the entry's own bookkeeping. */
const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "status",
  "createdat",
  "updatedat",
]);

/** A run's target as a suggestion or a draft needs it: one entry's one field. */
interface ResultTarget {
  readonly collection: string;
  readonly id: string;
  readonly field: string;
  readonly locale: string | null;
}

/** The plain refusal of a run whose result has nowhere to go. */
function noPlace(task: string, why: string): NextlyError {
  return NextlyError.invalidInput({
    message: `The AI task "${task}" writes its result beside one field of one entry, and ${why}. Nothing was sent to a model.`,
    logContext: { reason: "ai-result-target-incomplete", task },
  });
}

/** The run's target as a suggestion or draft takes it, or a refusal naming what is missing. */
function resultTargetOf(
  task: string,
  target: AIRunTarget | null
): ResultTarget {
  if (target === null || target.id === undefined) {
    throw noPlace(task, "this run names no entry (a Single isn't one yet)");
  }
  if (target.field === undefined) {
    throw noPlace(task, "this run names no field");
  }
  return {
    collection: target.collection,
    id: target.id,
    field: target.field,
    locale: target.locale ?? null,
  };
}

/**
 * Refuses, before anything is read or sent, a suggestion or draft run whose
 * result couldn't be kept: no started plugin to keep it, no entry or field
 * named, no one to read as, a field the entry hasn't got (or one nested in
 * another, or held back, or the entry's own bookkeeping), and for a draft, a
 * target core's writer says it couldn't hold a draft on (a collection with no
 * drafts, whose every save goes live).
 */
export async function checkResultPlace(
  run: PipelineRun,
  deps: StepDeps
): Promise<void> {
  const task = `${run.task.owner}/${run.task.name}`;
  if (suggestionsOf(deps.runtime) === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-suggestions-not-started", task },
    });
  }
  const target = resultTargetOf(task, run.request.target);
  if (run.request.content === undefined) throw runHasNoReader(run.request);
  const field = target.field;
  const lowered = field.toLowerCase();
  if (
    field.includes(".") ||
    field.startsWith("_") ||
    SYSTEM_FIELDS.has(lowered)
  ) {
    throw noPlace(
      task,
      `"${field.slice(0, 64)}" isn't a content field an AI result can go to`
    );
  }
  const facts = await deps.site.collectionFacts(target.collection);
  if (facts.kind !== "collection")
    throw targetNotFound(task, target.collection);
  if (facts.fieldNames !== null && !facts.fieldNames.has(lowered)) {
    throw noPlace(
      task,
      `"${target.collection}" has no field "${field.slice(0, 64)}"`
    );
  }
  // Named exactly as the collection spells it: a result is kept, read and
  // accepted under that spelling, so one in another case would be paid for
  // and then found nowhere.
  const spelled = facts.declaredNames?.find(
    name => name.toLowerCase() === lowered
  );
  if (spelled !== undefined && spelled !== field) {
    throw noPlace(
      task,
      `"${target.collection}" has no field "${field.slice(0, 64)}" (field names match exactly: its field is "${spelled}")`
    );
  }
  if (facts.heldBackPaths.has(field)) {
    throw noPlace(task, `"${field.slice(0, 64)}" is held back from AI`);
  }
  // The entry itself, read as the caller, whatever the task reads for its
  // request: a result for an entry that is gone, or one the caller may not
  // read, is refused before a model is paid for it.
  const entry = await deps.site.readTarget(
    run.request,
    target.collection,
    target.id
  );
  if (entry === null) throw targetNotFound(task, target.collection);
  if (run.task.resultGoesTo === "draft") {
    const drafts = run.request.drafts;
    if (drafts === undefined) {
      throw noPlace(task, "this Nextly gave the run no way to write a draft");
    }
    // First, so the version the writer pins (and saves the draft against)
    // is read no later than what the model is sent: a save that lands
    // between the two reads fails the draft as stale rather than being
    // written over.
    await drafts.check();
  }
  // The target as the caller could edit it, read here, before anything is
  // sent or paid for, from the same editor's view a review reads: what the
  // run's model is sent, and for a suggestion, the baseline it is kept
  // against.
  const view = await editorViewOf(run, target, task);
  snapshots.set(run, {
    entry: view,
    baseline: contentHashOf(view[target.field]),
  });
}

/** What made a run's result, as its suggestion or version's origin stores it. */
function attributionColumnsOf(
  run: PipelineRun,
  answeredBy: AnsweredBy
): AttributionColumns {
  const agent = run.request.agent;
  return {
    taskOwner: run.task.owner,
    taskName: run.task.name,
    taskVersion: run.task.version,
    provider: answeredBy.provider,
    model: answeredBy.model,
    personId: run.request.personId,
    agentId: agent?.id ?? null,
    agentName:
      typeof agent?.name === "string"
        ? agent.name.slice(0, AGENT_NAME_MAX)
        : null,
    startedBy: run.request.startedBy,
    madeByKeyId: run.request.apiKeyId ?? null,
    runId: run.runId,
  };
}

/**
 * The target as the run's caller would edit it: an editor's view through
 * the run's reader (`withWorkingDraft`), the working draft where one is held and
 * they may edit it, relationships as ids. The value a suggestion is hashed
 * against, as its review reads it again.
 */
async function editorViewOf(
  run: PipelineRun,
  target: ResultTarget,
  task: string
): Promise<Record<string, unknown>> {
  const reader = run.request.content;
  if (reader === undefined) throw runHasNoReader(run.request);
  const entry: unknown = await reader
    .findEntryById(target.collection, target.id, { withWorkingDraft: true })
    .catch((error: unknown) => {
      if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
      throw error;
    });
  if (typeof entry !== "object" || entry === null) {
    throw targetNotFound(task, target.collection);
  }
  return entry as Record<string, unknown>;
}

/** The id an entry is stored under, as a read of it answers it, or undefined. */
function storedIdOf(
  entry: Record<string, unknown> | undefined
): string | undefined {
  const id = entry?.["id"];
  return typeof id === "string" || typeof id === "number"
    ? String(id)
    : undefined;
}

/** The started site, which {@link checkResultPlace} made sure of. */
function siteOf(deps: StepDeps): SuggestionSite {
  const site = suggestionsOf(deps.runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-suggestions-not-started" },
    });
  }
  return site;
}

/** Where a run's result goes, and the started site that keeps it. */
function placeOf(
  run: PipelineRun,
  deps: StepDeps
): { site: SuggestionSite; task: string; target: ResultTarget } {
  const task = `${run.task.owner}/${run.task.name}`;
  return {
    site: siteOf(deps),
    task,
    target: resultTargetOf(task, run.request.target),
  };
}

/**
 * Keeps a run's checked answer as a suggestion beside its target's field:
 * the proposed value, the field's content hash as the run's caller could
 * edit it before the model was asked (in the run's language, its
 * {@link snapshots} entry), the run, and what made it. The entry is read
 * again first, so a result for an entry that has gone is refused. A waiting
 * one for the same field and language is replaced, its run marked
 * discarded. Writes nothing to the entry. One activity row says a suggestion
 * was made.
 */
export async function keepRunSuggestion(
  run: PipelineRun,
  handed: HandedAnswer,
  answeredBy: AnsweredBy,
  deps: StepDeps
): Promise<string> {
  const { site, task, target } = placeOf(run, deps);
  await editorViewOf(run, target, task);
  const baseline = snapshots.get(run)?.baseline;
  if (baseline === undefined) {
    // Only a run whose result place was never checked has none. Kept against
    // the field as it stands now, it could pass for current over an edit it
    // never saw, so it is refused instead.
    throw NextlyError.internal({
      logContext: { reason: "ai-suggestion-no-baseline", task },
    });
  }
  const columns = attributionColumnsOf(run, answeredBy);
  // Kept under the id the entry is stored under, as the run's admitted read
  // answers it: a database that compares ids without their case (MySQL)
  // lets another spelling name the same entry, and one field must have one
  // open key however a run spelled it.
  const entryId = storedIdOf(snapshots.get(run)?.entry) ?? target.id;
  // The runs of the suggestions it replaces are settled as it keeps this one.
  const { kept } = await keepSuggestion(site.db, site.dialect, {
    collection: target.collection,
    entryId,
    field: target.field,
    language: target.locale,
    // Wrapped, so null and plain text read back alike on every database.
    proposedValue: { value: handed.answer },
    contentHash: baseline,
    ...columns,
  });
  await writeActivity(
    site.audit,
    SUGGESTION_AUDIT_KINDS.made,
    run.request.personId,
    factsOf(attributionOf(columns), {
      collection: target.collection,
      entryId,
      field: target.field,
      language: target.locale,
      suggestionId: kept.id,
    })
  );
  return kept.id;
}

/**
 * Saves a run's checked answer into its target's field as a draft, through
 * core's writer, as the run's caller: never published, never live. Where the
 * run writes one language, the value is recorded as a machine's with the
 * model as its engine. The version it wrote records what AI made it with,
 * and one activity row says a draft was written.
 */
export async function writeRunDraft(
  run: PipelineRun,
  handed: HandedAnswer,
  answeredBy: AnsweredBy,
  deps: StepDeps
): Promise<void> {
  const { site, task, target } = placeOf(run, deps);
  const drafts = run.request.drafts;
  if (drafts === undefined) {
    throw noPlace(task, "this Nextly gave the run no way to write a draft");
  }
  const saved = await drafts.save(
    { [target.field]: handed.answer },
    {
      machineEngine: `${answeredBy.provider}:${answeredBy.model}`.slice(0, 191),
    }
  );
  const columns = attributionColumnsOf(run, answeredBy);
  await recordVersionOrigin(site, {
    collection: target.collection,
    entryId: target.id,
    language: target.locale,
    via: "draft",
    attribution: columns,
    versions: saved.versions,
  });
  await writeActivity(
    site.audit,
    SUGGESTION_AUDIT_KINDS.draft,
    run.request.personId,
    factsOf(attributionOf(columns), {
      collection: target.collection,
      entryId: target.id,
      field: target.field,
      language: target.locale,
    })
  );
}
