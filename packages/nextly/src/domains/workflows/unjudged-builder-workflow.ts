/**
 * Whether the workflow judgement in force has judged a Schema Builder collection or Single as its
 * registry row stands: the one question the publish gate, a restore from the trash, a release's
 * approval check and the refresh after a rename ask before they take a judgement that attaches no
 * workflow to the entity as their answer.
 *
 * A Builder entity's own registry row names its workflow, and a judgement of that row either
 * attaches the workflow under the entity's slug or records the entity as fallen back from it, the
 * fallback naming the workflow the row it judged named (`WorkflowFallback.workflow`) and, where the
 * attachment was refused, the rule that refused it (`WorkflowFallback.rule`) and what it read of
 * the row (`WorkflowFallback.judged`). A judgement that does neither under the slug the entity has
 * now (the entity was renamed since, and judging it again did not run), whose fallback names
 * another workflow than the row names, whose fallback is the `drafts` rule's while the row keeps
 * drafts, or whose fallback is the `fields` rule's while the row's stored fields or localized flag
 * differ from those it read, did not judge the row as it stands, so its attaching nothing is no
 * answer: the publish gate holds the entity's publishes back rather than let them through, and a
 * restore leaves the entity's review states as kept rather than remove them.
 *
 * A recorded fallback answers the row where the row names the workflow the fallback names and
 * bears the fallback out (a workflow not defined; the `fields` rule's on the row it read; the
 * `attachment` rule's, which reads the other entities rather than the row). It answers the row too
 * where the row keeps no drafts, whatever workflow it names: the `drafts` rule refuses every one.
 * And it answers a row naming a workflow the judgement offers no Builder entity
 * (`WorkflowJudgement.candidates`), which falls back under the same judgement (`missing`). In each
 * the entity has no workflow either way. An entity the code owns, and a Builder one that names no
 * workflow, are answered by the judgement as it stands.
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
 * Whether `fallback`, recorded for the row `target` reads (naming `named`), answers it. Any
 * fallback answers a row that does not keep drafts (`keepsDrafts`): a judgement refuses every
 * workflow it could name by the `drafts` rule, so the entity has none either way. Else a fallback
 * is the judgement of a row naming `fallback.workflow`, compared by slug as the judgement resolves
 * a Builder row's workflow among its candidates (`resolveBuilderTarget`): a row naming another
 * workflow the judgement offers was not judged. Of the rules that refuse an attachment, `drafts`
 * reads the row's own settings, so its fallback does not answer a row that keeps drafts; `fields`
 * reads the row's fields and localized flag beside the components they reach, so its fallback
 * answers the row it read (`judged`: the same stored-fields hash, the same flag); `attachment`
 * reads the other entities, and its fallback answers the row as recorded.
 */
function fallbackAnswers(
  fallback: WorkflowFallback,
  target: BuilderWorkflowTarget,
  named: string,
  judgement: Pick<WorkflowJudgement, "candidates">
): boolean {
  if (!keepsDrafts(target)) return true;
  if (named !== fallback.workflow) {
    return !judgement.candidates.some(
      candidate => candidate.workflow.slug === named
    );
  }
  if (fallback.reason !== "cannot-attach") return true;
  // The row keeps drafts, so it is not the row the `drafts` rule refused.
  if (fallback.rule === "drafts") return false;
  if (fallback.rule === "fields") return readSameRow(fallback.judged, target);
  return true;
}

/**
 * Whether `target`, the row as it stands, is the row `judged` records: the same stored-fields hash
 * (compared where both sides have one) and the same localized flag. A fallback recorded without
 * what it read (`judged` absent) answers as recorded.
 */
function readSameRow(
  judged: WorkflowFallback["judged"],
  target: BuilderWorkflowTarget
): boolean {
  if (judged === undefined) return true;
  const sameFields =
    judged.schemaHash === null ||
    target.schemaHash === undefined ||
    judged.schemaHash === target.schemaHash;
  return sameFields && judged.localized === (target.localized === true);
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
  /** The hash of the stored fields, which a fallback's `judged` is compared with. */
  schemaHash?: string | null;
}

/**
 * `slug`'s registry row as a judgement reads it: its address, its source and its hand-over mark
 * decide whether it is a Builder target; the workflow it names, its Draft/Published switch, its
 * history setting (`versions`, as `storedVersions` read it), its localized flag and the hash of
 * its stored fields are what the target holds.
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
    ...(typeof row.schemaHash === "string"
      ? { schemaHash: row.schemaHash }
      : {}),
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
