"use client";

/**
 * The workflows a site has, one card each: its label, whether it is the built-in "Review" or
 * defined in the site's code, the collections and Singles using it (each marked as set in the
 * Schema Builder or defined in code, or "Not used yet"), and its stages, each as Settings shows
 * it everywhere (its saved label and colour, else the code's label), with how many documents are
 * recorded in each. A card opens the workflow's own page. Above them, each Schema Builder
 * collection or Single whose workflow could not be used at this start.
 *
 * Collections and Singles are named as the Content menu names them, from its one cached read,
 * which the admin's sidebar holds on every page, so naming them costs no request of its own; one
 * the menu doesn't list (internal, or not yet read) is named by its address.
 */

import { Badge } from "@nextlyhq/ui";
import { ChevronRight, Component, FileCode } from "lucide-react";
import type React from "react";

import { WorkflowFallbackNotice } from "@admin/components/features/schema-builder/builder-settings-modal/WorkflowFallbackNotice";
import { Link } from "@admin/components/ui/link";
import { ROUTES, buildRoute } from "@admin/constants/routes";
import {
  useContentMenuCollections,
  useContentMenuSingles,
} from "@admin/hooks/queries/useContentMenu";
import { useWorkflowFallbacks } from "@admin/hooks/queries/useWorkflows";
import { cn } from "@admin/lib/utils";
import type { WorkflowSummary } from "@admin/types/workflows";

import { StagePill } from "./StagePill";

export interface WorkflowListProps {
  workflows: readonly WorkflowSummary[];
}

/**
 * Where a workflow comes from: "Built in" for the built-in "Review", "Defined in code" for one
 * the site's code defines. None is made here.
 */
export function WorkflowSourceBadge({
  builtIn,
}: {
  builtIn: boolean;
}): React.JSX.Element {
  const Icon = builtIn ? Component : FileCode;
  return (
    <Badge variant="outline" className="gap-1 font-normal">
      <Icon aria-hidden="true" className="size-3.5" />
      {builtIn ? "Built in" : "Defined in code"}
    </Badge>
  );
}

/** How a collection or Single is named here, by its kind and address. */
type EntityNamer = (kind: "collection" | "single", slug: string) => string;

/**
 * Names each collection and Single as the Content menu does: a collection by its plural label,
 * else its label; a Single by its label; else, where the menu doesn't list it, its address.
 */
function useEntityNames(): EntityNamer {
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

/** Each collection and Single using a workflow, with where its choice of it is made. */
function workflowUsers(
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

/** Who uses it, each marked by where it is chosen, or that nothing does yet. */
function UsedBy({
  workflow,
  nameOf,
}: {
  workflow: WorkflowSummary;
  nameOf: EntityNamer;
}): React.JSX.Element {
  const users = workflowUsers(workflow);
  if (users.length === 0) {
    return <p className="text-sm text-muted-foreground">Not used yet</p>;
  }
  return (
    <div className="grid gap-1 text-sm">
      <span className="text-muted-foreground">Used by</span>
      <ul className="flex flex-wrap gap-x-4 gap-y-1">
        {users.map(user => (
          <li
            key={`${user.kind}:${user.slug}`}
            className="inline-flex flex-wrap items-baseline gap-x-1.5"
          >
            <span>{nameOf(user.kind, user.slug)}</span>
            <span
              className={cn(
                "text-xs",
                user.inBuilder ? "text-info-text" : "text-muted-foreground"
              )}
            >
              {user.inBuilder ? "Set in the Schema Builder" : "Defined in code"}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Schema Builder collections and Singles that fell back to no workflow at this start, each
 * with a link to it in the Builder. Nothing while there are none, or while they are read.
 */
function WorkflowFallbackAlerts({
  nameOf,
}: {
  nameOf: EntityNamer;
}): React.JSX.Element | null {
  const { data } = useWorkflowFallbacks();
  const fallbacks = data?.items ?? [];
  if (fallbacks.length === 0) return null;
  return (
    <div className="space-y-3">
      {fallbacks.map(fallback => (
        <WorkflowFallbackNotice
          key={`${fallback.kind}:${fallback.slug}`}
          where="settings"
          fallback={fallback}
          name={nameOf(fallback.kind, fallback.slug)}
        />
      ))}
    </div>
  );
}

export function WorkflowList({
  workflows,
}: WorkflowListProps): React.JSX.Element {
  const nameOf = useEntityNames();
  return (
    <div className="space-y-4">
      <WorkflowFallbackAlerts nameOf={nameOf} />
      <ul className="space-y-3" aria-label="Workflows">
        {workflows.map(workflow => (
          <li key={workflow.slug}>
            <Link
              href={buildRoute(ROUTES.SETTINGS_WORKFLOW_DETAIL, {
                slug: workflow.slug,
              })}
              className="group flex items-start gap-4 rounded-lg border border-border bg-card p-4 text-card-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold">{workflow.label}</h2>
                  <WorkflowSourceBadge builtIn={workflow.builtIn} />
                </div>
                <UsedBy workflow={workflow} nameOf={nameOf} />
                <ul className="flex flex-wrap gap-x-3 gap-y-1.5">
                  {workflow.stages.map(stage => (
                    <li
                      key={stage.name}
                      className="inline-flex items-center gap-1.5 text-sm"
                    >
                      <StagePill
                        label={stage.shownLabel}
                        colour={stage.colour}
                      />
                      <span className="font-medium">
                        {workflow.stageCounts[stage.name] ?? 0}
                        <span className="sr-only"> documents</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <ChevronRight
                aria-hidden="true"
                className="mt-1 size-4 shrink-0 text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
