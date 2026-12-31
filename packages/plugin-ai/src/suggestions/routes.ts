import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { SUGGESTION_KINDS, writeSuggestionLine } from "./activity";
import { shownSuggestions, type AISuggestionView } from "./shown";
import {
  dismiss,
  findSuggestion,
  waitingFor,
  type SuggestionRow,
} from "./store";

/** What a suggestion says is one person's to see: no cache keeps an answer. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

const ENTRY = z.strictObject({
  collection: z.string().min(1).max(100),
  entry: z.string().min(1).max(64),
});

/** The one answer for a suggestion that isn't there, and for one its caller isn't to be told of. */
const notThere = (): NextlyError =>
  NextlyError.notFound({ logContext: { reason: "ai-suggestion-not-found" } });

/** Refuses a request nobody signed in to made, before anything is looked up. */
function requireCaller(ctx: PluginRouteContext): void {
  if (ctx.caller === null || ctx.user === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-suggestion-no-caller" },
    });
  }
}

/** The suggestion a path names, where the caller is shown it. */
async function shownById(
  ctx: PluginRouteContext
): Promise<{ row: SuggestionRow; view: AISuggestionView }> {
  requireCaller(ctx);
  const id = ctx.params["id"] ?? "";
  const row =
    id === "" || id.length > 36 ? null : await findSuggestion(ctx.db, id);
  if (row === null || row.state !== "waiting") throw notThere();
  const [shown] = await shownSuggestions(ctx, row, [row]);
  if (shown === undefined) throw notThere();
  return shown;
}

/**
 * Whether the route's caller may dismiss a suggestion they are shown: a
 * signed-in person any, an API key those made for its owner.
 */
function mayDismiss(ctx: PluginRouteContext, row: SuggestionRow): boolean {
  if (ctx.caller?.authMethod === "session") return true;
  return row.personId !== null && row.personId === String(ctx.user?.id);
}

/**
 * The suggestions' routes. A caller is told of a suggestion only where they
 * may change its field and are shown the whole of it and of what it was made
 * from; any other is left out of a list, which doesn't say so, and answered
 * by its id as one that isn't there:
 *
 * - `GET /suggestions?collection=&entry=`: those waiting for one entry,
 *   newest first, each beside its field's value now;
 * - `GET /suggestions/:id`: one of them;
 * - `DELETE /suggestions/:id`: a dismissal, which takes it away at once.
 */
export function suggestionRoutes(): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/suggestions",
      checksAccess: true,
      handler: async (req, ctx) => {
        requireCaller(ctx);
        const query = ENTRY.safeParse(
          Object.fromEntries(new URL(req.url).searchParams)
        );
        if (!query.success) {
          throw NextlyError.invalidInput({
            message:
              "Name the entry: ?collection=<collection>&entry=<entry id>.",
            logContext: { reason: "ai-suggestions-query-invalid" },
          });
        }
        const entry = {
          collection: query.data.collection,
          entryId: query.data.entry,
        };
        const shown = await shownSuggestions(
          ctx,
          entry,
          await waitingFor(ctx.db, entry)
        );
        // One per field at most, so the list is one page; it counts what it
        // answers, and nothing it left out.
        return respondList(
          shown.map(({ view }) => view),
          {
            total: shown.length,
            page: 1,
            limit: Math.max(1, shown.length),
            totalPages: 1,
            hasNext: false,
            hasPrev: false,
          },
          PRIVATE
        );
      },
    },
    {
      method: "GET",
      path: "/suggestions/:id",
      checksAccess: true,
      handler: async (_req, ctx) =>
        respondDoc((await shownById(ctx)).view, PRIVATE),
    },
    {
      method: "DELETE",
      path: "/suggestions/:id",
      checksAccess: true,
      handler: async (req, ctx) => {
        const { row } = await shownById(ctx);
        if (!mayDismiss(ctx, row)) {
          throw NextlyError.forbidden({
            logContext: { reason: "ai-suggestion-not-the-keys-own" },
          });
        }
        if (!(await dismiss(ctx.db, row))) throw notThere();
        await writeSuggestionLine(
          ctx.audit,
          SUGGESTION_KINDS.dismissed,
          ctx.user === null ? null : String(ctx.user.id),
          row,
          req
        );
        return respondMutation("The suggestion is dismissed.", { id: row.id });
      },
    },
  ];
}
