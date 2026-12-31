"use client";

/**
 * The entity's settings a save changes, as the save's review lists them: one
 * line each, "Name: Post → Article", in the order the settings show them.
 * Drawn by every review a save can open, so a setting changed is reviewed
 * wherever it is saved.
 *
 * A change of the review workflow names each workflow by its label and, on an
 * entity already saved, says what happens to its entries before Save
 * (`WorkflowChangeConsequences`). Only that change reads the workflows.
 */
import { type JSX, useId } from "react";

import { useWorkflowCandidates } from "@admin/hooks/queries/useWorkflows";
import type { SettingChange } from "@admin/lib/builder/settings-changes";
import type { WorkflowCandidate } from "@admin/types/workflows";

import { workflowLabelOf } from "./builder-settings-modal/workflow-choice";
import { WorkflowChangeConsequences } from "./WorkflowChangeConsequences";

/** "drafts and publishing" → "Drafts and publishing". */
function sentenceCase(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** One change as it is spoken; a value is said by `say`, a setting with none reads "none". */
function changeLine(
  change: SettingChange,
  say: (value: string) => string = value => value
): string {
  const said = (value: string) => (value === "" ? "none" : say(value));
  return `${sentenceCase(change.label)}: ${said(change.from)} → ${said(change.to)}`;
}

/** The workflows' labels, read for a workflow change. */
function useCandidates(): readonly WorkflowCandidate[] | undefined {
  return useWorkflowCandidates().data?.items;
}

/** A workflow change's line, each workflow by its label. */
function WorkflowChangeLine({
  change,
}: {
  change: SettingChange;
}): JSX.Element {
  const candidates = useCandidates();
  return (
    <li className="text-muted-foreground">
      {changeLine(change, value => workflowLabelOf(candidates, value))}
    </li>
  );
}

/** What a workflow change does to a saved entity's entries. */
function WorkflowChangeNote({
  change,
}: {
  change: SettingChange;
}): JSX.Element {
  const candidates = useCandidates();
  return (
    <WorkflowChangeConsequences
      from={change.from}
      to={change.to}
      candidates={candidates}
    />
  );
}

export function SettingChangesList({
  changes,
  saved = true,
}: {
  changes: readonly SettingChange[];
  /**
   * Whether the entity is saved, so has entries a workflow change moves. False
   * for the review of its create, which has none.
   */
  saved?: boolean;
}): JSX.Element | null {
  const headingId = useId();
  if (changes.length === 0) return null;
  const workflowChange = changes.find(change => change.key === "workflow");
  return (
    <div className="space-y-2 py-2">
      <div className="space-y-1">
        <p id={headingId} className="text-sm font-medium text-foreground">
          Settings
        </p>
        <ul aria-labelledby={headingId} className="space-y-1 text-sm">
          {changes.map(change =>
            // One text each, so the line reads as it is spoken.
            change.key === "workflow" ? (
              <WorkflowChangeLine key={change.key} change={change} />
            ) : (
              <li key={change.key} className="text-muted-foreground">
                {changeLine(change)}
              </li>
            )
          )}
        </ul>
      </div>
      {saved && workflowChange !== undefined && (
        <WorkflowChangeNote change={workflowChange} />
      )}
    </div>
  );
}
