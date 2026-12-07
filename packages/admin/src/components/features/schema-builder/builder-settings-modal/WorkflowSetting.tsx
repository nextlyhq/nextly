"use client";

/**
 * The "Review workflow" choice of a Schema Builder collection or Single: "No workflow", the
 * built-in "Review" and each workflow the site's code defines, by label, with the chosen one's
 * stages shown read-only by their current labels. Stage names and the stages themselves come from
 * the workflow; only their labels and colours change, in Settings › Workflows.
 *
 * While the entity is created, choosing a workflow turns on the switches it needs (the Advanced
 * tab locks them while one is chosen) and says so. In its settings, the choice is unavailable
 * while drafts are off and says why; the settings never turn them on by themselves, and a
 * workflow kept while a switch it needs is turned off holds Save (`workflowHoldsSave`).
 *
 * @module components/features/schema-builder/builder-settings-modal/WorkflowSetting
 */
import { ArrowRight, Check, Info, Lock, TriangleAlert } from "lucide-react";
import { type JSX, useId } from "react";

import { StagePill } from "@admin/components/features/settings/workflows/StagePill";
import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import { useWorkflowCandidates } from "@admin/hooks/queries/useWorkflows";
import type { WorkflowCandidate } from "@admin/types/workflows";

import { BUILDER_KIND_NOUN, type BuilderKind } from "../builder-config";
import type { BuilderSettingsValues } from "../BuilderSettingsModal";

import {
  type DraftSwitchKey,
  DRAFT_SWITCHES,
  candidateOptionLabel,
  chooseAtCreate,
  draftSwitchesOff,
  keepsDrafts,
  namedWorkflow,
  switchNames,
  workflowLabelOf,
} from "./workflow-choice";

/** The select's value for "No workflow". */
const NONE = "";

interface WorkflowSettingProps {
  mode: "create" | "edit";
  kind: BuilderKind;
  values: BuilderSettingsValues;
  onChange: (next: BuilderSettingsValues) => void;
  /** At create: the switches the last choice turned on, said under the choice. */
  turnedOn?: readonly DraftSwitchKey[];
  onTurnedOn?: (keys: DraftSwitchKey[]) => void;
}

/** The ids tying the choice to the words that describe it. */
interface ChoiceIds {
  label: string;
  help: string;
  reason: string;
  hint: string;
}

/** A workflow's stages in order, read-only, by the labels and colours Settings shows. */
function WorkflowStages({
  candidate,
}: {
  candidate: WorkflowCandidate;
}): JSX.Element {
  return (
    <ol
      aria-label={`${candidate.label} stages, in order`}
      className="flex flex-wrap items-center gap-1.5"
    >
      {candidate.stages.map((stage, index) => (
        <li key={stage.name} className="inline-flex items-center gap-1.5">
          {index > 0 && (
            <ArrowRight
              aria-hidden="true"
              className="size-3.5 text-muted-foreground"
            />
          )}
          <StagePill label={stage.shownLabel} colour={stage.colour} />
        </li>
      ))}
    </ol>
  );
}

/**
 * The select: "No workflow", then each candidate by its label. A slug the site no longer offers
 * (its workflow was removed from code) stays chosen, listed by it, until a person picks another:
 * nothing changes it by itself. While the list is read, the named one is listed by its slug.
 */
function WorkflowSelect({
  ids,
  describedBy,
  candidates,
  slug,
  disabled,
  onChoose,
}: {
  ids: ChoiceIds;
  describedBy: string;
  candidates: readonly WorkflowCandidate[] | undefined;
  slug: string | null;
  disabled: boolean;
  onChoose: (slug: string | null) => void;
}): JSX.Element {
  const listed = candidates?.some(each => each.slug === slug) === true;
  return (
    <select
      aria-labelledby={ids.label}
      aria-describedby={describedBy}
      value={slug ?? NONE}
      disabled={disabled}
      onChange={event =>
        onChoose(event.target.value === NONE ? null : event.target.value)
      }
      className="block h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-50"
    >
      <option value={NONE}>No workflow</option>
      {(candidates ?? []).map(candidate => (
        <option key={candidate.slug} value={candidate.slug}>
          {candidateOptionLabel(candidate)}
        </option>
      ))}
      {slug !== null && !listed && (
        <option value={slug}>
          {candidates === undefined ? slug : `${slug} (no longer defined)`}
        </option>
      )}
    </select>
  );
}

/** Said when the list of workflows can't be read, with a way to read it again. */
function CandidatesLoadError({
  onRetry,
}: {
  onRetry: () => void;
}): JSX.Element {
  return (
    <p role="alert" className="text-xs text-danger-text">
      The workflows could not be loaded.{" "}
      <button
        type="button"
        className="font-medium underline underline-offset-4"
        onClick={onRetry}
      >
        Retry
      </button>
    </p>
  );
}

/** "Status (Draft / Published) and Version history turned on: review needs them." */
function turnedOnLine(keys: readonly DraftSwitchKey[]): string {
  const names = DRAFT_SWITCHES.filter(entry => keys.includes(entry.key)).map(
    entry => entry.name
  );
  return `${names.join(" and ")} turned on: review needs ${names.length === 1 ? "it" : "them"}.`;
}

/** What the create dialog says the choice means. */
function createDescription(chosen: WorkflowCandidate | undefined): string {
  if (chosen === undefined) return "Anyone who may publish can publish.";
  return chosen.builtIn
    ? "Someone approves each change before it's published."
    : "Defined in this site's code. Someone approves each change before it's published.";
}

/** Who may publish while none is chosen, naming the entity as its settings do. */
function noWorkflowLine(
  kind: BuilderKind,
  values: BuilderSettingsValues
): string {
  const named =
    kind === "collection" && values.pluralName
      ? values.pluralName
      : `this ${BUILDER_KIND_NOUN[kind]}`;
  return `Anyone who may publish ${named} can publish.`;
}

/** Why the choice is unavailable, or held: the switches it needs that are off. */
function DraftsReason({
  id,
  values,
  workflowLabel,
}: {
  id: string;
  values: BuilderSettingsValues;
  /** The chosen workflow's label, where one is kept; none where the choice is unavailable. */
  workflowLabel: string | null;
}): JSX.Element {
  const off = draftSwitchesOff(values);
  const Icon = workflowLabel === null ? Info : TriangleAlert;
  return (
    <p id={id} className="flex gap-1.5 text-xs text-warning-text">
      <Icon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {workflowLabel === null
          ? `Review needs drafts. Turn on ${switchNames(off)} above to choose a workflow.`
          : `${workflowLabel} needs drafts, and ${switchNames(off)} ${off.length === 1 ? "is" : "are"} off. Turn ${off.length === 1 ? "it" : "them"} back on, or choose No workflow, to save.`}
      </span>
    </p>
  );
}

/** Under a chosen workflow in the settings: its stages, read-only, and where they change. */
function ChosenReadOnly({
  chosen,
}: {
  chosen: WorkflowCandidate;
}): JSX.Element {
  return (
    <>
      <WorkflowStages candidate={chosen} />
      <p className="flex gap-1.5 text-xs text-muted-foreground">
        <Lock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
        <span>
          Read-only here.{" "}
          {chosen.builtIn
            ? "Built into Nextly."
            : "Defined in this site's code."}{" "}
          <Link
            href={buildRoute(ROUTES.SETTINGS_WORKFLOW_DETAIL, {
              slug: chosen.slug,
            })}
            className="font-medium text-foreground underline underline-offset-4"
          >
            Change labels and colours
          </Link>
        </span>
      </p>
    </>
  );
}

/** What both forms of the choice read: the ids, the candidates and the chosen workflow. */
function useWorkflowChoice(values: BuilderSettingsValues) {
  const base = useId();
  const ids: ChoiceIds = {
    label: `${base}-label`,
    help: `${base}-help`,
    reason: `${base}-reason`,
    hint: `${base}-hint`,
  };
  const { data, error, refetch } = useWorkflowCandidates();
  const candidates = data?.items;
  const slug = namedWorkflow(values);
  return {
    ids,
    candidates,
    slug,
    chosen: candidates?.find(each => each.slug === slug),
    loadError: error ? (
      <CandidatesLoadError onRetry={() => void refetch()} />
    ) : null,
  };
}

/**
 * At create: the choice turns on the switches a workflow needs, and says which it turned on.
 */
function CreateWorkflowChoice({
  values,
  onChange,
  turnedOn,
  onTurnedOn,
}: Omit<WorkflowSettingProps, "mode" | "kind">): JSX.Element {
  const { ids, candidates, slug, chosen, loadError } =
    useWorkflowChoice(values);
  const hinted = slug !== null && (turnedOn ?? []).length > 0;
  return (
    <div
      role="group"
      aria-labelledby={ids.label}
      className="grid min-w-0 gap-1.5"
    >
      <span id={ids.label} className="text-sm font-medium">
        Review workflow
      </span>
      <p id={ids.help} className="text-xs text-muted-foreground">
        {createDescription(chosen)}
      </p>
      <WorkflowSelect
        ids={ids}
        describedBy={hinted ? `${ids.help} ${ids.hint}` : ids.help}
        candidates={candidates}
        slug={slug}
        disabled={false}
        onChoose={picked => {
          const result = chooseAtCreate(values, picked);
          onTurnedOn?.(result.turnedOn);
          onChange(result.values);
        }}
      />
      {loadError}
      {chosen && <WorkflowStages candidate={chosen} />}
      {hinted && (
        <p id={ids.hint} className="flex gap-1.5 text-xs text-foreground">
          <Check
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-success-text"
          />
          <span>{turnedOnLine(turnedOn ?? [])}</span>
        </p>
      )}
    </div>
  );
}

/**
 * In the settings: unavailable while drafts are off and none is chosen, saying why; a workflow
 * kept while drafts are off says why Save waits. Nothing is turned on for the person.
 */
function EditWorkflowChoice({
  kind,
  values,
  onChange,
}: Omit<
  WorkflowSettingProps,
  "mode" | "turnedOn" | "onTurnedOn"
>): JSX.Element {
  const { ids, candidates, slug, chosen, loadError } =
    useWorkflowChoice(values);
  const drafts = keepsDrafts(values);
  return (
    <div
      role="group"
      aria-labelledby={ids.label}
      className="grid min-w-0 gap-2 rounded-lg border border-border bg-background p-3.5"
    >
      <span id={ids.label} className="text-sm font-medium">
        Review workflow
      </span>
      <p id={ids.help} className="text-xs text-muted-foreground">
        Who approves changes before they&rsquo;re published. Stages are defined
        by the workflow; their labels and colours are set in Settings ›
        Workflows.
      </p>
      <WorkflowSelect
        ids={ids}
        describedBy={drafts ? ids.help : `${ids.help} ${ids.reason}`}
        candidates={candidates}
        slug={slug}
        disabled={slug === null && !drafts}
        onChoose={picked => onChange({ ...values, workflow: picked })}
      />
      {loadError}
      {!drafts && (
        <DraftsReason
          id={ids.reason}
          values={values}
          workflowLabel={
            slug === null ? null : workflowLabelOf(candidates, slug)
          }
        />
      )}
      {drafts && chosen && <ChosenReadOnly chosen={chosen} />}
      {drafts && slug === null && (
        <p className="flex gap-1.5 text-xs text-muted-foreground">
          <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>{noWorkflowLine(kind, values)}</span>
        </p>
      )}
    </div>
  );
}

export function WorkflowSetting({
  mode,
  kind,
  ...rest
}: WorkflowSettingProps): JSX.Element {
  return mode === "create" ? (
    <CreateWorkflowChoice {...rest} />
  ) : (
    <EditWorkflowChoice kind={kind} {...rest} />
  );
}
