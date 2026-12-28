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
 * "Judged" means the judgement names the slug, attached or fallen back: a fallback recorded for the
 * slug answers it even where the row has changed since that judgement.
 *
 * @module domains/workflows/unjudged-builder-workflow
 */
import { container } from "../../di/container";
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
 * The row is read on `executor` when given (a transaction's handle), through the registry
 * services, as the publish gate reads the entity's table (`documentTableOn`), so it sees the
 * transaction's own writes: one registry read for an entity the judgement attaches nothing to,
 * which a later read of the same row on that transaction takes from its memo. Outside a
 * transaction the row comes from the registry row cache, for an early answer the caller asks again
 * under its lock. Whether the row is judged by the workflow it names is the judgement's own answer
 * (`workflowSidesOf`): a Builder row, at an address the code does not own.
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
  if (row === null) return null;
  // Loaded when asked, as every judge of Builder rows loads it, so the gate's module pulls no
  // registry reader into the boot graph.
  const { workflowSidesOf } = await import("../../di/load-dynamic-tables");
  const config = container.has("config")
    ? container.get<Parameters<typeof workflowSidesOf>[0]>("config")
    : {};
  // The row as a judgement reads it: only its address, its source, its hand-over mark and the
  // workflow it names decide whether it is a Builder target and what it names.
  const asRead = {
    slug,
    tableName: row.tableName,
    fields: [],
    status: row.status === true,
    localized: row.localized === true,
    ...(typeof row.source === "string" ? { source: row.source } : {}),
    ...(typeof row.configPath === "string"
      ? { configPath: row.configPath }
      : {}),
    ...(typeof row.workflow === "string" ? { workflow: row.workflow } : {}),
  };
  const { builder } = workflowSidesOf(
    config,
    kind === "collection"
      ? { collections: [asRead], singles: [] }
      : { collections: [], singles: [asRead] }
  );
  const target =
    kind === "collection" ? builder.collections[0] : builder.singles[0];
  return target?.workflow ?? null;
}

/** `slug`'s registry row, or null where the registry holds none. */
async function registryRowOf(
  kind: "collection" | "single",
  slug: string,
  executor: unknown
): Promise<{
  tableName: string;
  status?: boolean;
  localized?: boolean;
  source?: string | null;
  configPath?: string;
  workflow?: string | null;
} | null> {
  if (kind === "single") {
    return getService("singleRegistryService").getSingleBySlug(slug, executor);
  }
  const collections = getService("collectionRegistryService");
  return executor === undefined
    ? collections.getCollectionBySlugForRead(slug)
    : collections.getCollectionBySlug(slug, executor);
}
