import {
  mayWriteEntry,
  NextlyError,
  respondList,
  type PluginRoute,
  type PluginRouteContext,
  type PluginRouteIdentity,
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

/** The entry as the route's caller is shown it, or null where they aren't. */
async function shownEntry(
  ctx: PluginRouteContext,
  identity: PluginRouteIdentity,
  entry: { readonly collection: string; readonly id: string }
): Promise<object | null> {
  try {
    return await ctx.services.collections.findEntryById(
      entry.collection,
      entry.id,
      { as: "user", ...identity }
    );
  } catch (error) {
    if (
      NextlyError.is(error) &&
      ["NOT_FOUND", "FORBIDDEN"].includes(error.code)
    ) {
      return null;
    }
    throw error;
  }
}

/** Of `fields`, those the route's caller is shown in the entry and may change there. */
async function toldFields(
  ctx: PluginRouteContext,
  entry: { readonly collection: string; readonly id: string },
  fields: readonly string[]
): Promise<string[]> {
  if (ctx.caller === null || fields.length === 0) return [];
  const identity = await ctx.caller.identity();
  const shown = await shownEntry(ctx, identity, entry);
  if (shown === null) return [];
  const may = await Promise.all(
    fields.map(field => mayWriteEntry(identity, { ...entry, fields: [field] }))
  );
  return fields.filter(
    (field, at) => may[at] === true && Object.hasOwn(shown, field)
  );
}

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
        const asked = QUERY.safeParse(
          Object.fromEntries(new URL(req.url).searchParams)
        );
        if (!asked.success) {
          throw NextlyError.invalidInput({
            message:
              "Name the entry: ?collection=<collection>&entry=<entry id>, and a page of at most 100.",
            logContext: { reason: "ai-versions-query-invalid" },
          });
        }
        const { collection, entry: entryId, page, limit } = asked.data;
        const entry = { collection, entryId };
        const fields = await toldFields(
          ctx,
          { collection, id: entryId },
          await recordedFields(ctx.db, entry)
        );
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
