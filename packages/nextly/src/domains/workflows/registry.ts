/**
 * The workflows a running install has registered: each attached workflow,
 * with its definition hash, the configuration file that registers it, and
 * the collections and Singles it is attached to.
 *
 * Built at boot and on every hot reload from the configuration as loaded,
 * plugins' contributions included, and checked in full there, before any of
 * it is written: whether each attachment can keep drafts is asked of the
 * draft split's own predicate, with the configuration's components and the
 * registry's.
 *
 * @module domains/workflows/registry
 * @experimental
 */

import type { FieldConfig } from "../../collections/fields/types";
import { NextlyError } from "../../errors";
import { processGlobal } from "../../shared/process-global";
import type {
  DraftSplitDisabledReason,
  DraftSplitEligibility,
} from "../versions/draft-split-eligibility";
import { resolveVersionsConfig } from "../versions/resolve-config";

import {
  workflowAttachmentProblems,
  workflowAttachmentsOf,
  type WorkflowAttachments,
  type WorkflowTarget,
} from "./attachments";
import { workflowDefinitionHash } from "./hash";
import { BUILT_IN_REVIEW_SLUG, reviewWorkflow } from "./preset";
import type { Workflow, WorkflowStepKind } from "./types";

/**
 * A workflow as the install registered it.
 *
 * @experimental
 */
export interface RegisteredWorkflow {
  workflow: Workflow;
  /** sha256 of the workflow's structure (`workflowDefinitionHash`). */
  definitionHash: string;
  /** The `nextly.config.ts` that registers it, or `null` where none was found. */
  configPath: string | null;
  collections: readonly string[];
  singles: readonly string[];
  /**
   * Those of `collections` and `singles` whose workflow is named in the Schema Builder's
   * definition file rather than in code. Absent where none is.
   */
  setInBuilder?: {
    collections: readonly string[];
    singles: readonly string[];
  };
  /**
   * Whether it is core's built-in "Review" (`reviewWorkflow()`), registered because a Builder
   * collection or Single names it and the site defines no workflow of that slug in code.
   */
  builtIn?: boolean;
}

/**
 * A collection or Single made in the Schema Builder, as the registry judges its workflow: the
 * parts an attachment is judged by, and the slug its definition file names, absent where it
 * names none.
 *
 * @experimental
 */
export interface BuilderWorkflowTarget
  extends Omit<WorkflowTarget, "workflow"> {
  workflow?: string;
}

/**
 * A workflow a Builder collection or Single may name: every workflow the site's code attaches,
 * and the built-in "Review" unless the code defines its own under that slug.
 *
 * @experimental
 */
export interface WorkflowCandidate {
  workflow: Workflow;
  builtIn: boolean;
}

/**
 * A Builder collection or Single whose workflow could not be used at this start, so it has
 * none: the workflow is not defined (`missing`), or the attachment is refused by the rules a
 * code attachment is refused by (`cannot-attach`), most often because it no longer keeps
 * drafts. Its review state is removed as a detachment removes it.
 *
 * @experimental
 */
export interface WorkflowFallback {
  kind: "collection" | "single";
  slug: string;
  /** The slug the definition file names. */
  workflow: string;
  reason: "missing" | "cannot-attach";
  /** Why, in words, as a refused code attachment would say it. */
  why: string;
}

/**
 * What the registry made of a configuration and the Builder's entities: the workflows it
 * registered, and the Builder entities that fell back to no workflow.
 *
 * @experimental
 */
export interface WorkflowJudgement {
  registered: ReadonlyMap<string, RegisteredWorkflow>;
  fallbacks: readonly WorkflowFallback[];
}

/** What each draft-split refusal means for an attachment. */
const NOT_ELIGIBLE: Record<
  DraftSplitDisabledReason | "drafts-off",
  (component: string | null) => string
> = {
  "drafts-off": () =>
    "it does not keep drafts: set `status: true` and `versions: { drafts: true }`.",
  "lifecycle-disabled": () =>
    "it has no Draft/Published lifecycle: set `status: true`.",
  "password-field": component =>
    component === null
      ? "it has a password field, so it cannot keep a draft beside the live version."
      : `its component \`${component}\` has a password field, so it cannot keep a draft beside the live version.`,
  "unresolvable-component": component =>
    `its component \`${component ?? "?"}\` is not registered, so its drafts cannot be judged.`,
  "localized-component": component =>
    `it is not localized but reaches the localized component \`${component ?? "?"}\`, so one draft would hold several languages.`,
};

/**
 * A component as the configuration defines it: what the draft split reads of
 * one before, or instead of, the registry.
 *
 * @experimental
 */
export interface ConfiguredComponent {
  slug: string;
  fields: readonly FieldConfig[];
  localized?: boolean;
}

/**
 * Where an attachment's components are read from.
 *
 * @experimental
 */
export interface WorkflowComponentSource {
  /**
   * The components the configuration defines, judged as written: they may not
   * be synced to the registry yet, or may be changing in this very reload.
   */
  components?: readonly ConfiguredComponent[];
  /**
   * Whether a component the configuration does not define, such as one made
   * in the admin, is read from the registry. Off where no database is read (a
   * build); such a component is then judged at boot.
   */
  readRegistry?: boolean;
}

/**
 * Whether `target` can keep drafts, by the draft split's own predicate, with
 * its components read from `source`. The one place an attachment's
 * eligibility is decided.
 */
async function draftSplitOf(
  target: WorkflowTarget,
  kind: "collection" | "single",
  source: WorkflowComponentSource
): Promise<DraftSplitEligibility> {
  const versions = resolveVersionsConfig(target.versions, target.status);
  const input = {
    collectionHasStatus: target.status === true,
    draftsVersioningEnabled: versions?.drafts.enabled === true,
    fields: [...target.fields],
    entityKind: kind,
    documentLocalized: target.localized === true,
  };
  // The predicate stops at those first, so a target they already refuse
  // reads no components.
  const asks = input.collectionHasStatus && input.draftsVersioningEnabled;
  // Loaded where an attachment is judged, not with the registry: the registry is read on every
  // request (a collection's read names its fallback), and these reach the version-restore graph.
  const [{ evaluateDraftSplitEligibility }, { resolveComponentSchemas }] =
    await Promise.all([
      import("../versions/draft-split-eligibility"),
      import("../versions/restore-version"),
    ]);
  return evaluateDraftSplitEligibility({
    ...input,
    componentSchemas: asks
      ? // No executor: a registry read here is not part of a transaction's
        // own writes, so the pooled connection is the right one.
        await resolveComponentSchemas(input.fields, undefined, {
          known: new Map(
            (source.components ?? []).map(component => [
              component.slug,
              {
                fields: [...component.fields],
                localized: component.localized === true,
                resolved: true,
              },
            ])
          ),
          readRegistry: source.readRegistry !== false,
        })
      : null,
  });
}

/** The one problem with an attachment the server can see, or `null`. */
async function eligibilityProblem(
  target: WorkflowTarget,
  kind: "collection" | "single",
  source: WorkflowComponentSource
): Promise<string | null> {
  const result = await draftSplitOf(target, kind, source);
  if (result.eligible) return null;
  return NOT_ELIGIBLE[result.reason ?? "drafts-off"](result.componentSlug);
}

/** Every attachment the server refuses, each at its place. */
async function serverProblems(
  config: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  source: WorkflowComponentSource
): Promise<Array<{ path: string; code: string; message: string }>> {
  const problems: Array<{ path: string; code: string; message: string }> = [];
  const lists = [
    ["collections", "collection", config.collections ?? []],
    ["singles", "single", config.singles ?? []],
  ] as const;
  for (const [root, kind, targets] of lists) {
    for (const target of targets) {
      if (target.workflow === undefined) continue;
      const why = await eligibilityProblem(target, kind, source);
      if (why !== null) {
        problems.push({
          path: `${root}.${target.slug}.workflow`,
          code: "workflow_needs_drafts",
          message: `\`${target.workflow.slug}\` cannot be attached to \`${target.slug}\`: ${why}`,
        });
      }
    }
  }
  return problems;
}

/**
 * The workflows a Builder collection or Single may name, in the order the code attaches them,
 * with the built-in "Review" last unless one of them takes its slug.
 *
 * @experimental
 */
export function workflowCandidatesOf(
  codeWorkflows: readonly Workflow[]
): WorkflowCandidate[] {
  const candidates = codeWorkflows.map(workflow => ({
    workflow,
    builtIn: false,
  }));
  return candidates.some(c => c.workflow.slug === BUILT_IN_REVIEW_SLUG)
    ? candidates
    : [...candidates, { workflow: reviewWorkflow(), builtIn: true }];
}

/** The Builder targets of one kind, with the list a problem's path names them under. */
const BUILDER_LISTS = [
  ["collections", "collection"],
  ["singles", "single"],
] as const;

/**
 * One Builder target's workflow resolved among the candidates and judged by the draft split's
 * predicate (`eligibilityProblem`): the target with its workflow, or why it falls back. A target
 * naming no workflow is answered as it is.
 */
async function resolveBuilderTarget(
  { workflow: named, ...entity }: BuilderWorkflowTarget,
  kind: "collection" | "single",
  candidates: ReadonlyMap<string, WorkflowCandidate>,
  source: WorkflowComponentSource
): Promise<{ target: WorkflowTarget; fallback?: WorkflowFallback }> {
  if (named === undefined) return { target: entity };
  const candidate = candidates.get(named);
  if (candidate === undefined) {
    return {
      target: entity,
      fallback: {
        kind,
        slug: entity.slug,
        workflow: named,
        reason: "missing",
        why: `the site defines no workflow named \`${named}\`: define it in code, or name another.`,
      },
    };
  }
  const target = { ...entity, workflow: candidate.workflow };
  const why = await eligibilityProblem(target, kind, source);
  return why === null
    ? { target }
    : {
        target: entity,
        fallback: {
          kind,
          slug: entity.slug,
          workflow: named,
          reason: "cannot-attach",
          why,
        },
      };
}

/**
 * The first problem the attachment rules (`workflowAttachmentProblems`) find with each Builder
 * attachment, by its place, judged over code and Builder entities together so every entity's
 * seeded permissions are owners. The code's own problems are not read here: they were judged
 * without the Builder's entities, as a code attachment always is.
 */
function builderAttachmentProblems(
  code: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  builder: { collections: WorkflowTarget[]; singles: WorkflowTarget[] }
): Map<string, string> {
  const problems = new Map<string, string>();
  for (const problem of workflowAttachmentProblems({
    collections: [...(code.collections ?? []), ...builder.collections],
    singles: [...(code.singles ?? []), ...builder.singles],
  })) {
    if (!problems.has(problem.path))
      problems.set(problem.path, problem.message);
  }
  return problems;
}

/**
 * The Builder targets of one kind whose workflow the attachment rules accept; each the rules
 * refuse is added to `fallbacks`.
 */
function acceptedOf(
  targets: readonly WorkflowTarget[],
  kind: "collection" | "single",
  problems: ReadonlyMap<string, string>,
  fallbacks: WorkflowFallback[]
): WorkflowTarget[] {
  const list = kind === "collection" ? "collections" : "singles";
  return targets.filter(target => {
    if (target.workflow === undefined) return false;
    const why = problems.get(`${list}.${target.slug}.workflow`);
    if (why === undefined) return true;
    fallbacks.push({
      kind,
      slug: target.slug,
      workflow: target.workflow.slug,
      reason: "cannot-attach",
      why,
    });
    return false;
  });
}

/**
 * Each Builder target's workflow, judged by the rules a code attachment is: the slug resolved
 * among the candidates and the draft split's predicate (`resolveBuilderTarget`), then the
 * attachment rules (`builderAttachmentProblems`). A target any of them refuses falls back to no
 * workflow instead of refusing the start.
 */
async function judgeBuilderTargets(
  code: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  builder: {
    collections?: readonly BuilderWorkflowTarget[];
    singles?: readonly BuilderWorkflowTarget[];
  },
  candidates: ReadonlyMap<string, WorkflowCandidate>,
  source: WorkflowComponentSource
): Promise<{
  accepted: { collections: WorkflowTarget[]; singles: WorkflowTarget[] };
  fallbacks: WorkflowFallback[];
}> {
  const fallbacks: WorkflowFallback[] = [];
  // Every Builder entity, each with its workflow where it names a usable one: an entity without
  // one still owns its built-in permissions.
  const resolved = {
    collections: [] as WorkflowTarget[],
    singles: [] as WorkflowTarget[],
  };
  for (const [list, kind] of BUILDER_LISTS) {
    for (const each of builder[list] ?? []) {
      const { target, fallback } = await resolveBuilderTarget(
        each,
        kind,
        candidates,
        source
      );
      resolved[list].push(target);
      if (fallback !== undefined) fallbacks.push(fallback);
    }
  }
  const problems = builderAttachmentProblems(code, resolved);
  const accepted = {
    collections: acceptedOf(
      resolved.collections,
      "collection",
      problems,
      fallbacks
    ),
    singles: acceptedOf(resolved.singles, "single", problems, fallbacks),
  };
  return { accepted, fallbacks };
}

/** The registry's entries for the code's attachments and the Builder's accepted ones. */
function registeredFrom(
  attached: readonly WorkflowAttachments[],
  builder: { collections: WorkflowTarget[]; singles: WorkflowTarget[] },
  candidates: ReadonlyMap<string, WorkflowCandidate>,
  configPath: string | null
): Map<string, RegisteredWorkflow> {
  const entries = new Map<
    string,
    {
      workflow: Workflow;
      collections: string[];
      singles: string[];
      setInBuilder: { collections: string[]; singles: string[] };
    }
  >();
  const entryOf = (workflow: Workflow) => {
    const found = entries.get(workflow.slug);
    if (found !== undefined) return found;
    const created = {
      workflow,
      collections: [] as string[],
      singles: [] as string[],
      setInBuilder: { collections: [] as string[], singles: [] as string[] },
    };
    entries.set(workflow.slug, created);
    return created;
  };
  for (const entry of attached) {
    const into = entryOf(entry.workflow);
    into.collections.push(...entry.collections);
    into.singles.push(...entry.singles);
  }
  for (const [list] of BUILDER_LISTS) {
    for (const target of builder[list]) {
      if (target.workflow === undefined) continue;
      const into = entryOf(target.workflow);
      into[list].push(target.slug);
      into.setInBuilder[list].push(target.slug);
    }
  }
  return new Map(
    [...entries.values()].map(entry => {
      const fromBuilder =
        entry.setInBuilder.collections.length +
          entry.setInBuilder.singles.length >
        0;
      const registered: RegisteredWorkflow = {
        workflow: entry.workflow,
        definitionHash: workflowDefinitionHash(entry.workflow),
        // The built-in workflow is core's, registered by no configuration file.
        configPath:
          candidates.get(entry.workflow.slug)?.builtIn === true
            ? null
            : configPath,
        collections: entry.collections,
        singles: entry.singles,
        ...(fromBuilder ? { setInBuilder: entry.setInBuilder } : {}),
        ...(candidates.get(entry.workflow.slug)?.builtIn === true
          ? { builtIn: true }
          : {}),
      };
      return [entry.workflow.slug, registered];
    })
  );
}

/**
 * The registry for `config` and the Schema Builder's entities: each attached workflow with its
 * hash, path and attachments, and each Builder entity that fell back to no workflow.
 *
 * One judge for both. A code attachment the rules refuse refuses the configuration, every problem
 * listed, as does two definitions sharing a slug. A Builder entity names its workflow by slug:
 * every workflow the code attaches, or the built-in "Review" where the code defines none of that
 * slug. One whose workflow is not defined, or which the same rules refuse, falls back to no
 * workflow and is answered in `fallbacks`, so the start goes on. Reads nothing but the registry,
 * so a caller can judge a configuration before it writes any of it.
 *
 * @experimental
 */
export async function judgeWorkflowAttachments(
  config: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  configPath: string | null,
  source: WorkflowComponentSource = {},
  builder: {
    collections?: readonly BuilderWorkflowTarget[];
    singles?: readonly BuilderWorkflowTarget[];
  } = {}
): Promise<WorkflowJudgement> {
  // The configuration's own checks first: plugins' collections never passed
  // through `defineConfig`.
  const attached = workflowAttachmentsOf(config);
  const problems = await serverProblems(config, source);
  if (problems.length > 0) {
    throw NextlyError.validation({ errors: problems });
  }
  const candidates = new Map(
    workflowCandidatesOf(attached.map(entry => entry.workflow)).map(
      candidate => [candidate.workflow.slug, candidate]
    )
  );
  const { accepted, fallbacks } = await judgeBuilderTargets(
    config,
    builder,
    candidates,
    source
  );
  return {
    registered: registeredFrom(attached, accepted, candidates, configPath),
    fallbacks,
  };
}

/**
 * The registry for `config`: each attached workflow with its hash, path and
 * attachments. Refuses the configuration, every problem listed, when an
 * attachment cannot keep drafts or two definitions share a slug
 * (`judgeWorkflowAttachments`, with no Builder entity).
 *
 * @experimental
 */
export async function buildWorkflowRegistry(
  config: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  configPath: string | null,
  source: WorkflowComponentSource = {}
): Promise<ReadonlyMap<string, RegisteredWorkflow>> {
  return (await judgeWorkflowAttachments(config, configPath, source))
    .registered;
}

/**
 * The warning a Builder entity that fell back is reported with, in the start-up log, `nextly
 * build` and `nextly migrate:check`: the entity, the definition file that names the workflow, and
 * what this means for its content.
 *
 * @experimental
 */
export function workflowFallbackWarning(
  fallback: WorkflowFallback,
  definitionFile: string
): string {
  const entity = fallback.kind === "collection" ? "Collection" : "Single";
  return (
    `${entity} \`${fallback.slug}\` names the workflow \`${fallback.workflow}\` in ${definitionFile}, ` +
    `which cannot be used: ${fallback.why} Until this is fixed it has no workflow: ` +
    "its review state is removed and its drafts can be published without review. " +
    "Choose another workflow in the Schema Builder, or restore the one it names."
  );
}

/** One per process: see {@link processGlobal}. The boot fills it and every route reads it. */
const published = processGlobal("workflows", () => ({
  registered: new Map() as ReadonlyMap<string, RegisteredWorkflow>,
  fallbacks: [] as readonly WorkflowFallback[],
}));

/**
 * Make `next` the install's registry, and answer the one it replaces, so a
 * hot reload that is rolled back can put it back.
 *
 * @experimental
 */
export function publishWorkflows(
  next: ReadonlyMap<string, RegisteredWorkflow>
): ReadonlyMap<string, RegisteredWorkflow> {
  const previous = published.registered;
  published.registered = next;
  return previous;
}

/**
 * Make `next` the Builder entities that fell back to no workflow, the record the admin reads,
 * and answer the record it replaces, so a hot reload that is rolled back can put it back.
 *
 * @experimental
 */
export function publishWorkflowFallbacks(
  next: readonly WorkflowFallback[]
): readonly WorkflowFallback[] {
  const previous = published.fallbacks;
  published.fallbacks = next;
  return previous;
}

/**
 * The Builder entities that fell back to no workflow at this start.
 *
 * @experimental
 */
export function workflowFallbacks(): readonly WorkflowFallback[] {
  return published.fallbacks;
}

/**
 * The fallback recorded for one Builder collection or Single at this start, or `null` where its
 * workflow, if it names one, is in use: what the Schema Builder warns of on that entity.
 *
 * @experimental
 */
export function workflowFallbackOf(
  kind: "collection" | "single",
  slug: string
): WorkflowFallback | null {
  return (
    published.fallbacks.find(
      fallback => fallback.kind === kind && fallback.slug === slug
    ) ?? null
  );
}

/**
 * The workflows a Builder collection or Single may name now: every workflow the code attaches,
 * as registered, and the built-in "Review" unless the code defines its own under that slug.
 *
 * @experimental
 */
export function workflowCandidates(): WorkflowCandidate[] {
  return workflowCandidatesOf(
    registeredWorkflows()
      .filter(entry => entry.builtIn !== true)
      .map(entry => entry.workflow)
  );
}

/**
 * The registry in force, so a hot reload can put it back if it does not land.
 *
 * @experimental
 */
export function publishedWorkflows(): ReadonlyMap<string, RegisteredWorkflow> {
  return published.registered;
}

/**
 * Every registered workflow.
 *
 * @experimental
 */
export function registeredWorkflows(): RegisteredWorkflow[] {
  return [...published.registered.values()];
}

/**
 * The workflow a collection or Single is attached to, or `undefined`.
 *
 * @experimental
 */
export function workflowAttachedTo(
  kind: "collection" | "single",
  slug: string
): RegisteredWorkflow | undefined {
  return registeredWorkflows().find(entry =>
    (kind === "collection" ? entry.collections : entry.singles).includes(slug)
  );
}

/**
 * The workflow a collection or Single is attached to, as its schema read names
 * it: slug, label, its stages by name and label, and its steps by name, label
 * and kind, or `null` where none is attached. A list filters by its stages. The editor reads it to know, before a document exists, that it
 * cannot be created as published; a list reads its steps to take the
 * workflow's one step of a kind over several documents (never an approval).
 *
 * @experimental
 */
export function attachedWorkflowSummary(
  kind: "collection" | "single",
  slug: string
): {
  slug: string;
  label: string;
  /** Its stages in order, by name and the label the code gives them: what a list filters by. */
  stages: { name: string; label: string }[];
  /**
   * Its steps by name, label and kind, and whether each needs a comment: a list taking one over
   * several documents asks for that comment first, as the editor does.
   */
  steps: {
    name: string;
    label: string;
    kind: WorkflowStepKind;
    commentRequired: boolean;
  }[];
} | null {
  const attached = workflowAttachedTo(kind, slug);
  return attached === undefined
    ? null
    : {
        slug: attached.workflow.slug,
        label: attached.workflow.label,
        stages: attached.workflow.stages.map(stage => ({
          name: stage.name,
          label: stage.label,
        })),
        steps: attached.workflow.steps.map(step => ({
          name: step.name,
          label: step.label,
          kind: step.kind,
          commentRequired: step.commentRequired,
        })),
      };
}
