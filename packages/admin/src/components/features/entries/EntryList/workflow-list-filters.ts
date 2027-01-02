/**
 * The entry list's review filters, for a collection a workflow holds: by stage, and by review
 * ("Assigned to me", "Waiting for my review", "Changed since approved"). Each is offered as a
 * list filter is (`ListFilter`), so the toolbar draws it, keeps its choice in the URL and
 * adds its `where` to the request exactly as it does a plugin's; each `where` is a top-level key
 * the server reads (`_stage`, `_assignedToMe`, `_waitingForMe`, `_changedSinceApproved`).
 *
 * @module components/features/entries/EntryList/workflow-list-filters
 */
import type { ListFilter } from "./plugin-filters";

/** The stage filter's name: under core's own namespace, which no plugin slug can take. */
export const STAGE_FILTER = "nextly.review-stage";
/** The review filter's name. */
export const REVIEW_FILTER = "nextly.review";

/**
 * Whether a `pf` value (`<filter>:<value>`) chooses one of the review filters: offered from the
 * collection's own metadata, never from the plugins' meta, so a link choosing one needs only the
 * collection to be read.
 */
export function choosesReviewFilter(param: string): boolean {
  const name = param.slice(0, Math.max(param.lastIndexOf(":"), 0));
  return name === STAGE_FILTER || name === REVIEW_FILTER;
}

/** Whether the choice a `pf` value makes is one of `offered`. */
export const isOffered = (
  param: string,
  offered: readonly ListFilter[]
): boolean =>
  offered.some(filter =>
    filter.options.some(option => param === `${filter.name}:${option.value}`)
  );

/**
 * `collection` as this reader's list draws it: without its workflow where they are not told how its
 * entries stand in review, so the list has no Review column and no bulk move.
 */
export function forReader<
  T extends { workflow?: unknown; reviewShown?: boolean },
>(collection: T | undefined): T | undefined {
  return collection?.reviewShown === false && collection.workflow
    ? { ...collection, workflow: null }
    : collection;
}

/**
 * The review filters a collection's list offers: none where no workflow holds it; the stage
 * filter only where its stages are known. A reader who is not told how its entries stand in review
 * (`reviewShown: false`) is offered what is given to them alone: "Assigned to me" and "Waiting for
 * my review", which the server answers to whoever may read the collection.
 */
export function workflowListFilters(
  workflow:
    | { stages?: readonly { name: string; label: string }[] }
    | null
    | undefined,
  reviewShown = true
): ListFilter[] {
  if (!workflow) return [];
  const stages = reviewShown ? (workflow.stages ?? []) : [];
  return [
    ...(stages.length > 0
      ? [
          {
            name: STAGE_FILTER,
            label: "Stage",
            options: stages.map(stage => ({
              value: stage.name,
              label: stage.label,
              where: { _stage: stage.name },
            })),
          },
        ]
      : []),
    {
      name: REVIEW_FILTER,
      label: "Review",
      options: [
        {
          value: "assigned",
          label: "Assigned to me",
          where: { _assignedToMe: true },
        },
        {
          value: "waiting",
          label: "Waiting for my review",
          where: { _waitingForMe: true },
        },
        ...(reviewShown
          ? [
              {
                value: "changed",
                label: "Changed since approved",
                where: { _changedSinceApproved: true },
              },
            ]
          : []),
      ],
    },
  ];
}
