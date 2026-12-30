import {
  aiSuggestionToAccept,
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { SUGGESTION_KINDS, writeSuggestionLine } from "./activity";
import { contentHashOf } from "./hash";
import {
  proposedOf,
  readFieldsOf,
  shownSuggestions,
  type AISuggestionView,
} from "./shown";
import {
  accept,
  dismiss,
  findSuggestion,
  WAITING,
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
  if (row === null || row.state !== WAITING) throw notThere();
  const [shown] = await shownSuggestions(ctx, row, [row]);
  if (shown === undefined) throw notThere();
  return shown;
}

const SEEN = z.strictObject({
  seenHash: z.string().regex(/^[0-9a-f]{64}$/),
  goesLive: z.boolean().default(false),
});

/**
 * What the person was shown, which every accept says: the hash of the field's
 * value, and whether they were told that the value goes live at once.
 */
async function seenOf(req: Request): Promise<z.infer<typeof SEEN>> {
  const body: unknown = await req.json().catch(() => undefined);
  const seen = SEEN.safeParse(body);
  if (!seen.success) {
    throw NextlyError.invalidInput({
      message:
        'Send { "seenHash": "..." }, the `currentHash` the suggestion was answered with, and "goesLive": true where it was answered so.',
      logContext: { reason: "ai-suggestion-accept-invalid" },
    });
  }
  return seen.data;
}

/**
 * Accepts a suggestion as the signed-in person: the value proposed saved in
 * its field as their own draft, or as their own live save where the entry
 * keeps no draft of a change. Only a person accepts; whoever acts for one is
 * refused before anything is looked up. Refused too where the field no longer
 * holds the value they were shown, and where the value would go live and the
 * accept doesn't say they were told so.
 */
async function acceptAsPerson(
  req: Request,
  ctx: PluginRouteContext
): Promise<{ id: string; keptBack: readonly string[]; live: boolean }> {
  requireCaller(ctx);
  if (ctx.caller?.authMethod !== "session" || ctx.user === null) {
    throw NextlyError.personOnly({
      doing: "accept an AI suggestion",
      logContext: { reason: "ai-suggestion-accept-not-a-person" },
    });
  }
  const seen = await seenOf(req);
  const { row } = await shownById(ctx);
  const found = await aiSuggestionToAccept(
    await ctx.caller.identity(),
    { collection: row.collection, id: row.entryId },
    {
      field: row.field,
      proposed: proposedOf(row),
      reads: readFieldsOf(row) ?? [],
      madeFor: row.personId,
    }
  );
  if (found === null) throw notThere();
  if (contentHashOf(found.current) !== seen.seenHash) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        "This field changed since you were shown it, so nothing was saved. Look at its value beside the suggestion, then accept again.",
      logContext: { reason: "ai-suggestion-field-changed", id: row.id },
    });
  }
  if (found.goesLive && !seen.goesLive) {
    throw NextlyError.conflict({
      reason: "state",
      message:
        'This entry keeps no drafts, so an accepted suggestion is live at once. Nothing was saved. Tell the person so, then accept with "goesLive": true.',
      logContext: { reason: "ai-suggestion-goes-live-unsaid", id: row.id },
    });
  }
  const person = String(ctx.user.id);
  const saved = await accept(ctx.db, row, person, within =>
    found.save(within)
  );
  if (saved === null) throw notThere();
  await writeSuggestionLine(
    ctx.audit,
    SUGGESTION_KINDS.accepted,
    person,
    row,
    req
  );
  return { id: row.id, keptBack: saved.keptBack, live: found.goesLive };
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
 * - `POST /suggestions/:id/accept`: a signed-in person's accept, which puts it
 *   in the field as their draft, or live where the entry keeps none;
 *   `{ "seenHash", "goesLive" }` says what they were shown;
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
      method: "POST",
      path: "/suggestions/:id/accept",
      checksAccess: true,
      handler: async (req, ctx) =>
        respondMutation(
          "The suggestion is accepted.",
          await acceptAsPerson(req, ctx)
        ),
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
