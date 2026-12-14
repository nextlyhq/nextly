import { declaredFieldsToSend, withoutSecrets } from "./never-send";
import type { PipelineSite } from "./site";
import type { PipelineRun, RunData } from "./types";

/**
 * The data step: what a run may send, gathered before anything is sent. The
 * run's input as core checked it against the task's input shape, and, when
 * the run is about one entry, that entry's fields the task declares and no
 * other. Every field the site never sends is left out by name before the
 * entry is read, and every part whose name marks a secret is left out of
 * what is read; each is noted by where it was, never by its value.
 */
export async function gatherData(
  run: PipelineRun,
  site: PipelineSite
): Promise<RunData> {
  const input = withoutSecrets(run.request.input, "input");
  const leftOut = [...input.leftOut];
  const target = run.request.target;
  const reads = run.task.reads ?? [];
  if (target === null || target.id === undefined || reads.length === 0) {
    return { content: { input: input.value }, leftOut };
  }
  const { send, leftOut: heldBack } = declaredFieldsToSend(
    target.collection,
    reads,
    {
      neverSend: await site.neverSend(),
      passwordFields: site.passwordFields(target.collection),
    }
  );
  leftOut.push(...heldBack.map(field => `entry.${field}`));
  const fields: Record<string, unknown> = {};
  // Read only when something may be sent: a form submission's fields are
  // never read into a run at all.
  const entry =
    send.length === 0
      ? null
      : await site.readEntry(
          target.collection,
          target.id,
          run.request.personId
        );
  for (const field of send) {
    if (entry === null || !Object.prototype.hasOwnProperty.call(entry, field)) {
      continue;
    }
    const walked = withoutSecrets(entry[field], `entry.${field}`);
    fields[field] = walked.value;
    leftOut.push(...walked.leftOut);
  }
  return {
    content: {
      input: input.value,
      entry: { collection: target.collection, id: target.id, fields },
    },
    leftOut,
  };
}
