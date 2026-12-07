/**
 * The Activity log's read routes. `@experimental`.
 *
 *   GET /api/activity-log                   one page of the log, newest first
 *   GET /api/activity-log/filters           the filters the reader may use
 *   GET /api/activity-log/:record/:id       one row (`record`: activity or security)
 *
 * Every one asks "View activity log" first, through the reader the log's own
 * access module resolves, and every row it answers has been judged by that
 * module. A row the reader may not see answers as one that does not exist.
 *
 * The list answers `{ items, meta }`, walked by cursor: `meta.nextBefore` is
 * the `before` that reads the next page, `meta.hasNext` says whether there is
 * one, and `meta.incomplete` says some rows were left out because a check
 * could not be answered. There is no total: a count of the rows a reader may
 * see would mean judging every row of a table that only grows.
 *
 * Reading the log records nothing: a person's reads are not part of it.
 *
 * @module api/activity-log
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import { container } from "../di/container";
import type { NextlyServiceConfig } from "../di/register";
import {
  activityLogFilterChoices,
  activityLogQueryOf,
  listActivityLog,
  readActivityLogRow,
  type ActivityLogReader,
} from "../domains/audit/activity-log-read";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { configuredTimezone } from "../shared/lib/date-formatting";

import { readCaller } from "./authenticated-read";
import {
  privateToSession,
  respondData,
  respondDoc,
  respondList,
  type PaginationMeta,
} from "./response-shapes";
import { requireRouteAuthentication } from "./route-auth";
import { withErrorHandler } from "./with-error-handler";

/** The page's meta: a cursor walk, and whether rows were left out. */
type ActivityLogMeta = PaginationMeta & { incomplete: boolean };

async function readerOf(request: Request): Promise<{
  adapter: DrizzleAdapter;
  reader: ActivityLogReader;
}> {
  // Authenticated before anything is read: the route handler registers
  // services on a cold worker only for a request with credentials.
  const auth = await requireRouteAuthentication(request);
  await getCachedNextly();
  return {
    adapter: container.get<DrizzleAdapter>("adapter"),
    reader: { auth, caller: await readCaller(auth) },
  };
}

/** GET /api/activity-log */
const listRoute = async (request: Request): Promise<Response> => {
  // Parsed before any work, so a malformed filter costs nothing.
  const query = activityLogQueryOf(new URL(request.url).searchParams);
  const { adapter, reader } = await readerOf(request);
  const page = await listActivityLog(adapter, reader, query);
  const meta: ActivityLogMeta = {
    // A cursor walk: page and total describe the window returned.
    total: page.items.length,
    page: 1,
    limit: query.limit,
    totalPages: 1,
    hasNext: page.hasNext,
    hasPrev: query.before !== undefined,
    ...(page.nextBefore === undefined ? {} : { nextBefore: page.nextBefore }),
    incomplete: page.incomplete,
  };
  return respondList(page.items, meta);
};

/** GET /api/activity-log/filters */
const filtersRoute = async (request: Request): Promise<Response> => {
  const { adapter, reader } = await readerOf(request);
  const config = container.get<NextlyServiceConfig>("config");
  return respondData({
    ...(await activityLogFilterChoices(adapter, reader, {
      auditRetention: config?.auditRetention,
      // The one zone every answer is rendered in, so a reader without the
      // settings permission groups days as the rest of the admin does.
      timezone: await configuredTimezone(),
    })),
  });
};

/** GET /api/activity-log/:record/:id */
const rowRoute = async (
  request: Request,
  record: string | undefined,
  id: string | undefined
): Promise<Response> => {
  if ((record !== "activity" && record !== "security") || !id) {
    throw NextlyError.notFound({
      logContext: { reason: "activity-log-unknown-row-address" },
    });
  }
  const { adapter, reader } = await readerOf(request);
  return respondDoc(await readActivityLogRow(adapter, reader, record, id));
};

/**
 * The Activity log's routes, by the method the route parser names. Every
 * answer belongs to one session, its refusals included.
 */
export const handleActivityLogRequest = privateToSession(
  withErrorHandler(
    async (
      request: Request,
      method: string,
      routeParams: Record<string, string>
    ): Promise<Response> => {
      // Matched explicitly: a method this module does not know is not found,
      // never one of the others.
      if (method === "listActivityLog") return listRoute(request);
      if (method === "getActivityLogFilters") return filtersRoute(request);
      if (method === "getActivityLogRow") {
        return rowRoute(request, routeParams.record, routeParams.id);
      }
      throw NextlyError.notFound({
        logContext: { service: "activityLogRead", method },
      });
    }
  )
);
