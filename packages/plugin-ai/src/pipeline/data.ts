import { NextlyError } from "@nextlyhq/plugin-sdk";
import type { AIProviderRunRequest } from "nextly/ai-contract";

import { admittedEditorView } from "../suggestions/write";

import { runHasNoReader, targetNotAnEntry, targetNotFound } from "./errors";
import {
  declaredFieldsToSend,
  fieldToSend,
  rulesFor,
  withoutHeldBack,
} from "./never-send";
import type { CollectionFacts, PipelineSite } from "./site";
import type { PipelineRun, PipelineTask, RunData } from "./types";

/** What is known of a run's collection when it names none. */
const NO_COLLECTION: CollectionFacts = {
  kind: "none",
  fieldNames: null,
  heldBackPaths: new Set(),
  holdsSubmissions: false,
};

/**
 * Refuses a run whose task reads content but which came with no reader for
 * it (trusted server code, which names no one to read as): nothing can be
 * read as anyone, and sending the input alone would be a different run than
 * the task declares. A precondition, so it comes before anything is read or
 * sent.
 */
export function checkTarget(
  task: PipelineTask,
  request: AIProviderRunRequest
): void {
  if (task.reads.length > 0 && request.content === undefined) {
    throw runHasNoReader(request);
  }
}

/**
 * The entry or Single the run names, read as its caller: refused, rather
 * than sent as nothing, when the registry says the site has no such
 * collection or Single (an answer a failed registry read gives too), when
 * the run names a whole collection, and when the entry isn't there or its
 * caller can't see it.
 */
async function readTarget(
  run: PipelineRun,
  site: PipelineSite,
  facts: CollectionFacts,
  target: { readonly collection: string; readonly id?: string }
): Promise<Record<string, unknown>> {
  const task = `${run.task.owner}/${run.task.name}`;
  const isSingle = target.id === undefined;
  if (isSingle && facts.kind === "collection") {
    throw targetNotAnEntry(task, target.collection);
  }
  if (facts.kind !== (isSingle ? "single" : "collection")) {
    throw targetNotFound(task, target.collection);
  }
  // A suggestion's run is sent the target as its caller could edit it when
  // the run was admitted, the read its baseline is hashed from, so the
  // suggestion is judged against what its model read. A draft run reads the
  // entry here: its save is made against the version its check read, which
  // refuses a draft over an entry that has moved since.
  const admitted =
    run.task.resultGoesTo === "suggestion"
      ? admittedEditorView(run)
      : undefined;
  if (admitted !== undefined) return admitted;
  const entry = await site
    .readTarget(run.request, target.collection, target.id)
    .catch((error: unknown) => {
      // Core answers an entry its caller may not read as missing, as REST
      // does; both refuse the run the same way.
      if (NextlyError.is(error) && error.code === "NOT_FOUND") return null;
      throw error;
    });
  if (entry === null) throw targetNotFound(task, target.collection);
  return entry;
}

/**
 * The data step: what a run may send, gathered before anything is sent. The
 * run's input as core checked it against the task's input shape, and, when
 * the task reads fields, those of the one entry or Single the run names and
 * no other. The same rules hold for both, at any depth: secret and
 * email-like names, fields held back by their type, email addresses, values
 * that aren't plain data, the owner's never-send list and, for a collection
 * of form submissions, everything. A declared field the rules hold back by
 * its name or path is left out before the entry is read; each part left out
 * is noted by where it was, never by its value. An unreadable never-send
 * list or registry refuses the run.
 */
export async function gatherData(
  run: PipelineRun,
  site: PipelineSite
): Promise<RunData> {
  const target = run.request.target;
  const neverSend = await site.neverSend();
  const facts =
    target === null
      ? NO_COLLECTION
      : await site.collectionFacts(target.collection);
  const rules = rulesFor(target?.collection ?? "", neverSend, facts);

  const input = rules.holdsSubmissions
    ? { value: undefined, leftOut: ["input"] }
    : withoutHeldBack(run.request.input, [], rules, "input");
  const leftOut = [...input.leftOut];
  const reads = run.task.reads;
  if (reads.length === 0) {
    return { content: { input: input.value }, leftOut };
  }
  if (target === null) {
    throw targetNotAnEntry(`${run.task.owner}/${run.task.name}`, null);
  }

  const { send, leftOut: heldBack } = declaredFieldsToSend(reads, rules);
  leftOut.push(...heldBack.map(field => `entry.${field}`));
  // Read only when something may be sent: when every declared field is held
  // back (all of a form submission), the entry isn't read.
  const entry =
    send.length === 0 ? null : await readTarget(run, site, facts, target);
  const fields: Record<string, unknown> = {};
  for (const field of send) {
    if (entry === null || !Object.prototype.hasOwnProperty.call(entry, field)) {
      continue;
    }
    const walked = fieldToSend(field, entry[field], rules);
    if (walked.sent) fields[field] = walked.value;
    leftOut.push(...walked.leftOut);
  }
  return {
    content: {
      input: input.value,
      entry: {
        collection: target.collection,
        ...(target.id === undefined ? {} : { id: target.id }),
        fields,
      },
    },
    leftOut,
  };
}
