/**
 * The Activity log's read routes. `@experimental`.
 *
 *   GET /api/activity-log                   one page of the log, newest first
 *   GET /api/activity-log/filters           the filters the reader may use
 *   POST /api/activity-log/export           the filtered log as a CSV or JSON file
 *   GET /api/activity-log/:record/:id       one row (`record`: activity or security)
 *
 * Every one asks "View activity log" first, through the reader the log's own
 * access module resolves, and every row it answers has been judged by that
 * module. A row the reader may not see answers as one that does not exist.
 *
 * The list answers `{ items, meta }`, walked by cursor: `meta.nextBefore` is
 * the `before` that reads the next page, `meta.hasNext` says whether there is
 * one, and `meta.incomplete` says some rows were left out, or name no document, because a check
 * could not be answered. There is no total: a count of the rows a reader may
 * see would mean judging every row of a table that only grows.
 *
 * Reading the log records nothing: a person's reads are not part of it. An
 * export is different: a file of the log's personal data leaving the site is
 * recorded, once, before its first byte is sent.
 *
 * @module api/activity-log
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";
import { z } from "zod";

import { crossSiteSessionWrite } from "../auth/csrf/cross-site-session-write";
import { getService } from "../di";
import { container } from "../di/container";
import type { NextlyServiceConfig } from "../di/register";
import {
  activityExportStream,
  recordActivityExport,
} from "../domains/audit/activity-export";
import {
  ACTIVITY_EXPORT_FORMATS,
  type ActivityExportFormat,
} from "../domains/audit/activity-export-format";
import { resolveActivityViewer } from "../domains/audit/activity-log-access";
import {
  ACTIVITY_LOG_MAX_LIMIT,
  filtersDigestInput,
} from "../domains/audit/activity-log-query";
import {
  activityLogFilterChoices,
  activityLogQueryOf,
  listActivityLog,
  readActivityLogRow,
  type ActivityLogReader,
} from "../domains/audit/activity-log-read";
import { buildAuditLogWriter } from "../domains/audit/audit-log-writer";
import { genericPublicMessage } from "../errors/error-codes";
import { NextlyError } from "../errors/nextly-error";
import { getCachedNextly } from "../init";
import { configuredTimezone } from "../shared/lib/date-formatting";
import { markDatesFormatted } from "../shared/lib/dates-formatted";
import { getTrustedClientIp } from "../utils/get-trusted-client-ip";
import { readProxyTrustSettings } from "../utils/proxy-trust";

import { readCaller } from "./authenticated-read";
import { buildErrorResponse } from "./error-response";
import { readJsonBody } from "./read-json-body";
import { readOrGenerateRequestId } from "./request-id";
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

/** The paging parameters an export refuses: it always walks from the top. */
const EXPORT_REFUSES = ["before", "limit"] as const;

/**
 * An export's body: the format, and the list's own filters by their query
 * names, each one value or a list of them, as the address would repeat it.
 */
const exportBodySchema = z
  .object({
    format: z.enum(ACTIVITY_EXPORT_FORMATS, { message: "Choose csv or json." }),
    filters: z
      .record(z.string(), z.union([z.string(), z.array(z.string())]))
      .default({}),
  })
  .strict();

/** One part of a body the schema refused, as a validation error names it. */
function refusal(issue: z.ZodError["issues"][number]): {
  path: string;
  code: string;
  message: string;
} {
  return {
    path: issue.path.join("."),
    code: "INVALID",
    message: issue.message,
  };
}

/**
 * The format and the read's parameters an export's body asks for; refuses a
 * body that isn't one, and paging, which an export doesn't take.
 */
async function exportAskOf(
  request: Request
): Promise<{ format: ActivityExportFormat; params: URLSearchParams }> {
  const parsed = exportBodySchema.safeParse(await readJsonBody(request));
  if (!parsed.success) {
    throw NextlyError.validation({ errors: parsed.error.issues.map(refusal) });
  }
  const { format, filters } = parsed.data;
  const paging = EXPORT_REFUSES.filter(name => name in filters);
  if (paging.length > 0) {
    throw NextlyError.validation({
      errors: paging.map(name => ({
        path: `filters.${name}`,
        code: "INVALID",
        message:
          "An export always starts at the newest row and reads them all.",
      })),
    });
  }
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters)) {
    for (const each of Array.isArray(value) ? value : [value]) {
      params.append(name, each);
    }
  }
  return { format, params };
}

/** The refusal of any method but POST, with the `Allow` header HTTP asks for. */
function exportMethodRefused(request: Request): Response {
  const response = buildErrorResponse(
    new NextlyError({
      code: "METHOD_NOT_ALLOWED",
      publicMessage: genericPublicMessage("METHOD_NOT_ALLOWED"),
    }),
    { requestId: readOrGenerateRequestId(request) }
  );
  response.headers.set("Allow", "POST");
  return response;
}

/** The day `at` falls on in `timezone` (UTC for none), as `YYYY-MM-DD`. */
function dayIn(at: Date, timezone: string | null): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone ?? "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The headers of an export's answer: a download, stored by no one. */
function exportHeaders(
  format: ActivityExportFormat,
  day: string
): Record<string, string> {
  return {
    "Content-Type":
      format === "csv"
        ? "text/csv; charset=utf-8"
        : "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="activity-log-${day}.${format}"`,
    "Cache-Control": "private, no-store, no-transform",
    "X-Content-Type-Options": "nosniff",
    // Sent as it is written, not held back by a proxy until it ends.
    "X-Accel-Buffering": "no",
  };
}

/**
 * POST /api/activity-log/export, `{ format: "csv" | "json", filters }`
 *
 * The rows the list would give the reader for the same filters, every page of
 * them, as one file. A POST, because it writes the export's record: a link
 * or a page on another site can't make one, as the cross-site check every
 * session-authenticated write takes refuses it. In order, so every refusal is
 * an ordinary error answer and never a broken download:
 *
 * 1. Any other method is refused (a HEAD included), before anything is read.
 * 2. The caller is authenticated, and a session's request must come from the
 *    app's own origin.
 * 3. The caller must be a person signed in to the admin: an API key's export
 *    is not this route's to make.
 * 4. The format and the filters are parsed, the filters by the list's own
 *    parser; paging (`before`, `limit`) is refused, since an export starts at
 *    the top.
 * 5. "View activity log" is asked, through the reader the list resolves, and
 *    the first page is read.
 * 6. The export is recorded, before the first byte is sent, so an export
 *    stopped or cut short still leaves its trace.
 * 7. The file is streamed, a page at a time, as its reader takes it.
 */
const exportRoute = async (request: Request): Promise<Response> => {
  if (request.method !== "POST") return exportMethodRefused(request);
  const { adapter, reader } = await readerOf(request);
  const crossSite = crossSiteSessionWrite(
    request,
    request.method,
    reader.auth,
    "activity-export-cross-site"
  );
  if (crossSite !== null) throw crossSite;
  if (reader.auth.authMethod !== "session" || !reader.auth.userId) {
    throw NextlyError.personOnly({
      doing: "export the activity log",
      logContext: { reason: "activity-export-not-a-session" },
    });
  }
  const { format, params } = await exportAskOf(request);
  const query = {
    ...activityLogQueryOf(params),
    limit: ACTIVITY_LOG_MAX_LIMIT,
  };
  // The permission is asked here, and the reader's authority with it: whether
  // the file has the owners' columns is the same answer the list's rows are
  // judged by.
  const viewer = await resolveActivityViewer(reader.auth, reader.caller);
  const owner = viewer.kind === "resolved" && viewer.owner;
  const first = await listActivityLog(adapter, reader, query);
  const exportedAt = new Date();
  const timezone = await configuredTimezone();
  const parsedFilters = JSON.parse(filtersDigestInput(query)) as Record<
    string,
    unknown
  >;
  const trust = readProxyTrustSettings(() => getService("config"));
  const writer = buildAuditLogWriter(getService as (name: string) => unknown);
  await recordActivityExport(writer, {
    actorUserId: reader.auth.userId,
    format,
    filters: parsedFilters,
    ipAddress: getTrustedClientIp(request, trust),
    userAgent: request.headers.get("user-agent"),
  });
  const body = activityExportStream(
    {
      first,
      next: before => listActivityLog(adapter, reader, { ...query, before }),
    },
    { format, owner, filters: parsedFilters, exportedAt, timezone }
  );
  // Its dates are already in the site's zone, row by row: the response-wide
  // pass would read the whole file into memory to rewrite them.
  return markDatesFormatted(
    new Response(body, {
      headers: exportHeaders(format, dayIn(exportedAt, timezone)),
    })
  );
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
      if (method === "exportActivityLog") return exportRoute(request);
      if (method === "getActivityLogRow") {
        return rowRoute(request, routeParams.record, routeParams.id);
      }
      throw NextlyError.notFound({
        logContext: { service: "activityLogRead", method },
      });
    }
  )
);
