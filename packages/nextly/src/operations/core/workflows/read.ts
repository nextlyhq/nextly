/**
 * What the reads of review state do: each asks `nextly.workflows` through the handle the run path
 * gives, which is the Direct API as the person or key the run acts as, and answers what it
 * answered. The service decides what they may read; nothing here looks at a collection, a Single
 * or a document before it has.
 *
 * Loaded when one of them runs, never with the command line.
 *
 * @module operations/core/workflows/read
 * @experimental
 */
import { namedDocument } from "../../../api/workflows";
import { NextlyError } from "../../../errors/nextly-error";
import type { OperationContext } from "../../definition";

import {
  WAITING_PAGE_DEFAULT,
  type WaitingListInput,
  type WaitingListOutput,
  type WorkflowGetInput,
  type WorkflowGetOutput,
  type WorkflowStatusInput,
  type WorkflowStatusOutput,
} from "./input";

/**
 * The site's workflows as the run path hands them. A run judged as a person always has a site; a
 * door that gave none is a fault of the door, not of the person.
 */
function workflowsOf(context: OperationContext) {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "workflows-operation-without-site",
        door: context.door,
      },
    });
  }
  return context.site.nextly.workflows;
}

/** `value` as JSON holds it, the same on every door: a time as ISO 8601 text. */
function asJson<T>(value: object): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Runs `read`, with the service's not found said once, as `message`: whatever is missing and
 * whatever this caller may not read, in the same words and from what the caller typed alone.
 */
async function orNotFound<T>(
  message: string,
  read: () => Promise<T>
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!NextlyError.isNotFound(error)) throw error;
    throw NextlyError.notFound({
      message,
      logContext: { reason: "review-state-not-found" },
    });
  }
}

/** Reads the workflow attached to the collection or Single `input` names. */
export async function getWorkflow(
  context: OperationContext,
  input: WorkflowGetInput
): Promise<WorkflowGetOutput> {
  const workflows = workflowsOf(context);
  const { collection = "", single } = input;
  const found = await orNotFound(
    single === undefined
      ? `There is no collection \`${collection}\` that you may read.`
      : `There is no Single \`${single}\` that you may read.`,
    () =>
      workflows.definitionOf(single === undefined ? { collection } : { single })
  );
  return asJson(found);
}

/** The document `input` names, by either of its two ways: its schema lets no other through. */
function documentOf(
  input: WorkflowStatusInput
): NonNullable<WorkflowStatusInput["document"]> {
  if (input.document !== undefined) return input.document;
  const { collection = "", single, id = "" } = input;
  return single === undefined ? { collection, id } : { single };
}

/** Reads where the entry or Single `input` names stands in review. */
export async function getReviewState(
  context: OperationContext,
  input: WorkflowStatusInput
): Promise<WorkflowStatusOutput> {
  const workflows = workflowsOf(context);
  const document = documentOf(input);
  const found = await orNotFound(
    "single" in document
      ? `There is no Single \`${document.single}\` that you may read.`
      : `\`${document.collection}\` has no entry with this ID that you may read.`,
    () => workflows.reviewState({ document })
  );
  return asJson(found);
}

/** Lists what waits for the caller, oldest first, a page at a time. */
export async function listWaiting(
  context: OperationContext,
  input: WaitingListInput
): Promise<WaitingListOutput> {
  const limit = input.limit ?? WAITING_PAGE_DEFAULT;
  const { items, meta } = await workflowsOf(context).waiting({
    limit,
    ...(input.after === undefined ? {} : { before: input.after }),
  });
  return asJson({
    // Each document as the other reads take one: a Single by its slug alone.
    items: items.map(item => ({
      ...item,
      document: namedDocument(item.document),
    })),
    meta: {
      limit,
      next: meta.nextBefore ?? null,
      // Counted on the first page alone, and only where everything was read.
      total:
        input.after !== undefined || meta.totalCapped === true
          ? null
          : meta.total,
      truncated: false,
    },
  });
}
