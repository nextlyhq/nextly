import {
  NextlyError,
  respondDoc,
  respondList,
  respondMutation,
  type PluginRoute,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { pageFacts, pageQuery } from "../list-page";
import type { AIRuntime } from "../runtime";

import { aiOriginsOfEntry, originLanguagesOf } from "./origins";
import {
  acceptSuggestion,
  dismissSuggestion,
  languagesReadable,
  readableSuggestions,
  recoverLapsedClaims,
  requirePerson,
  requireReadableInSomeLanguage,
  reviewSuggestion,
  suggestionView,
} from "./review";
import { suggestionsOf, type SuggestionSite } from "./started";
import { lapsedClaimsOfDocument, suggestionsForDocument } from "./store";

/** A suggestion is about one entry's content: its answers are the caller's own. */
const PRIVATE = { headers: { "Cache-Control": "private, no-store" } };

/** The most a page of a document's list holds; a caller asks for fewer. */
const MOST_PER_PAGE = 100;

const LIST_QUERY = z.object({
  collection: z.string().min(1).max(100),
  entry: z.string().min(1).max(64),
  all: z.enum(["true", "false"]).optional(),
  // A page at a time, as the package's other lists are paged: a modest page
  // when none is asked for, and never more than the most a page holds.
  ...pageQuery(MOST_PER_PAGE, 50),
});

/** A document a list names, and the page of it asked for. */
type NamedDocument = {
  collection: string;
  entry: string;
  all: boolean;
  page: number;
  limit: number;
};

const ACCEPT_BODY = z.strictObject({
  seenHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

/** The started site, or the refusal of a route asked before the plugin started. */
function siteOf(runtime: AIRuntime): SuggestionSite {
  const site = suggestionsOf(runtime);
  if (site === undefined) {
    throw NextlyError.serviceUnavailable({
      publicMessage: "AI isn't ready yet: the AI plugin hasn't started.",
      logContext: { reason: "ai-suggestions-not-started" },
    });
  }
  return site;
}

/** An accept's body: none, or `{ "seenHash": "<64 hex digits>" }`. */
async function acceptBody(req: Request): Promise<{ seenHash?: string }> {
  const text = await req.text();
  let body: unknown = {};
  if (text.trim() !== "") {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      body = undefined;
    }
  }
  const parsed = ACCEPT_BODY.safeParse(body);
  if (!parsed.success) {
    throw NextlyError.invalidInput({
      message:
        'Send nothing, or { "seenHash": "..." } with the current value\'s hash you were shown.',
      logContext: { reason: "ai-suggestion-accept-body-invalid" },
    });
  }
  return parsed.data;
}

/**
 * The document a list names (`?collection=&entry=`), as the query names it,
 * and the page of it asked for (`?page=&limit=`).
 */
function documentNamed(req: Request): NamedDocument {
  const query = LIST_QUERY.safeParse(
    Object.fromEntries(new URL(req.url).searchParams)
  );
  if (!query.success) {
    throw NextlyError.invalidInput({
      message: `Name the document: ?collection=<collection>&entry=<entry id>, with ?page= and ?limit= (at most ${String(MOST_PER_PAGE)}) to page through it.`,
      logContext: { reason: "ai-suggestions-query-invalid" },
    });
  }
  const { collection, entry, all, page, limit } = query.data;
  return { collection, entry, all: all === "true", page, limit };
}

/** The suggestion a path names, by its `:id`. */
function idOf(params: Record<string, string>): string {
  const id = params["id"] ?? "";
  if (id.length === 0 || id.length > 36) {
    throw NextlyError.notFound({
      logContext: { reason: "ai-suggestion-not-found" },
    });
  }
  return id;
}

/**
 * The suggestions' routes. Each decides in the route itself what its caller
 * may do, by reading the suggestion's entry as them (a caller who may not
 * read it is answered as if the suggestion weren't there):
 *
 * - `GET /suggestions?collection=&entry=`: a document's open suggestions
 *   (every one with `all=true`), newest first, a page at a time;
 * - `GET /suggestions/origins?collection=&entry=`: what AI made the entry's
 *   versions with (a run's draft, or an accepted suggestion), by version, in
 *   the languages the caller may read the entry in, a page at a time;
 * - `GET /suggestions/:id`: one, beside its field's current value and that
 *   value's hash, its state brought in line with the value;
 * - `POST /suggestions/:id/accept`: a signed-in person's accept, written into
 *   the field as their own save; `{ "seenHash" }` where the field changed;
 * - `DELETE /suggestions/:id`: a dismissal, which removes it at once.
 *
 * Both lists take `?page=` (from 1) and `?limit=` (50 unless asked, at most
 * 100), and answer `{ items, meta }` with the whole list's page facts.
 */
export function suggestionRoutes(runtime: AIRuntime): PluginRoute[] {
  return [
    {
      method: "GET",
      path: "/suggestions",
      checksAccess: true,
      handler: async (req, ctx) => {
        const site = siteOf(runtime);
        const { collection, entry, all, page, limit } = documentNamed(req);
        // The entry first: one the caller may read in none of the site's
        // languages is answered as missing before anything kept of it is
        // read or settled.
        await requireReadableInSomeLanguage(site, ctx, req, collection, entry);
        // A claim whose accept stopped mid-save is settled first: reopened
        // where its target is free, discarded where a newer one took it.
        // Only a claim the caller may see is settled, each judged by their
        // own read of its field in its language, as the list's rows are: a
        // caller settles nothing of a suggestion they can't see.
        await recoverLapsedClaims(
          site,
          await readableSuggestions(
            ctx,
            req,
            await lapsedClaimsOfDocument(site.db, collection, entry)
          )
        );
        // Only those whose field the caller may read, each in its own
        // language: a caller who reads the entry in French alone sees its
        // French suggestions. Which the caller may read is judged on each
        // suggestion's own value, so the whole list is read and judged, then
        // paged: every page and its facts count exactly what they may see.
        const listed = await suggestionsForDocument(
          site.db,
          collection,
          entry,
          all
        );
        const rows = await readableSuggestions(ctx, req, listed);
        const start = (page - 1) * limit;
        return respondList(
          rows.slice(start, start + limit).map(suggestionView),
          pageFacts(rows.length, page, limit),
          PRIVATE
        );
      },
    },
    {
      method: "GET",
      path: "/suggestions/origins",
      checksAccess: true,
      handler: async (req, ctx) => {
        const site = siteOf(runtime);
        const { collection, entry, page, limit } = documentNamed(req);
        // The entry first: one the caller may read in none of the site's
        // languages is answered as missing before anything of its origins is
        // read, so how long the answer takes says nothing of them. Then only
        // the origins in a language the caller may read the entry in, each
        // language asked of by their own read of the entry in it, as the
        // suggestions list judges each suggestion in its own.
        await requireReadableInSomeLanguage(site, ctx, req, collection, entry);
        const languages = await languagesReadable(
          ctx,
          req,
          collection,
          entry,
          await originLanguagesOf(site.db, collection, entry)
        );
        const origins = await aiOriginsOfEntry(
          site.db,
          collection,
          entry,
          { page, limit },
          languages
        );
        return respondList(
          origins.items.map(origin => ({
            ...origin,
            at: origin.at.toISOString(),
          })),
          pageFacts(origins.total, page, limit),
          PRIVATE
        );
      },
    },
    {
      method: "GET",
      path: "/suggestions/:id",
      checksAccess: true,
      handler: async (req, ctx) =>
        respondDoc(
          await reviewSuggestion(siteOf(runtime), ctx, req, idOf(ctx.params)),
          PRIVATE
        ),
    },
    {
      method: "POST",
      path: "/suggestions/:id/accept",
      checksAccess: true,
      handler: async (req, ctx) => {
        const site = siteOf(runtime);
        const id = idOf(ctx.params);
        // Only a person accepts: refused before the body is even read.
        requirePerson(ctx);
        const { seenHash } = await acceptBody(req);
        const accepted = await acceptSuggestion(site, ctx, req, id, seenHash);
        return respondMutation("The suggestion is accepted.", accepted);
      },
    },
    {
      method: "DELETE",
      path: "/suggestions/:id",
      checksAccess: true,
      handler: async (req, ctx) => {
        const id = idOf(ctx.params);
        await dismissSuggestion(siteOf(runtime), ctx, req, id);
        return respondMutation("The suggestion is dismissed.", { id });
      },
    },
  ];
}
