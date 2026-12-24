/**
 * Whether the workflow judgement in force has judged a Schema Builder collection or Single as its
 * registry row stands: the one question the publish gate, a restore from the trash, a release's
 * approval check and the refresh after a rename ask before they take a judgement that attaches no
 * workflow to the entity as their answer.
 *
 * A Builder entity's own registry row names its workflow, and a judgement of that row either
 * attaches the workflow under the entity's slug or records the entity as fallen back from it, the
 * fallback naming the workflow the row it judged named (`WorkflowFallback.workflow`) and, where the
 * attachment was refused, the rule that refused it (`WorkflowFallback.rule`). A judgement that does
 * neither under the slug the entity has now (the entity was renamed since, and judging it again did
 * not run), whose fallback names another workflow than the row names, or whose fallback is the
 * `drafts` rule's while the row keeps drafts, did not judge the row as it stands, so its attaching
 * nothing is no answer: the publish gate holds the entity's publishes back rather than let them
 * through, and a restore leaves the entity's review states as kept rather than remove them.
 *
 * A recorded fallback answers the row where the row names the workflow the fallback names and the
 * fallback is not the `drafts` rule's on a row that keeps drafts (a workflow not defined, the
 * `fields` and `attachment` rules, which read more than the row), and where the row names a
 * workflow the judgement offers no Builder entity (`WorkflowJudgement.candidates`): that one falls
 * back under the same judgement (`missing`), so the entity has no workflow either way. An entity
 * the code owns, and a Builder one that names no workflow, are answered by the judgement as it
 * stands.
 *
 * @module domains/workflows/unjudged-builder-workflow
 */
import { container } from "../../di/container";
import { getService } from "../../di/service-access";

import {
  type BuilderWorkflowTarget,
  keepsDrafts,
  type WorkflowFallback,
  type WorkflowJudgement,
  workflowAttachedTo,
  workflowFallbackOf,
} from "./registry";

/**
 * The workflow `entity`'s own Builder registry row names where `judgement` has not judged the row
 * as it stands: it attaches no workflow under the entity's slug, and either records no fallback for
 * it, or records one the row does not bear out (`fallbackAnswers`). Null where the judgement
 * attaches a workflow to the entity, where its recorded fallback answers the row, and where the row
 * is the code's or names no workflow.
 *
 * The row is read on `executor` when given (a transaction's handle), through the registry
 * services, as the publish gate reads the entity's table (`documentTableOn`), so it sees the
 * transaction's own writes: one registry read for an entity the judgement attaches nothing to,
 * one it records a fallback for included, which a later read of the same row on that transaction
 * takes from its memo. Outside a transaction the row comes from the registry row cache, for an
 * early answer the caller asks again under its lock. Whether the row is judged by the workflow it
 * names, and whether it keeps drafts, are the judgement's own readings (`workflowSidesOf`,
 * `keepsDrafts`): a Builder row, at an address the code does not own.
 */
export async function unjudgedBuilderWorkflow(
  judgement: Pick<WorkflowJudgement, "registered" | "fallbacks" | "candidates">,
  entity: { kind: "collection" | "single"; slug: string },
  executor?: unknown
): Promise<string | null> {
  const { kind, slug } = entity;
  if (workflowAttachedTo(kind, slug, judgement.registered) !== undefined) {
    return null;
  }
  const target = await builderTargetOf(kind, slug, executor);
  const named = target?.workflow;
  if (target === null || named === undefined) return null;
  const fallback = workflowFallbackOf(kind, slug, judgement.fallbacks);
  if (fallback === null) return named;
  return fallbackAnswers(fallback, target, named, judgement) ? null : named;
}

/**
 * Whether `fallback`, recorded for the row `target` reads (naming `named`), answers it. A fallback
 * is the judgement of a row naming `fallback.workflow`, compared by slug as the judgement resolves
 * a Builder row's workflow among its candidates (`resolveBuilderTarget`): a row naming another
 * workflow the judgement offers was not judged. Of the rules that refuse an attachment, only
 * `drafts` reads the row alone (`keepsDrafts`), so its fallback answers a row that does not keep
 * drafts; the `fields` and `attachment` rules read the entity's components and the other
 * entities, and their fallbacks answer the row as recorded.
 */
function fallbackAnswers(
  fallback: WorkflowFallback,
  target: BuilderWorkflowTarget,
  named: string,
  judgement: Pick<WorkflowJudgement, "candidates">
): boolean {
  if (named !== fallback.workflow) {
    return !judgement.candidates.some(
      candidate => candidate.workflow.slug === named
    );
  }
  return !(
    fallback.reason === "cannot-attach" &&
    fallback.rule === "drafts" &&
    keepsDrafts(target)
  );
}

/**
 * `slug`'s registry row as a judgement reads it, its workflow and its drafts settings with it: null
 * where the registry holds no row, or the row is the code's.
 */
async function builderTargetOf(
  kind: "collection" | "single",
  slug: string,
  executor: unknown
): Promise<BuilderWorkflowTarget | null> {
  const row = await registryRowOf(kind, slug, executor);
  if (row === null) return null;
  // Loaded when asked, as every judge of Builder rows loads it, so the gate's module pulls no
  // registry reader into the boot graph.
  const { storedVersions, workflowSidesOf } = await import(
    "../../di/load-dynamic-tables"
  );
  const config = container.has("config")
    ? container.get<Parameters<typeof workflowSidesOf>[0]>("config")
    : {};
  const asRead = rowAsJudged(slug, row, storedVersions(row.versions));
  const { builder } = workflowSidesOf(
    config,
    kind === "collection"
      ? { collections: [asRead], singles: [] }
      : { collections: [], singles: [asRead] }
  );
  return (
    (kind === "collection" ? builder.collections[0] : builder.singles[0]) ??
    null
  );
}

/** What the question reads of a collection's or Single's registry row. */
interface StoredRow {
  tableName: string;
  status?: boolean;
  localized?: boolean;
  source?: string | null;
  configPath?: string;
  workflow?: string | null;
  /** The history setting, as the registry read returns it (`storedVersions` reads it). */
  versions?: unknown;
}

/**
 * `slug`'s registry row as a judgement reads it: its address, its source and its hand-over mark
 * decide whether it is a Builder target; the workflow it names, its Draft/Published switch and its
 * history setting (`versions`, as `storedVersions` read it) are what the target holds.
 */
function rowAsJudged(
  slug: string,
  row: StoredRow,
  versions: { drafts?: { enabled?: boolean } } | null
) {
  return {
    slug,
    tableName: row.tableName,
    fields: [],
    status: row.status === true,
    localized: row.localized === true,
    versions,
    ...(typeof row.source === "string" ? { source: row.source } : {}),
    ...(typeof row.configPath === "string"
      ? { configPath: row.configPath }
      : {}),
    ...(typeof row.workflow === "string" ? { workflow: row.workflow } : {}),
  };
}

/** `slug`'s registry row, or null where the registry holds none. */
async function registryRowOf(
  kind: "collection" | "single",
  slug: string,
  executor: unknown
): Promise<StoredRow | null> {
  if (kind === "single") {
    return getService("singleRegistryService").getSingleBySlug(slug, executor);
  }
  const collections = getService("collectionRegistryService");
  return executor === undefined
    ? collections.getCollectionBySlugForRead(slug)
    : collections.getCollectionBySlug(slug, executor);
}
