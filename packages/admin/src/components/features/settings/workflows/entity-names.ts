/**
 * The collections and Singles a workflow is used by, for Settings › Workflows: which they are, and
 * as a phrase of the names the Content menu gives them (`useContentNames`).
 *
 * @module components/features/settings/workflows/entity-names
 */
import { useContentNames } from "@admin/hooks/useContentNames";
import type { WorkflowSummary } from "@admin/types/workflows";

import { listPhrase } from "./workflow-settings-model";

/** Each collection and Single using a workflow, collections first, with where it is chosen. */
export function workflowUsers(
  workflow: WorkflowSummary
): { slug: string; kind: "collection" | "single"; inBuilder: boolean }[] {
  return [
    ...workflow.collections.map(slug => ({
      slug,
      kind: "collection" as const,
      inBuilder: workflow.setInBuilder.collections.includes(slug),
    })),
    ...workflow.singles.map(slug => ({
      slug,
      kind: "single" as const,
      inBuilder: workflow.setInBuilder.singles.includes(slug),
    })),
  ];
}

/**
 * Who uses a workflow, read as a phrase of their names: "Blog posts, Pages and banner"; empty
 * where nothing does.
 */
export function useWorkflowUsersPhrase(workflow: WorkflowSummary): string {
  const nameOf = useContentNames();
  return listPhrase(
    workflowUsers(workflow).map(user => nameOf(user.kind, user.slug))
  );
}
