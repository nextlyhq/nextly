import type { AIProviderRunRequest } from "nextly/ai-contract";

import { runHasNoReader, targetNotAnEntry } from "./errors";
import { declaredFieldsToSend, rulesFor, withoutHeldBack } from "./never-send";
import type { CollectionFacts, PipelineSite } from "./site";
import type { PipelineRun, PipelineTask, RunData } from "./types";

/** What is known of a run's collection when it names none. */
const NO_COLLECTION: CollectionFacts = {
  exists: false,
  fieldNames: null,
  passwordFields: new Set(),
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
 * The data step: what a run may send, gathered before anything is sent. The
 * run's input as core checked it against the task's input shape, and, when
 * the run is about one entry, that entry's fields the task declares and no
 * other. The same rules hold for both, at any depth: secret and email-like
 * names, password fields, the owner's never-send list and, for a collection
 * of form submissions, everything. A declared field the rules hold back is
 * left out before the entry is read; each part left out is noted by where it
 * was, never by its value. An unreadable never-send list refuses the run.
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
  if (target === null || reads.length === 0) {
    return { content: { input: input.value }, leftOut };
  }
  // A run with no id names a Single, read as one; a collection named without
  // an entry has no one entry to read, and is refused before anything is
  // read or sent.
  if (target.id === undefined && facts.exists) {
    throw targetNotAnEntry(
      `${run.task.owner}/${run.task.name}`,
      target.collection
    );
  }

  const { send, leftOut: heldBack } = declaredFieldsToSend(reads, rules);
  leftOut.push(...heldBack.map(field => `entry.${field}`));
  // Read only when something may be sent: a form submission is never read
  // into a run at all.
  const entry =
    send.length === 0
      ? null
      : await site.readTarget(run.request, target.collection, target.id);
  const fields: Record<string, unknown> = {};
  for (const field of send) {
    if (entry === null || !Object.prototype.hasOwnProperty.call(entry, field)) {
      continue;
    }
    const walked = withoutHeldBack(
      entry[field],
      [field],
      rules,
      `entry.${field}`
    );
    fields[field] = walked.value;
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
