"use client";

/**
 * What a change of a saved collection's or Single's review workflow does to its entries, said in
 * the save's review before Save: published entries stay live in every case; adding a workflow
 * moves the drafts of entries not yet published to its first stage, and a published entry's
 * draft to the stage it sets for after a publish; changing it does the same under the new one,
 * leaving where they stood and their approvals behind; removing it removes review state and
 * approvals, so the drafts can be published without approval, recorded in the history of each
 * entry that held review state (a draft with none stored has nothing to remove).
 * The change is saved to the definition file, so it reaches other environments with a deploy.
 *
 * @module components/features/schema-builder/WorkflowChangeConsequences
 */
import { Info, TriangleAlert } from "lucide-react";
import type { JSX } from "react";

import { cn } from "@admin/lib/utils";
import type { WorkflowCandidate } from "@admin/types/workflows";

import { workflowLabelOf } from "./builder-settings-modal/workflow-choice";

/** Which kind of change it is, from the slugs before and after ("" for none). */
function workflowChangeKind(
  from: string,
  to: string
): "attach" | "change" | "remove" {
  if (from === "") return "attach";
  return to === "" ? "remove" : "change";
}

export function WorkflowChangeConsequences({
  from,
  to,
  candidates,
}: {
  from: string;
  to: string;
  candidates: readonly WorkflowCandidate[] | undefined;
}): JSX.Element {
  const kind = workflowChangeKind(from, to);
  const toLabel = workflowLabelOf(candidates, to);
  // The stage drafts start at, by the label Settings shows; while the list is read, unnamed.
  const first = candidates?.find(each => each.slug === to)?.stages[0]
    ?.shownLabel;
  const firstStage = first ? (
    <>
      <b className="font-semibold">{first}</b>, the first stage of {toLabel}
    </>
  ) : (
    <>the first stage of {toLabel}</>
  );
  // Where the drafts go under the workflow chosen: one never published starts at its first
  // stage, a published entry's draft at the stage it sets for after a publish.
  const draftsMove = (
    <>
      Drafts of entries not yet published move to {firstStage}; drafts of
      published entries move to the stage {toLabel} sets for after a publish.
    </>
  );
  const warn = kind !== "attach";
  const Icon = warn ? TriangleAlert : Info;
  return (
    <div
      role="note"
      aria-label="What happens to the entries"
      className={cn(
        "grid grid-cols-[16px_minmax(0,1fr)] gap-x-2.5 gap-y-1 rounded-lg border p-3 text-sm",
        warn
          ? "border-warning-border bg-warning-surface"
          : "border-border bg-card"
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4",
          warn ? "text-warning-text" : "text-muted-foreground"
        )}
      />
      <ul className="list-disc space-y-1 pl-4">
        <li>Published entries stay live.</li>
        {kind === "attach" && (
          <li>{draftsMove} Each needs approval before it&rsquo;s published.</li>
        )}
        {kind === "change" && (
          <li>
            {draftsMove} Where they stood in {workflowLabelOf(candidates, from)}
            , and its approvals, aren&rsquo;t kept.
          </li>
        )}
        {kind === "remove" && (
          <>
            <li>
              Review state and approvals are removed from the drafts, so anyone
              who may publish can publish them.
            </li>
            <li>
              The history of each entry that held review state records the
              change.
            </li>
          </>
        )}
      </ul>
      <p
        className={cn(
          "col-start-2 text-xs",
          warn ? "text-foreground" : "text-muted-foreground"
        )}
      >
        Saved to the Schema Builder&rsquo;s definition file. It applies on this
        site now, and on staging and production with your next deploy.
      </p>
    </div>
  );
}
