/**
 * The collection list's Draft filter, as the admin's entry list asks it: every
 * entry (`status: "all"`), narrowed by `where` to those whose `status` is
 * `draft` (the list's `buildEntryWhereFilter`). The dashboard counts its drafts
 * by it, and the Content panel's Drafts View counts and lists by it, so a
 * Drafts figure and the list its link opens are the same read.
 *
 * Not `status: "draft"`, which is every state the workflow does not publish
 * and, on a localized collection, is also applied to each language's own
 * status: the two can disagree, and the link would then open a list holding
 * another number.
 *
 * @module services/dashboard/list-draft-filter
 */
import type { CountArgs } from "../../direct-api/types";

export const LIST_DRAFT_FILTER = {
  status: "all",
  where: { status: { equals: "draft" } },
} as const satisfies Pick<CountArgs<string>, "status" | "where">;
