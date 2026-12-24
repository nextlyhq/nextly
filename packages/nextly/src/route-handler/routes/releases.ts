/**
 * The release routes, as a table of verbs and paths.
 */

import type { OperationType } from "@nextly/services/dispatcher";

import type { ParsedRoute } from "./parsed-route";

/**
 * The `/api/releases` route table.
 *
 * Declared as data rather than as a branch per route. Eight routes written as
 * eight `if` blocks is one function with twenty-five paths through it, and the
 * shape they all match on — id, subresource, sub-id, verb — is identical, so the
 * branches differ only in their values. Stating the values once means a new
 * route is a row, and means the depth guard and the verb gate cannot be
 * forgotten for one of them.
 *
 * `operation` is the dispatcher's shared vocabulary — list, single, create,
 * update, delete — and deliberately does NOT carry the release authority. The
 * three seeded permissions are read / create / publish, and `publish` has no
 * member in that union; widening a type every service shares to describe one of
 * them would be the wrong trade. The authority each method needs is declared in
 * `api/releases`, beside the handler that enforces it.
 */
interface ReleaseRoute {
  /**
   * Whether the path carries a release id, or the word a read of the whole
   * set is named by in that place. Release ids are UUIDs, so a word never
   * names a release.
   */
  id: boolean | string;
  /** The segment after the id, or `null` for none. */
  subresource: string | null;
  /**
   * Whether the path carries a fourth segment, such as a member id, or the
   * word a step over several members is named by in that place. Member ids
   * are UUIDs, so a word never names a member.
   */
  subId: boolean | string;
  verb: string;
  operation: OperationType;
  method: string;
}

const RELEASE_ROUTES: ReleaseRoute[] = [
  {
    id: false,
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleases",
  },
  {
    id: false,
    subresource: null,
    subId: false,
    verb: "POST",
    operation: "create",
    method: "createRelease",
  },
  // The calendar, a read of every release in a window of days. Before the
  // route that reads one release by id, so the word is not taken for an id.
  {
    id: "calendar",
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "releaseCalendar",
  },
  // Scheduling a document in one step: on its own, with an existing release
  // or in a new one, the path chosen by the body. A word in the id's place,
  // before the route that reads one release by id, as the calendar is.
  {
    id: "schedule-document",
    subresource: null,
    subId: false,
    verb: "POST",
    operation: "create",
    method: "scheduleDocument",
  },
  // The readiness of a page of releases at once, named by `?ids=`. Before the
  // route that reads one release by id, like the calendar, for the same
  // reason.
  {
    id: "readiness",
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleasesReadiness",
  },
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "GET",
    operation: "single",
    method: "getRelease",
  },
  // A release's own title and description, and the release itself. `PATCH`
  // changes only those two fields: a state is moved by the routes below,
  // never by a body.
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "PATCH",
    operation: "update",
    method: "updateRelease",
  },
  {
    id: true,
    subresource: null,
    subId: false,
    verb: "DELETE",
    operation: "delete",
    method: "deleteRelease",
  },
  {
    id: true,
    subresource: "members",
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleaseMembers",
  },
  {
    id: true,
    subresource: "members",
    subId: false,
    verb: "POST",
    operation: "create",
    method: "addReleaseMember",
  },
  // Several documents added in one step, all or none. A word in the member
  // id's place, so it is matched before any route taking a member id.
  {
    id: true,
    subresource: "members",
    subId: "batch",
    verb: "POST",
    operation: "create",
    method: "addReleaseMembers",
  },
  {
    id: true,
    subresource: "members",
    subId: true,
    verb: "DELETE",
    operation: "delete",
    method: "removeReleaseMember",
  },
  // Switching a document between going live and coming down: a change to the
  // member, so the member's own path, with the new action in the body.
  {
    id: true,
    subresource: "members",
    subId: true,
    verb: "PATCH",
    operation: "update",
    method: "changeReleaseMemberAction",
  },
  // Scheduling and cancelling are separate routes rather than one `PATCH` with a
  // state in the body: they are the two directions of the authority the seed
  // calls "schedule or cancel", and a body field is not something a route table
  // or an audit log can see.
  {
    id: true,
    subresource: "schedule",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "scheduleRelease",
  },
  {
    id: true,
    subresource: "cancel",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "cancelRelease",
  },
  // Publish now: a run of its own rather than a schedule with "now" in the
  // body, because it is refused in states scheduling accepts (a stopped
  // release is scheduled again, never run as it is), and a route is something
  // an audit log can see.
  {
    id: true,
    subresource: "publish",
    subId: false,
    verb: "POST",
    operation: "update",
    method: "publishRelease",
  },
  // A READ, and deliberately its own route rather than a field on the detail.
  // Answering it costs an identity lookup over every member, which the detail
  // read must not pay to tell the overwhelming majority of callers that nothing
  // is wrong — the state already said that. Asked instead at the moment
  // somebody is about to commit to an instant.
  {
    id: true,
    subresource: "blockers",
    subId: false,
    verb: "GET",
    operation: "list",
    method: "listReleaseBlockers",
  },
  // Every problem the release's documents have, hard and soft. Its own route
  // for the reason `blockers` is: answering it checks every document.
  {
    id: true,
    subresource: "readiness",
    subId: false,
    verb: "GET",
    operation: "single",
    method: "getReleaseReadiness",
  },
];

/**
 * `/api/releases` — the content-release surface.
 *
 * A release is a first-class object with its own lifecycle rather than a
 * sub-resource of the documents it batches, so it gets a top-level route. That
 * is the shape Contentful, Strapi and Sanity all give it, and the only one that
 * answers "what is going live on Friday?" without starting from a document.
 */
export function parseReleaseRoutes(
  id: string | undefined,
  subresource: string | undefined,
  subId: string | undefined,
  additionalParams: string[],
  httpMethod: string,
  routeParams: Record<string, string>
): ParsedRoute | null {
  // Nothing deeper than the table exists. Guarded once, so a longer path 404s
  // instead of matching a shorter route and silently ignoring the tail — which
  // would make `.../schedule/tomorrow` schedule the release.
  if (additionalParams.length > 0) return null;

  const route = RELEASE_ROUTES.find(
    candidate =>
      (typeof candidate.id === "string"
        ? candidate.id === id
        : candidate.id === Boolean(id)) &&
      candidate.subresource === (subresource ?? null) &&
      (typeof candidate.subId === "string"
        ? candidate.subId === subId
        : candidate.subId === Boolean(subId)) &&
      candidate.verb === httpMethod
  );
  if (!route) return null;

  // A word in the id's place names the route, not a release.
  if (id && route.id === true) routeParams.releaseId = id;
  // A word in the member id's place names the route, not a member.
  if (subId && route.subId === true) routeParams.memberId = subId;

  return {
    service: "releases",
    operation: route.operation,
    method: route.method,
    routeParams,
  };
}
