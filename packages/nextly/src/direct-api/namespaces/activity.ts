/**
 * Direct API: the Activity log, read and exported as the Activity log's own
 * routes read and export it.
 *
 * Every call is a person's: the log shows each reader only what they may see,
 * so a call that names no one, a trusted instance's included, is refused
 * before anything is read. "View activity log" (`read-activity-log`) is asked
 * by the log's own read, which also decides whether the reader is an owner,
 * the one kind of reader whose rows carry IP addresses and browsers.
 *
 * - `list` answers one page of rows, newest first, with the log's filters and
 *   cursor paging, as `GET /api/activity-log` does.
 * - `export` answers the filtered view as one CSV or JSON file, as
 *   `POST /api/activity-log/export` does: from the top, a hundred rows to a
 *   read, owners' columns only for an owner, and recorded in the log as an
 *   export before the file is made, so an export cut short still leaves its
 *   trace.
 *
 * @module direct-api/namespaces/activity
 * @experimental
 */
import type { DrizzleAdapter } from "@nextlyhq/adapter-drizzle";

import type { AuthContext } from "../../auth/middleware";
import { getService } from "../../di";
import { container } from "../../di/container";
import type { ActivityExportFormat } from "../../domains/audit/activity-export-format";
import type {
  ActivityLogPage,
  ActivityLogReader,
} from "../../domains/audit/activity-log-read";
import { NextlyError } from "../../errors/nextly-error";
import { configuredTimezone } from "../../shared/lib/date-formatting";
import type { DirectAPIConfig } from "../types/shared";

import type { NextlyContext } from "./context";
import { checkedCaller } from "./helpers";

/**
 * The log's filters, by the names its routes take them under (`type`,
 * `source`, `from`, `to`, `who`, `target`, `action`, `agent`, `session`,
 * `agents`, `for`, `door`), each a value or a list of values.
 *
 * @experimental
 */
export type ActivityFilters = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

/** Arguments for `activity.list`. @experimental */
export interface ListActivityArgs extends DirectAPIConfig {
  filters?: ActivityFilters;
  /** Rows to a page, 1 to 100; 50 unless asked. */
  limit?: number;
  /** The cursor the previous page answered (`nextBefore`). */
  before?: string;
}

/** Arguments for `activity.export`. @experimental */
export interface ExportActivityArgs extends DirectAPIConfig {
  format: ActivityExportFormat;
  filters?: ActivityFilters;
}

/** An export: the file's text, in its format. @experimental */
export interface ActivityExport {
  readonly format: ActivityExportFormat;
  readonly content: string;
}

/** The Activity log, read as the caller. @experimental */
export interface ActivityNamespace {
  /** One page of rows the caller may see, newest first. */
  list(args?: ListActivityArgs): Promise<ActivityLogPage>;
  /** The filtered view the caller may see, as one file, recorded as an export. */
  export(args: ExportActivityArgs): Promise<ActivityExport>;
}

/** `filters` as the log's routes take them: a query string's parameters. */
function paramsOf(filters: ActivityFilters | undefined): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(filters ?? {})) {
    if (value === undefined) continue;
    // A list is one comma-separated value, as the routes' own filters write one.
    params.set(name, typeof value === "string" ? value : value.join(","));
  }
  return params;
}

/** The person a call is for, refused where it names no one. */
function personOf(
  ctx: Pick<NextlyContext, "defaultConfig">,
  args: DirectAPIConfig
): AuthContext {
  const auth = checkedCaller(ctx.defaultConfig, args);
  if (auth === null) {
    // A trusted instance is no one: the log has no reader to judge its rows by.
    throw NextlyError.authRequired({
      logContext: { reason: "activity-log-read-names-no-person" },
    });
  }
  return auth;
}

/**
 * The Activity log's own modules, loaded at the first call: they reach the
 * site's services, which reach this namespace, so a static import would make
 * a cycle.
 */
async function logModules() {
  const [read, access, query, exported, writer, caller] = await Promise.all([
    import("../../domains/audit/activity-log-read"),
    import("../../domains/audit/activity-log-access"),
    import("../../domains/audit/activity-log-query"),
    import("../../domains/audit/activity-export"),
    import("../../domains/audit/audit-log-writer"),
    import("../../api/authenticated-read"),
  ]);
  return { read, access, query, exported, writer, caller };
}

type LogModules = Awaited<ReturnType<typeof logModules>>;

/** The reader the log judges a call's rows by. */
async function readerOf(
  log: LogModules,
  auth: AuthContext
): Promise<ActivityLogReader> {
  return { auth, caller: await log.caller.readCaller(auth) };
}

/** Everything a stream gives, as text. */
async function textOf(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

/**
 * The Activity log namespace.
 *
 * @experimental
 */
export function createActivityNamespace(
  ctx: Pick<NextlyContext, "defaultConfig">
): ActivityNamespace {
  const adapter = () => container.get<DrizzleAdapter>("adapter");
  return {
    async list(args: ListActivityArgs = {}) {
      // Asked before anything loads: a call naming no one is refused at once.
      const auth = personOf(ctx, args);
      const log = await logModules();
      const reader = await readerOf(log, auth);
      const params = paramsOf(args.filters);
      if (args.limit !== undefined) params.set("limit", String(args.limit));
      if (args.before !== undefined) params.set("before", args.before);
      return log.read.listActivityLog(
        adapter(),
        reader,
        log.read.activityLogQueryOf(params)
      );
    },
    async export(args: ExportActivityArgs) {
      const auth = personOf(ctx, args);
      const log = await logModules();
      const reader = await readerOf(log, auth);
      // From the top, the most rows a read takes: an export is the whole
      // filtered view, never one page of it.
      const params = paramsOf(args.filters);
      params.delete("before");
      params.delete("limit");
      const query = {
        ...log.read.activityLogQueryOf(params),
        limit: log.query.ACTIVITY_LOG_MAX_LIMIT,
      };
      // Whether the file carries the owners' columns is the answer the rows
      // are judged by, asked with the permission.
      const viewer = await log.access.resolveActivityViewer(
        reader.auth,
        reader.caller
      );
      const owner = viewer.kind === "resolved" && viewer.owner;
      const first = await log.read.listActivityLog(adapter(), reader, query);
      const exportedAt = new Date();
      const timezone = await configuredTimezone();
      const filters = JSON.parse(log.query.filtersDigestInput(query)) as Record<
        string,
        unknown
      >;
      // Recorded before the file is made, so an export cut short is still in
      // the log. No address or browser: the call came through no request.
      await log.exported.recordActivityExport(
        log.writer.buildAuditLogWriter(getService as (name: string) => unknown),
        {
          actorUserId: auth.userId ?? null,
          format: args.format,
          filters,
          ipAddress: null,
          userAgent: null,
        }
      );
      const content = await textOf(
        log.exported.activityExportStream(
          {
            first,
            next: before =>
              log.read.listActivityLog(adapter(), reader, { ...query, before }),
          },
          { format: args.format, owner, filters, exportedAt, timezone }
        )
      );
      return { format: args.format, content };
    },
  };
}
