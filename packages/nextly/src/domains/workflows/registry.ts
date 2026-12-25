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
 */

import type { FieldConfig } from "../../collections/fields/types";
import { NextlyError } from "../../errors";
import type { UiSchemaEntity } from "../../schemas/_zod/ui-schema";
import { processGlobal } from "../../shared/process-global";
import { resolveBuilderVersions } from "../versions/builder-versions";
import type {
  DraftSplitDisabledReason,
  DraftSplitEligibility,
  DraftSplitFieldsReading,
} from "../versions/draft-split-eligibility";
import { resolveVersionsConfig } from "../versions/resolve-config";

import {
  definedWorkflowsOf,
  findWorkflowsOf,
  workflowAttachmentProblems,
  type WorkflowAttachments,
  type WorkflowTarget,
} from "./attachments";
import { workflowDefinitionHash } from "./hash";
import { BUILT_IN_REVIEW_SLUG, reviewWorkflow } from "./preset";
import type { Workflow, WorkflowStepKind } from "./types";

/**
 * A workflow as the install registered it.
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
 */
export interface BuilderWorkflowTarget
  extends Omit<WorkflowTarget, "workflow"> {
  workflow?: string;
  /**
   * The fields its registry row stores, where they are not the fields judged: a start
   * judges plugin fields merged in, which only a development start then writes to the row. A
   * fallback refused by the `fields` rule records the reading of both
   * (`WorkflowJudgement.fieldsReadings`).
   */
  storedFields?: readonly FieldConfig[];
}

/**
 * A workflow a Builder collection or Single may name: every workflow the site's code attaches,
 * and the built-in "Review" unless the code defines its own under that slug.
 */
export interface WorkflowCandidate {
  workflow: Workflow;
  builtIn: boolean;
}

/**
 * What every workflow fallback records, as an interface a caller's own type can extend: the
 * entity, the workflow its definition file names, why that workflow could not be used, and, for a
 * refused attachment, the rule that refuses it. `WorkflowFallback` narrows it by `reason`.
 */
export interface WorkflowFallbackBase {
  kind: "collection" | "single";
  slug: string;
  /** The slug the definition file names. */
  workflow: string;
  reason: "missing" | "cannot-attach";
  /** The rule that refuses the attachment (`WorkflowAttachmentRule`), on a `cannot-attach` one. */
  rule?: WorkflowAttachmentRule;
  /** Why, in words, as a refused code attachment would say it. */
  why: string;
}

/**
 * A Builder collection or Single whose workflow could not be used at this start, so it has
 * none: the workflow is not defined (`missing`), or the attachment is refused by the rules a
 * code attachment is refused by (`cannot-attach`, which names the `rule`), most often because it
 * does not keep drafts. Its review state is removed as a detachment removes it.
 */
export type WorkflowFallback =
  | (WorkflowFallbackBase & { reason: "missing" })
  | (WorkflowFallbackBase & {
      reason: "cannot-attach";
      rule: WorkflowAttachmentRule;
    });

/**
 * The rule a Builder attachment is refused by: `drafts`, the entity does not keep drafts (its
 * Draft/Published lifecycle and its version history's drafts, `keepsDrafts`); `fields`, what its
 * fields or the components they reach hold cannot keep a draft beside the live version (the draft
 * split's other refusals); `attachment`, the attachment rules refuse it beside the configuration's
 * and the other Builder entities (`workflowAttachmentProblems`).
 */
export type WorkflowAttachmentRule = "drafts" | "fields" | "attachment";

/**
 * What the registry made of a configuration and the Builder's entities: the workflows it
 * registered, and the Builder entities that fell back to no workflow.
 */
export interface WorkflowJudgement {
  registered: ReadonlyMap<string, RegisteredWorkflow>;
  fallbacks: readonly WorkflowFallback[];
  /** What a Builder collection or Single may name under this configuration. */
  candidates: readonly WorkflowCandidate[];
  /**
   * The Builder registries that could not be read for this judgement, where any could not: their
   * entities are unknown, so nothing may be removed for their not being named.
   */
  builderRowsUnread?: readonly string[];
  /**
   * The configuration file the judged configuration came from, where known: a workflow it defines
   * is registered from it, attached or only listed.
   */
  configPath?: string | null;
  /**
   * For each Builder entity this judgement records as fallen back by the `fields` rule, by
   * `kind:slug`, what that rule read of it (`draftSplitFieldsReading`): of the fields judged, and
   * of the fields its row stored then where those differ. The question asked of the entity
   * compares its row as it stands with them (`unjudgedBuilderWorkflow`), and such a fallback
   * with none here answers no row.
   */
  fieldsReadings: ReadonlyMap<string, readonly DraftSplitFieldsReading[]>;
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
 */
export interface ConfiguredComponent {
  slug: string;
  fields: readonly FieldConfig[];
  localized?: boolean;
}

/**
 * Where an attachment's components are read from.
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
  const input = {
    ...draftSettingsOf(target),
    fields: [...target.fields],
    entityKind: kind,
    documentLocalized: target.localized === true,
  };
  // The predicate stops at those first, so a target they already refuse
  // reads no components.
  const asks = keepsDrafts(target);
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

/**
 * What the draft split reads of a target's own settings: whether it has a Draft/Published
 * lifecycle, and whether its version history keeps drafts (`resolveVersionsConfig`).
 */
function draftSettingsOf(target: Pick<WorkflowTarget, "status" | "versions">): {
  collectionHasStatus: boolean;
  draftsVersioningEnabled: boolean;
} {
  const versions = resolveVersionsConfig(target.versions, target.status);
  return {
    collectionHasStatus: target.status === true,
    draftsVersioningEnabled: versions?.drafts.enabled === true,
  };
}

/**
 * Whether `target` keeps drafts, as the draft split reads its settings (`draftSettingsOf`): both
 * are asked first, and a target without them is refused by the `drafts` rule. Also how the
 * question asked of an entity the judgement records as fallen back reads its row
 * (`unjudgedBuilderWorkflow`).
 */
export function keepsDrafts(
  target: Pick<WorkflowTarget, "status" | "versions">
): boolean {
  const settings = draftSettingsOf(target);
  return settings.collectionHasStatus && settings.draftsVersioningEnabled;
}

/**
 * The one problem with an attachment the server can see, or `null`: in words, and the rule that
 * refuses it, `drafts` where the target does not keep drafts, else `fields`.
 */
async function eligibilityProblem(
  target: WorkflowTarget,
  kind: "collection" | "single",
  source: WorkflowComponentSource,
  words: typeof NOT_ELIGIBLE = NOT_ELIGIBLE
): Promise<{ why: string; rule: "drafts" | "fields" } | null> {
  const result = await draftSplitOf(target, kind, source);
  if (result.eligible) return null;
  const reason = result.reason ?? "drafts-off";
  return {
    why: words[reason](result.componentSlug),
    // The two refusals a target's own Draft/Published and version-history settings bring.
    rule:
      reason === "drafts-off" || reason === "lifecycle-disabled"
        ? "drafts"
        : "fields",
  };
}

/**
 * What each refusal means for a Builder attachment: the drafts a workflow needs are switched on in
 * the Schema Builder, not in code, so those two are said in its words; the rest as for code.
 */
function builderWords(kind: "collection" | "single"): typeof NOT_ELIGIBLE {
  const entity = kind === "collection" ? "collection" : "Single";
  const turnOn = () =>
    `it does not keep drafts: turn on Status and Version history for this ${entity} in the Schema Builder.`;
  return {
    ...NOT_ELIGIBLE,
    "drafts-off": turnOn,
    "lifecycle-disabled": turnOn,
  };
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
      const problem = await eligibilityProblem(target, kind, source);
      if (problem !== null) {
        problems.push({
          path: `${root}.${target.slug}.workflow`,
          code: "workflow_needs_drafts",
          message: `\`${target.workflow.slug}\` cannot be attached to \`${target.slug}\`: ${problem.why}`,
        });
      }
    }
  }
  return problems;
}

/**
 * The workflows a Builder collection or Single may name, in the order the code attaches them,
 * with the built-in "Review" last unless one of them takes its slug.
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
 * naming no workflow is answered as it is. A fallback refused by the `fields` rule comes with the
 * readings that rule made (`fieldsReadingsOf`).
 */
async function resolveBuilderTarget(
  { workflow: named, ...entity }: BuilderWorkflowTarget,
  kind: "collection" | "single",
  candidates: ReadonlyMap<string, WorkflowCandidate>,
  source: WorkflowComponentSource
): Promise<{
  target: WorkflowTarget;
  fallback?: WorkflowFallback;
  readings?: readonly DraftSplitFieldsReading[];
}> {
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
  const problem = await eligibilityProblem(
    target,
    kind,
    source,
    builderWords(kind)
  );
  if (problem === null) return { target };
  return {
    target: entity,
    fallback: {
      kind,
      slug: entity.slug,
      workflow: named,
      reason: "cannot-attach",
      rule: problem.rule,
      why: problem.why,
    },
    ...(problem.rule === "fields"
      ? { readings: await fieldsReadingsOf(entity) }
      : {}),
  };
}

/**
 * The readings the `fields` rule made of `entity` (`draftSplitFieldsReading`): of the fields
 * judged, and, where the row stores others (a start judges plugin fields merged in, which only a
 * development start then writes), of the fields as stored then. A row matching either is the row that
 * rule judged.
 */
async function fieldsReadingsOf(
  entity: Pick<BuilderWorkflowTarget, "fields" | "storedFields" | "localized">
): Promise<DraftSplitFieldsReading[]> {
  // Loaded where an attachment is judged, as the draft split's predicate is (`draftSplitOf`).
  const { draftSplitFieldsReading } = await import(
    "../versions/draft-split-eligibility"
  );
  const localized = entity.localized === true;
  return [
    draftSplitFieldsReading(entity.fields, localized),
    ...(entity.storedFields === undefined
      ? []
      : [draftSplitFieldsReading(entity.storedFields, localized)]),
  ];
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
      rule: "attachment",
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
  codeConflicts: WorkflowFallback[];
  fieldsReadings: Map<string, readonly DraftSplitFieldsReading[]>;
}> {
  const fallbacks: WorkflowFallback[] = [];
  const fieldsReadings = new Map<string, readonly DraftSplitFieldsReading[]>();
  // Every Builder entity, each with its workflow where it names a usable one: an entity without
  // one still owns its built-in permissions.
  const resolved = {
    collections: [] as WorkflowTarget[],
    singles: [] as WorkflowTarget[],
  };
  for (const [list, kind] of BUILDER_LISTS) {
    for (const each of builder[list] ?? []) {
      const { target, fallback, readings } = await resolveBuilderTarget(
        each,
        kind,
        candidates,
        source
      );
      resolved[list].push(target);
      if (fallback !== undefined) fallbacks.push(fallback);
      if (readings !== undefined) {
        fieldsReadings.set(fieldsReadingKey(kind, each.slug), readings);
      }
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
  return {
    accepted,
    fallbacks,
    codeConflicts: codeConflictsOf(code, problems),
    fieldsReadings,
  };
}

/** The key `WorkflowJudgement.fieldsReadings` files an entity's readings under. */
function fieldsReadingKey(kind: "collection" | "single", slug: string): string {
  return `${kind}:${slug}`;
}

/**
 * The code's attachments the rules refuse only beside the Builder's entities (a permission a
 * Builder entity's slug also seeds): the code's own problems refuse the configuration where it
 * loads, so any found here is one a Builder entity brought. A start keeps such an attachment, as
 * the code declares it; a save that would bring one is refused (`assertBuilderWorkflowNamed`).
 */
function codeConflictsOf(
  code: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
  },
  problems: ReadonlyMap<string, string>
): WorkflowFallback[] {
  const conflicts: WorkflowFallback[] = [];
  for (const [list, kind] of BUILDER_LISTS) {
    for (const target of code[list] ?? []) {
      if (target.workflow === undefined) continue;
      const why = problems.get(`${list}.${target.slug}.workflow`);
      if (why === undefined) continue;
      conflicts.push({
        kind,
        slug: target.slug,
        workflow: target.workflow.slug,
        reason: "cannot-attach",
        rule: "attachment",
        why,
      });
    }
  }
  return conflicts;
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
 */
export async function judgeWorkflowAttachments(
  config: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
    workflows?: readonly Workflow[];
  },
  configPath: string | null,
  source: WorkflowComponentSource = {},
  builder: {
    collections?: readonly BuilderWorkflowTarget[];
    singles?: readonly BuilderWorkflowTarget[];
  } = {}
): Promise<WorkflowJudgement> {
  const { attached, offered, candidates, accepted, fallbacks, fieldsReadings } =
    await judgedAttachments(config, source, builder);
  return {
    registered: registeredFrom(attached, accepted, candidates, configPath),
    fallbacks,
    candidates: offered,
    configPath,
    fieldsReadings,
  };
}

/**
 * The judgement's steps, shared by a start's registry (`judgeWorkflowAttachments`) and a save's
 * refusal (`assertBuilderWorkflowNamed`): the configuration's own checks, the candidates, and each
 * Builder target judged beside the code's, with the code attachments it would refuse.
 */
async function judgedAttachments(
  config: Parameters<typeof judgeWorkflowAttachments>[0],
  source: WorkflowComponentSource,
  builder: NonNullable<Parameters<typeof judgeWorkflowAttachments>[3]>
) {
  // The configuration's own checks first: plugins' collections never passed
  // through `defineConfig`.
  const found = definedWorkflowsOf(config);
  const problems = await serverProblems(config, source);
  if (problems.length > 0) {
    throw NextlyError.validation({ errors: problems });
  }
  return attachmentsBeside(config, found, source, builder);
}

/** The Builder's targets judged beside the code's, whose workflows `found` holds. */
async function attachmentsBeside(
  config: Parameters<typeof judgeWorkflowAttachments>[0],
  { attached, defined }: ReturnType<typeof definedWorkflowsOf>,
  source: WorkflowComponentSource,
  builder: NonNullable<Parameters<typeof judgeWorkflowAttachments>[3]>
) {
  const offered = workflowCandidatesOf(defined);
  const candidates = new Map(
    offered.map(candidate => [candidate.workflow.slug, candidate])
  );
  return {
    attached,
    offered,
    candidates,
    ...(await judgeBuilderTargets(config, builder, candidates, source)),
  };
}

/**
 * The registry for `config`: each attached workflow with its hash, path and
 * attachments. Refuses the configuration, every problem listed, when an
 * attachment cannot keep drafts or two definitions share a slug
 * (`judgeWorkflowAttachments`, with no Builder entity). Reads nothing but the
 * registry, so a caller can judge a configuration before it writes any of it.
 */
export async function buildWorkflowRegistry(
  config: {
    collections?: readonly WorkflowTarget[];
    singles?: readonly WorkflowTarget[];
    workflows?: readonly Workflow[];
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
 */
export function workflowFallbackWarning(
  fallback: WorkflowFallback,
  definitionFile: string
): string {
  const entity = fallback.kind === "collection" ? "Collection" : "Single";
  return (
    `${entity} \`${fallback.slug}\` names the workflow \`${fallback.workflow}\` in ${definitionFile}, ` +
    `which cannot be used: ${fallback.why} Until this is fixed it has no workflow: ` +
    `its publishing is no longer held by \`${fallback.workflow}\`, so its drafts can be published without review. ` +
    "Choose another workflow in the Schema Builder, or restore the one it names."
  );
}

/** One per process: see {@link processGlobal}. The boot fills it and every route reads it. */
/** No fallbacks: one value, so a reset leaves the process global as it started. */
const NO_FALLBACKS: readonly WorkflowFallback[] = Object.freeze([]);

/** No readings: one value, for the same reason. */
const NO_READINGS: WorkflowJudgement["fieldsReadings"] = new Map();

const published = processGlobal("workflows", () => ({
  registered: new Map() as ReadonlyMap<string, RegisteredWorkflow>,
  fallbacks: NO_FALLBACKS,
  /** What a Builder entity may name, as the last judgement found; null before one is published. */
  candidates: null as readonly WorkflowCandidate[] | null,
  /** The Builder registries the last judgement could not read; null where it read them all. */
  builderRowsUnread: null as readonly string[] | null,
  /** The configuration file the last judgement came from; null where none was published. */
  configPath: null as string | null,
  /** What the last judgement's `fields` rule read of each entity it refused. */
  fieldsReadings: NO_READINGS,
}));

/**
 * Make `next` the install's registry, and answer the one it replaces, so a
 * hot reload that is rolled back can put it back.
 */
export function publishWorkflows(
  next: ReadonlyMap<string, RegisteredWorkflow>
): ReadonlyMap<string, RegisteredWorkflow> {
  const previous = published.registered;
  published.registered = next;
  // A registry published on its own carries no list and no fallbacks of its own: what may be named
  // is read from it, and nothing has fallen back from it.
  published.candidates = null;
  published.fallbacks = NO_FALLBACKS;
  // Nor a read of the Builder's registries, nor a configuration file: each entry carries its own.
  published.builderRowsUnread = null;
  published.configPath = null;
  published.fieldsReadings = NO_READINGS;
  return previous;
}

/**
 * Make `next` the Builder entities that fell back to no workflow, the record the admin reads,
 * and answer the record it replaces, so a hot reload that is rolled back can put it back.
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
 */
export function workflowFallbacks(): readonly WorkflowFallback[] {
  return published.fallbacks;
}

/**
 * The fallback recorded for one Builder collection or Single at this start, or `null` where its
 * workflow, if it names one, is in use: what the Schema Builder warns of on that entity. Read from
 * `fallbacks` where given (a judgement a caller already holds).
 */
export function workflowFallbackOf(
  kind: "collection" | "single",
  slug: string,
  fallbacks: readonly WorkflowFallback[] = published.fallbacks
): WorkflowFallback | null {
  return (
    fallbacks.find(
      fallback => fallback.kind === kind && fallback.slug === slug
    ) ?? null
  );
}

/**
 * The workflows a Builder collection or Single may name now: every workflow the code attaches,
 * as registered, and the built-in "Review" unless the code defines its own under that slug.
 */
export function workflowCandidates(): WorkflowCandidate[] {
  // The judgement's own list where one was published, which holds the workflows the
  // configuration lists and attaches nowhere; else those the registered ones show.
  return published.candidates !== null
    ? [...published.candidates]
    : workflowCandidatesOf(
        registeredWorkflows()
          .filter(entry => entry.builtIn !== true)
          .map(entry => entry.workflow)
      );
}

/**
 * Every workflow a Builder collection or Single may name (`workflowCandidates`), each as registered
 * where something attaches it, else unused: attached to no collection or Single. The one list
 * Settings shows and the Schema Builder offers, so a workflow nothing uses yet can be named, and
 * its stages labelled, before anything attaches it. A workflow defined in code is registered from
 * the configuration file the others are; the built-in "Review" from none.
 */
export function listedWorkflows(): RegisteredWorkflow[] {
  const registered = registeredWorkflows();
  // The judgement's own file, which a workflow only listed is registered from too; else the file
  // the attached ones show.
  const configPath =
    published.configPath ??
    registered.find(entry => entry.builtIn !== true)?.configPath ??
    null;
  const listed = workflowCandidates().map(
    candidate =>
      registered.find(
        entry => entry.workflow.slug === candidate.workflow.slug
      ) ?? {
        workflow: candidate.workflow,
        definitionHash: workflowDefinitionHash(candidate.workflow),
        configPath: candidate.builtIn ? null : configPath,
        collections: [],
        singles: [],
        ...(candidate.builtIn ? { builtIn: true } : {}),
      }
  );
  // A registered workflow is always one a Builder entity may name; kept all the same, so none
  // attached is ever left out of the list.
  return [...listed, ...registered.filter(entry => !listed.includes(entry))];
}

/** The judgement in force: the registry, the fallbacks and what a Builder entity may name. */
export function currentWorkflowJudgement(): WorkflowJudgement {
  return {
    registered: published.registered,
    fallbacks: published.fallbacks,
    candidates: published.candidates ?? workflowCandidates(),
    ...(published.builderRowsUnread === null
      ? {}
      : { builderRowsUnread: published.builderRowsUnread }),
    ...(published.configPath === null
      ? {}
      : { configPath: published.configPath }),
    fieldsReadings: published.fieldsReadings,
  };
}

/**
 * Make `judgement` the install's: its registry, the fallbacks the admin reads and what a Builder
 * entity may name. Answers the judgement it replaces, so a hot reload that is rolled back can put
 * it back.
 */
export function publishWorkflowJudgement(
  judgement: WorkflowJudgement
): WorkflowJudgement {
  const previous = currentWorkflowJudgement();
  published.registered = judgement.registered;
  published.fallbacks = judgement.fallbacks;
  published.candidates = judgement.candidates;
  published.builderRowsUnread = judgement.builderRowsUnread ?? null;
  published.configPath = judgement.configPath ?? null;
  published.fieldsReadings = judgement.fieldsReadings;
  return previous;
}

/**
 * The readings the `fields` rule made of the Builder collection or Single `kind`/`slug` in
 * `judgement` (`WorkflowJudgement.fieldsReadings`): none where it records no such fallback.
 */
export function workflowFieldsReadingsOf(
  kind: "collection" | "single",
  slug: string,
  judgement: Pick<WorkflowJudgement, "fieldsReadings">
): readonly DraftSplitFieldsReading[] {
  return judgement.fieldsReadings.get(fieldsReadingKey(kind, slug)) ?? [];
}

/**
 * A Builder collection or Single as the registry judges its workflow, from what its registry row
 * stores (or a save is about to store): its history as the resolved config, whose drafts a named
 * workflow turns on (`resolveBuilderVersions`), and the workflow it names, if any.
 */
export function builderWorkflowTarget(entity: {
  slug: string;
  status?: boolean;
  versions?: { drafts?: { enabled?: boolean } } | null;
  localized?: boolean;
  fields: readonly FieldConfig[];
  workflow?: string | null;
  storedFields?: readonly FieldConfig[];
}): BuilderWorkflowTarget {
  const versions =
    entity.versions === null || entity.versions === undefined
      ? false
      : { drafts: entity.versions.drafts?.enabled === true };
  return {
    slug: entity.slug,
    status: entity.status === true,
    versions,
    localized: entity.localized === true,
    fields: entity.fields,
    ...(typeof entity.workflow === "string" && entity.workflow !== ""
      ? { workflow: entity.workflow }
      : {}),
    // The fields the row stores, where the judgement judges others.
    ...(entity.storedFields === undefined
      ? {}
      : { storedFields: entity.storedFields }),
  };
}

/**
 * The Schema Builder's collections and Singles as its definition file (`ui-schema.json`) records
 * them, as the registry judges their workflow: what a command that reads no database judges (`nextly
 * build`, `migrate:check`), from the file the deploy's `nextly migrate` writes the rows from. An
 * entry the configuration also declares is left out: the code owns that slug.
 */
export function builderWorkflowTargetsOfDefinition(
  manifest: {
    collections?: readonly UiSchemaEntity[];
    singles?: readonly UiSchemaEntity[];
  },
  config: {
    collections?: ReadonlyArray<{ slug: string }>;
    singles?: ReadonlyArray<{ slug: string }>;
  }
): { collections: BuilderWorkflowTarget[]; singles: BuilderWorkflowTarget[] } {
  const targets = (
    entries: readonly UiSchemaEntity[],
    declared: ReadonlyArray<{ slug: string }>
  ) =>
    entries
      .filter(entry => !declared.some(each => each.slug === entry.slug))
      .map(entry =>
        builderWorkflowTarget({
          slug: entry.slug,
          status: entry.status === true,
          // As the replay resolves it, so a named workflow keeps its drafts here as on the row.
          versions: resolveBuilderVersions(
            entry.versions,
            entry.versionsMaxPerDoc,
            entry.workflow,
            entry.drafts
          ),
          localized: entry.localized === true,
          fields: entry.fields as unknown as FieldConfig[],
          workflow: entry.workflow,
        })
      );
  return {
    collections: targets(manifest.collections ?? [], config.collections ?? []),
    singles: targets(manifest.singles ?? [], config.singles ?? []),
  };
}

/**
 * Everything a start judges one Builder entity's change with: the configuration and every Schema
 * Builder collection and Single as stored, the entity's stored self among them unless the change
 * creates it. The entity is judged as the change would leave it, in place of its stored self.
 */
export interface WorkflowChangeContext {
  config: Parameters<typeof judgeWorkflowAttachments>[0];
  builder: {
    collections?: readonly BuilderWorkflowTarget[];
    singles?: readonly BuilderWorkflowTarget[];
  };
  source?: WorkflowComponentSource;
}

/**
 * Refuse a save of a Builder collection or Single that a start would answer with an attachment it
 * cannot make, by the judgement a start makes (`judgeWorkflowAttachments`), before the save stores
 * anything. Two things are refused:
 * - the workflow the entity names after the save (`workflow`), where it cannot be used: a
 *   workflow that is not a slug is refused as malformed, since the dispatcher forwards the body
 *   unvalidated, and one the judgement falls back from is refused with its reason;
 * - an attachment of ANY other entity, code's or the Builder's, that the judgement accepts as the
 *   entities stand and refuses once the save lands, such as a collection whose slug seeds a
 *   permission another's workflow also names (`assertNoWorkflowTaken`).
 * An entity already refused before the save does not stop it: only what the save brings is.
 */
export async function assertBuilderWorkflowNamed(
  entity: Omit<
    Parameters<typeof builderWorkflowTarget>[0],
    "workflow" | "fields"
  > & {
    fields: readonly unknown[];
    workflow: unknown;
  },
  kind: "collection" | "single",
  context: WorkflowChangeContext
): Promise<void> {
  if (
    entity.workflow !== undefined &&
    entity.workflow !== null &&
    (typeof entity.workflow !== "string" || entity.workflow === "")
  ) {
    throw NextlyError.validation({
      errors: [
        {
          path: "workflow",
          code: "workflow_not_named",
          message: "Name a workflow by its slug, or send null for none.",
        },
      ],
    });
  }
  const target = builderWorkflowTarget({
    ...entity,
    fields: entity.fields as readonly FieldConfig[],
    workflow: typeof entity.workflow === "string" ? entity.workflow : null,
  });
  await assertNoWorkflowTaken(target, kind, context, {
    refuseOwn: own => {
      if (target.workflow === undefined) return;
      throw NextlyError.validation({
        errors: [
          {
            path: "workflow",
            code: "workflow_cannot_attach",
            message: `\`${own.workflow}\` cannot be chosen for \`${target.slug}\`: ${own.why}`,
          },
        ],
      });
    },
  });
}

/**
 * Refuse a change of one Builder collection or Single that would take an attachment from ANY other
 * entity, code's or the Builder's: one the judgement accepts as the entities stand and refuses once
 * the entity stands as `target`. The one comparison a Schema Builder save
 * (`assertBuilderWorkflowNamed`) and a write of the entity's registry row
 * (`assertRowWriteTakesNoWorkflow`) are judged by. An attachment already refused as the entities
 * stand does not stop the change, and neither does a problem of the configuration's own, which no
 * Builder entity's change brings or takes away: only what the change brings is refused.
 *
 * A rename is refused too where it would cost the entity its own workflow: one in use as the
 * entity stands, which the attachment rules refuse under the new slug.
 */
export async function assertNoWorkflowTaken(
  /** The entity as the change leaves it. */
  target: BuilderWorkflowTarget,
  kind: "collection" | "single",
  context: WorkflowChangeContext,
  options: {
    /** The slug a rename moves the entity from, whose stored self the change leaves nowhere. */
    renamedFrom?: string;
    /**
     * Told the refusal of the entity's own attachment before any other entity's is looked at: a
     * caller that refuses it throws here. Without it, the entity falls back as at a start, but
     * for a rename that costs it a workflow in use.
     */
    refuseOwn?: (own: WorkflowFallback) => void;
  } = {}
): Promise<void> {
  // The whole judgement, as a start makes it, with the entities as stored and as the change leaves
  // them: the candidates, the drafts, and the attachment rules over every entity.
  const list = kind === "collection" ? "collections" : "singles";
  const others = (context.builder[list] ?? []).filter(
    each => each.slug !== target.slug && each.slug !== options.renamedFrom
  );
  const found = findWorkflowsOf(context.config);
  const refusedAmong = async (builder: WorkflowChangeContext["builder"]) =>
    refusedAttachments(
      await attachmentsBeside(
        context.config,
        found,
        context.source ?? {},
        builder
      )
    );
  const after = await refusedAmong({
    ...context.builder,
    [list]: [...others, target],
  });
  const own = after.get(`${kind}:${target.slug}`);
  if (own !== undefined) options.refuseOwn?.(own);
  const before = await refusedAmong(context.builder);
  const renamed = context.builder[list]?.find(
    each => each.slug === options.renamedFrom
  );
  if (
    own?.reason === "cannot-attach" &&
    own.rule === "attachment" &&
    renamed?.workflow !== undefined &&
    !before.has(`${kind}:${renamed.slug}`)
  ) {
    throw NextlyError.validation({
      errors: [
        {
          path: "slug",
          code: "workflow_cannot_attach",
          message: `Renaming \`${renamed.slug}\` to \`${target.slug}\` would leave it without its workflow \`${own.workflow}\`: ${own.why}`,
        },
      ],
    });
  }
  const brought = [...after].find(
    ([key]) => key !== `${kind}:${target.slug}` && !before.has(key)
  )?.[1];
  if (brought === undefined) return;
  throw NextlyError.validation({
    errors: [
      {
        path: "slug",
        code: "workflow_cannot_attach",
        message: `Saving \`${target.slug}\` would leave \`${brought.slug}\` without its workflow \`${brought.workflow}\`: ${brought.why}`,
      },
    ],
  });
}

/** Every attachment a judgement refuses, the Builder's and the code's, by `kind:slug`. */
function refusedAttachments(judged: {
  fallbacks: readonly WorkflowFallback[];
  codeConflicts: readonly WorkflowFallback[];
}): Map<string, WorkflowFallback> {
  return new Map(
    [...judged.fallbacks, ...judged.codeConflicts].map(each => [
      `${each.kind}:${each.slug}`,
      each,
    ])
  );
}

/**
 * The registry in force, so a hot reload can put it back if it does not land.
 */
export function publishedWorkflows(): ReadonlyMap<string, RegisteredWorkflow> {
  return published.registered;
}

/**
 * Every registered workflow.
 */
export function registeredWorkflows(): RegisteredWorkflow[] {
  return [...published.registered.values()];
}

/**
 * The workflow a collection or Single is attached to, or `undefined`: in the registry in force, or
 * in `registered` where given (a judgement a caller already holds, so its other answers and this
 * one come from the same judgement).
 */
export function workflowAttachedTo(
  kind: "collection" | "single",
  slug: string,
  registered: ReadonlyMap<string, RegisteredWorkflow> = published.registered
): RegisteredWorkflow | undefined {
  return [...registered.values()].find(entry =>
    (kind === "collection" ? entry.collections : entry.singles).includes(slug)
  );
}

/**
 * The workflow a collection or Single is attached to, as its schema read names
 * it: slug, label, its stages by name and label, and its steps by name, label
 * and kind, or `null` where none is attached. A list filters by its stages. The editor reads it to know, before a document exists, that it
 * cannot be created as published; a list reads its steps to take the
 * workflow's one step of a kind over several documents (never an approval).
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

/**
 * Whether review state is held back from following the workflows under `judgement`: a Builder
 * registry could not be read, so the entities it holds are unknown, and following would remove
 * their review state as though their workflows had been taken away. The one answer a start's
 * sweep and a restore from the trash both ask, so the two hold back alike.
 */
export function workflowFollowHeldBack(
  judgement: Pick<WorkflowJudgement, "builderRowsUnread">
): boolean {
  return (judgement.builderRowsUnread ?? []).length > 0;
}
