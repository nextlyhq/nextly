import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
  type PluginRouteContext,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import {
  acceptSuggestion,
  dismissSuggestion,
  onlyInPerson,
  SEEN,
  shownById,
  type Decider,
  type Seen,
} from "./decide";
import { shownSuggestions } from "./shown";
import { waitingFor } from "./store";

/** What a suggestion says is one person's to see: no cache keeps an answer. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

const ENTRY = z.strictObject({
  collection: z.string().min(1).max(100),
  entry: z.string().min(1).max(64),
});

/**
 * Who the route's caller is, for a decision: a person signed in themselves, or
 * an API key acting for its owner. A request nobody signed in to made is
 * refused, before anything is looked up.
 */
async function deciderOf(
  ctx: PluginRouteContext,
  request?: Request
): Promise<Decider> {
  if (ctx.caller === null || ctx.user === null) {
    throw NextlyError.authRequired({
      logContext: { reason: "ai-suggestion-no-caller" },
    });
  }
  return {
    identity: await ctx.caller.identity(),
    inPerson: ctx.caller.authMethod === "session",
    ...(request === undefined ? {} : { request }),
  };
}

const SEEN_BODY = z.strictObject(SEEN);

/** What the person was shown, as an accept's body says it. */
async function seenOf(req: Request): Promise<Seen> {
  const body: unknown = await req.json().catch(() => undefined);
  const seen = SEEN_BODY.safeParse(body);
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
        const { identity } = await deciderOf(ctx);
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
          identity,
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
      handler: async (_req, ctx) => {
        const { identity } = await deciderOf(ctx);
        const { view } = await shownById(
          ctx.db,
          identity,
          ctx.params["id"] ?? ""
        );
        return respondDoc(view, PRIVATE);
      },
    },
    {
      method: "POST",
      path: "/suggestions/:id/accept",
      checksAccess: true,
      handler: async (req, ctx) => {
        const who = await deciderOf(ctx, req);
        // Before the body is read: whoever acts for a person learns nothing more.
        onlyInPerson(who);
        return respondMutation(
          "The suggestion is accepted.",
          await acceptSuggestion(
            ctx,
            who,
            ctx.params["id"] ?? "",
            await seenOf(req)
          )
        );
      },
    },
    {
      method: "DELETE",
      path: "/suggestions/:id",
      checksAccess: true,
      handler: async (req, ctx) => {
        const who = await deciderOf(ctx, req);
        return respondMutation(
          "The suggestion is dismissed.",
          await dismissSuggestion(ctx, who, ctx.params["id"] ?? "")
        );
      },
    },
  ];
}
