/**
 * Whether the workflow judgement in force has judged a Schema Builder collection or Single as its
 * registry row stands: the one question the publish gate, a restore from the trash, a release's
 * approval check and the refresh after a rename ask before they take a judgement that attaches no
 * workflow to the entity as their answer.
 *
 * A Builder entity's own registry row names its workflow, and a judgement of that row either
 * attaches the workflow under the entity's slug or records the entity as fallen back from it, the
 * fallback naming the workflow the row it judged named (`WorkflowFallback.workflow`) and, where the
 * attachment was refused, the rule that refused it (`WorkflowFallback.rule`). For the `fields`
 * rule the judgement also records what that rule read of the row
 * (`WorkflowJudgement.fieldsReadings`). A judgement that does neither under the slug the entity
 * has now (the entity was renamed since, and judging it again did not run), whose fallback names
 * another workflow than the row names, whose fallback is the `drafts` rule's while the row keeps
 * drafts, or whose fallback is the `fields` rule's while the row reads otherwise than it recorded,
 * did not judge the row as it stands, so its attaching nothing is no answer: the publish gate
 * holds the entity's publishes back rather than let them through, and a restore leaves the
 * entity's review states as kept rather than remove them.
 *
 * A recorded fallback answers a row that keeps no drafts, whatever workflow it names: the
 * `drafts` rule refuses every one. A `fields` fallback answers the row it read, whatever workflow
 * it names, since that rule refuses every one alike. Otherwise a fallback answers a row naming the
 * workflow it records, where it records a workflow the site does not define (`missing`) or the
 * `attachment` rule (which reads the other entities), and a row naming a workflow the judgement
 * offers no Builder entity (`WorkflowJudgement.candidates`), which falls back under the same
 * judgement (`missing`). An entity the code owns, and a Builder one that names no workflow, are
 * answered by the judgement as it stands.
 *
 * @module domains/workflows/unjudged-builder-workflow
 */
import type { FieldConfig } from "../../collections/fields/types";
import { container } from "../../di/container";
import { getService } from "../../di/service-access";

import {
  type BuilderWorkflowTarget,
  keepsDrafts,
  type WorkflowFallback,
  type WorkflowJudgement,
  workflowAttachedTo,
  workflowFallbackOf,
  workflowFieldsReadingsOf,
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
  judgement: Pick<
    WorkflowJudgement,
    "registered" | "fallbacks" | "candidates" | "fieldsReadings"
  >,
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
  return (await fallbackAnswers(fallback, target, named, judgement))
    ? null
    : named;
}

/**
 * Whether `fallback`, recorded for the row `target` reads (naming `named`), answers it.
 *
 * Any fallback answers a row that does not keep drafts (`keepsDrafts`): a judgement refuses every
 * workflow it could name by the `drafts` rule, so the entity has none either way. A fallback of
 * the `fields` rule answers the row that rule read, whatever workflow it names, since that rule
 * refuses every one alike: the same reading of its fields and localized flag
 * (`draftSplitFieldsReading`, compared with those the judgement recorded, `fieldsReadings`).
 * Otherwise a fallback is the judgement of a row naming `fallback.workflow`, compared by slug as
 * the judgement resolves a Builder row's workflow among its candidates (`resolveBuilderTarget`):
 * a row naming another workflow the judgement offers was not judged. For the workflow it
 * recorded, a `drafts` one does not answer a row that keeps drafts; a workflow the site does not
 * define (`missing`), and the `attachment` rule's, which reads the other entities, are answered
 * as recorded.
 */
async function fallbackAnswers(
  fallback: WorkflowFallback,
  target: BuilderWorkflowTarget,
  named: string,
  judgement: Pick<WorkflowJudgement, "candidates" | "fieldsReadings">
): Promise<boolean> {
  if (!keepsDrafts(target)) return true;
  if (fallback.reason === "cannot-attach" && fallback.rule === "fields") {
    return readsAsRecorded(fallback, target, judgement);
  }
  if (named !== fallback.workflow) {
    return !judgement.candidates.some(
      candidate => candidate.workflow.slug === named
    );
  }
  // The row keeps drafts, so it is not the row the `drafts` rule refused.
  return !(fallback.reason === "cannot-attach" && fallback.rule === "drafts");
}

/**
 * Whether the row `target` reads as one the `fields` rule read when it recorded `fallback`: its
 * reading (`draftSplitFieldsReading`, of the fields the row holds and its localized flag) is one
 * of those the judgement recorded. A judgement that recorded none answers as recorded.
 */
async function readsAsRecorded(
  fallback: WorkflowFallback,
  target: BuilderWorkflowTarget,
  judgement: Pick<WorkflowJudgement, "fieldsReadings">
): Promise<boolean> {
  const recorded = workflowFieldsReadingsOf(
    fallback.kind,
    fallback.slug,
    judgement
  );
  if (recorded.length === 0) return true;
  // Loaded when a `fields` fallback is asked about, as the judgement loads the draft split.
  const { draftSplitFieldsReading, sameDraftSplitFieldsReading } = await import(
    "../versions/draft-split-eligibility"
  );
  const reading = draftSplitFieldsReading(
    target.fields,
    target.localized === true
  );
  return recorded.some(each => sameDraftSplitFieldsReading(each, reading));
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
  /**
   * The fields the row stores, parsed by the registry read: what a `fields` fallback's reading is
   * compared with. The read the gate already makes returns them.
   */
  fields?: unknown;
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
    // The fields as stored, which a `fields` fallback's reading is compared with; nothing else in
    // the question reads them.
    fields: Array.isArray(row.fields) ? (row.fields as FieldConfig[]) : [],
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
