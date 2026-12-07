/**
 * The "Review workflow" choice of a Schema Builder collection or Single, decided once: which
 * workflow the settings name, whether they keep the drafts a workflow needs, what choosing one
 * at create turns on, and why a save is held. The Advanced tab, the new-entity dialog, the
 * settings dialog's footer and the save's review all read it from here, so they cannot disagree.
 *
 * A workflow keeps its drafts within the version history, so it needs both Status (Draft /
 * Published) and Version history on; the server refuses a save naming one without them.
 *
 * @module components/features/schema-builder/builder-settings-modal/workflow-choice
 */
import type {
  WorkflowCandidate,
  WorkflowFallback,
} from "@admin/types/workflows";

import type { BuilderSettingsValues } from "../BuilderSettingsModal";

/** The two switches a workflow needs, in the order the settings draw them. */
export const DRAFT_SWITCHES = [
  { key: "status", name: "Status (Draft / Published)", short: "Status" },
  { key: "versions", name: "Version history", short: "Version history" },
] as const;

export type DraftSwitchKey = (typeof DRAFT_SWITCHES)[number]["key"];

/** The workflow the settings name, by slug, or `null` for none. */
export function namedWorkflow(values: BuilderSettingsValues): string | null {
  return typeof values.workflow === "string" && values.workflow !== ""
    ? values.workflow
    : null;
}

/** The switches a workflow needs that are off in `values`. */
export function draftSwitchesOff(
  values: BuilderSettingsValues
): (typeof DRAFT_SWITCHES)[number][] {
  return DRAFT_SWITCHES.filter(entry => values[entry.key] !== true);
}

/** Whether `values` keep the drafts a workflow needs. */
export function keepsDrafts(values: BuilderSettingsValues): boolean {
  return draftSwitchesOff(values).length === 0;
}

/**
 * The settings once `slug` is chosen while the entity is created: a workflow turns on the
 * switches it needs (they are locked on while it is chosen), and "No workflow" leaves them as
 * they are. Answers which switches the choice turned on, so the dialog can say so.
 */
export function chooseAtCreate(
  values: BuilderSettingsValues,
  slug: string | null
): { values: BuilderSettingsValues; turnedOn: DraftSwitchKey[] } {
  if (slug === null)
    return { values: { ...values, workflow: null }, turnedOn: [] };
  const turnedOn = draftSwitchesOff(values).map(entry => entry.key);
  return {
    values: { ...values, workflow: slug, status: true, versions: true },
    turnedOn,
  };
}

/**
 * Why a save is held by the workflow, or `null` when it is not: one is named while a switch it
 * needs is off. The settings never turn the switches on by themselves.
 */
export function workflowHoldsSave(
  values: BuilderSettingsValues
): string | null {
  if (namedWorkflow(values) === null || keepsDrafts(values)) return null;
  return "Turn Status and Version history on, or choose No workflow.";
}

/** "Status", "Version history", or both joined. */
export function switchNames(
  entries: readonly (typeof DRAFT_SWITCHES)[number][]
): string {
  return entries.map(entry => entry.short).join(" and ");
}

/** How the choice lists a workflow: the built-in one and the site's own told apart. */
export function candidateOptionLabel(candidate: WorkflowCandidate): string {
  return candidate.builtIn
    ? `${candidate.label} (built in)`
    : `${candidate.label} (defined in code)`;
}

/** A workflow's label among the candidates, else its slug (one the site no longer defines). */
export function workflowLabelOf(
  candidates: readonly WorkflowCandidate[] | undefined,
  slug: string
): string {
  return candidates?.find(each => each.slug === slug)?.label ?? slug;
}

/**
 * The workflow a loaded collection or Single names. One that fell back at this start still names
 * its workflow in its definition, so the fallback's slug is kept: nothing changes it but a
 * person's choice. Otherwise the read's `workflow`, which the registry row holds as a slug and a
 * schema read as the attached workflow's summary.
 */
export function namedWorkflowOf(entity: {
  workflow?: unknown;
  workflowFallback?: WorkflowFallback | null;
}): string | null {
  if (entity.workflowFallback) return entity.workflowFallback.workflow;
  const read = entity.workflow;
  if (typeof read === "string") return read === "" ? null : read;
  if (read !== null && typeof read === "object") {
    const slug = (read as { slug?: unknown }).slug;
    return typeof slug === "string" && slug !== "" ? slug : null;
  }
  return null;
}

/**
 * Whether a loaded entity keeps drafts within its history: a workflow turned them on, and they
 * stay on, even once it is removed, until Version history is turned off.
 */
export function draftsKeptOf(versions: unknown): boolean {
  return (
    versions !== null &&
    typeof versions === "object" &&
    (versions as { drafts?: { enabled?: unknown } }).drafts?.enabled === true
  );
}
