/**
 * Whether the workflow judgement in force has judged a Schema Builder collection or Single under
 * the slug it has now: the one question the publish gate and a restore from the trash ask before
 * they take a judgement that attaches no workflow to the entity as their answer.
 *
 * A Builder entity's own registry row names its workflow, and a judgement of that row either
 * attaches the workflow under the entity's slug or names the entity as fallen back from it. A
 * judgement that does neither was published before the row came to name that workflow under this
 * slug (the entity was renamed since, and judging it again did not run), so its attaching nothing
 * is no answer: the publish gate holds the entity's publishes back rather than let them through,
 * and a restore leaves the entity's review states as kept rather than remove them. An entity the
 * code owns, and a Builder one that names no workflow, are answered by the judgement as it stands.
 *
 * @module domains/workflows/unjudged-builder-workflow
 */
import { getService } from "../../di/service-access";

import {
  type WorkflowJudgement,
  workflowAttachedTo,
  workflowFallbackOf,
} from "./registry";

/**
 * The workflow `entity`'s own Builder registry row names where `judgement` has neither attached it
 * under the entity's slug nor named the entity as fallen back from it; null where the judgement has
 * judged the entity under that slug, or the row is the code's or names no workflow.
 *
 * The row is read on `executor` when given (a transaction's handle). It is read through the
 * registry services, as the publish gate reads the entity's table (`documentTableOn`): on a
 * transaction both reads are held by the transaction's memo, so the second costs no query, and
 * both see the transaction's own writes. Outside a transaction the row comes from the registry
 * row cache, for an early answer the caller asks again under its lock.
 */
export async function unjudgedBuilderWorkflow(
  judgement: Pick<WorkflowJudgement, "registered" | "fallbacks">,
  entity: { kind: "collection" | "single"; slug: string },
  executor?: unknown
): Promise<string | null> {
  const { kind, slug } = entity;
  if (
    workflowAttachedTo(kind, slug, judgement.registered) !== undefined ||
    workflowFallbackOf(kind, slug, judgement.fallbacks) !== null
  ) {
    return null;
  }
  const row = await registryRowOf(kind, slug, executor);
  // A row made in the Builder (or handed to it) is judged by the workflow it names, as a start
  // judges it (`workflowSidesOf`); a code or plugin row is the configuration's to answer.
  return row !== null &&
    row.source === "ui" &&
    typeof row.workflow === "string" &&
    row.workflow !== ""
    ? row.workflow
    : null;
}

/** `slug`'s registry row, or null where the registry holds none. */
async function registryRowOf(
  kind: "collection" | "single",
  slug: string,
  executor: unknown
): Promise<{ source?: string | null; workflow?: string | null } | null> {
  if (kind === "single") {
    return getService("singleRegistryService").getSingleBySlug(slug, executor);
  }
  const collections = getService("collectionRegistryService");
  return executor === undefined
    ? collections.getCollectionBySlugForRead(slug)
    : collections.getCollectionBySlug(slug, executor);
}
