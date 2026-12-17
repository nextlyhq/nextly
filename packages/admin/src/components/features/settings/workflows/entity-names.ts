/**
 * How Settings › Workflows names the collections and Singles a workflow is used by: as the
 * Content menu names them, from its one cached read, which the admin's sidebar holds on every
 * page, so naming them costs no request of its own. A collection is named by its plural label,
 * else its label; a Single by its label; one the menu doesn't list (an internal type, or before
 * the menu is read) by its address. The Workflows list, a workflow's own page and its notices all
 * name them through here.
 *
 * @module components/features/settings/workflows/entity-names
 */
import {
  useContentMenuCollections,
  useContentMenuSingles,
} from "@admin/hooks/queries/useContentMenu";
import type { WorkflowSummary } from "@admin/types/workflows";

import { listPhrase } from "./workflow-settings-model";

/** How a collection or Single is named, by its kind and address. */
export type EntityNamer = (
  kind: "collection" | "single",
  slug: string
) => string;

/** The namer for collections and Singles, over the Content menu's cached read. */
export function useEntityNames(): EntityNamer {
  const collections = useContentMenuCollections().data;
  const singles = useContentMenuSingles().data;
  return (kind, slug) => {
    if (kind === "collection") {
      const found = collections?.find(each => each.name === slug);
      return found?.labels?.plural || found?.label || slug;
    }
    return singles?.find(each => each.slug === slug)?.label || slug;
  };
}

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
  const nameOf = useEntityNames();
  return listPhrase(
    workflowUsers(workflow).map(user => nameOf(user.kind, user.slug))
  );
}
