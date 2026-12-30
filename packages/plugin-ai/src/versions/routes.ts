import {
  aiFieldsShownTo,
  mayWriteEntry,
  NextlyError,
  respondList,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { madeByOf, type AIMadeBy } from "./attribution";
import { originsOf, recordedFields, type VersionOriginRow } from "./record";

/** @experimental What AI made one version of an entry with. */
export interface AIVersionView {
  /** The version's number in the entry's history; null where the save recorded none. */
  readonly versionNo: number | null;
  readonly field: string;
  /** `draft` for a run's own save, `accepted` for a suggestion a person accepted. */
  readonly via: "draft" | "accepted";
  /** Who accepted it, by id. */
  readonly acceptedBy: string | null;
  readonly suggestionId: string | null;
  readonly madeBy: AIMadeBy;
  readonly at: string;
}

const QUERY = z.strictObject({
  collection: z.string().min(1).max(100),
  entry: z.string().min(1).max(64),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

function viewOf(row: VersionOriginRow): AIVersionView {
  return {
    versionNo: row.versionNo,
    field: row.field,
    via: row.via === "accepted" ? "accepted" : "draft",
    acceptedBy: row.acceptedBy,
    suggestionId: row.suggestionId,
    madeBy: madeByOf(row),
    at: row.at.toISOString(),
  };
}

/**
 * `GET /versions?collection=&entry=`: what AI made an entry's versions with,
 * newest first, a page at a time. A caller is told of a field they are shown
 * and may change; any other is left out, and so is an entry they may not change or that isn't
 * there, without a word and without counting it.
 */
export function versionRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/versions",
      checksAccess: true,
      handler: async (req, ctx) => {
        if (ctx.caller === null || ctx.user === null) {
          throw NextlyError.authRequired({
            logContext: { reason: "ai-versions-no-caller" },
          });
        }
        const query = QUERY.safeParse(
          Object.fromEntries(new URL(req.url).searchParams)
        );
        if (!query.success) {
          throw NextlyError.invalidInput({
            message:
              "Name the entry: ?collection=<collection>&entry=<entry id>, and a page of at most 100.",
            logContext: { reason: "ai-versions-query-invalid" },
          });
        }
        const { collection, entry: entryId, page, limit } = query.data;
        const entry = { collection, entryId };
        const identity = await ctx.caller.identity();
        const asked = { collection, id: entryId };
        // The entry first: for one they may not change, nothing recorded is
        // read, so the time an answer takes doesn't say that something is. Nor
        // may they change one of a collection the site hasn't got.
        const mayWrite = await mayWriteEntry(identity, asked).catch(
          (error: unknown) => {
            if (NextlyError.is(error) && error.code === "NOT_FOUND") {
              return false;
            }
            throw error;
          }
        );
        const fields = mayWrite
          ? await aiFieldsShownTo(
              identity,
              asked,
              await recordedFields(ctx.db, entry)
            )
          : [];
        const { rows, total } = await originsOf(
          ctx.db,
          { ...entry, fields },
          { page, limit }
        );
        const totalPages = Math.max(1, Math.ceil(total / limit));
        return respondList(
          rows.map(viewOf),
          {
            total,
            page,
            limit,
            totalPages,
            hasNext: page < totalPages,
            hasPrev: page > 1,
          },
          { headers: { "Cache-Control": "private, no-store" } }
        );
      },
    },
  ];
}
