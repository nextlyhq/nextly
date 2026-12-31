/**
 * The people a form's "Tell in the Inbox" choice offers: a search of the
 * site's active users, or the names of those already chosen.
 *
 * Only for someone who may edit forms and may also see the site's users, so
 * choosing who to tell never shows anyone a user they could not already list.
 * Each answer is bounded and carries a person's id, name and email only.
 *
 * @module notices/inbox-people-route
 */
import {
  NextlyError,
  type PluginRoute,
  type PluginRouteContext,
  respondList,
} from "@nextlyhq/plugin-sdk";
import { z } from "zod";

import { toPageMeta } from "../routes/public-forms";
import type { ResolvedFormBuilderConfig } from "../types";
import { INBOX_RECIPIENTS_MAX } from "../utils/form-settings";

/** The most people one search answers. */
export const INBOX_PEOPLE_PAGE = 20;

/**
 * How many accounts one read of a search takes. Inactive accounts are left out
 * after the read, since the user list has no filter for them, so a search
 * reads on, page by page, until it has a page of active people.
 */
const SEARCH_READ = 50;

/**
 * The most reads one search makes, so a site with many inactive accounts
 * matching still answers in bounded time; past them, a narrower search finds
 * the rest.
 */
const SEARCH_READS = 4;

/** One person the choice may show. */
export interface InboxPerson {
  id: string;
  name: string | null;
  email: string | null;
}

/** The query: a search, or the ids of the people already chosen. */
const inboxPeopleQuery = z.object({
  q: z.string().trim().max(200).optional(),
  ids: z
    .string()
    .optional()
    .transform(raw =>
      raw === undefined
        ? undefined
        : [
            ...new Set(
              raw
                .split(",")
                .map(id => id.trim())
                .filter(id => id !== "")
            ),
          ].slice(0, INBOX_RECIPIENTS_MAX)
    ),
});

/** The users service, and how a read through it names the person asking. */
interface PeopleReads {
  users: PluginRouteContext["services"]["users"];
  asCaller: {
    as: "user";
    user: NonNullable<PluginRouteContext["user"]> | undefined;
  };
}

/** The request's query, or a 400 naming the search as too long. */
function parsedQuery(req: Request): z.infer<typeof inboxPeopleQuery> {
  const url = new URL(req.url);
  const parsed = inboxPeopleQuery.safeParse({
    q: url.searchParams.get("q") ?? undefined,
    ids: url.searchParams.get("ids") ?? undefined,
  });
  if (parsed.success) return parsed.data;
  throw NextlyError.validation({
    errors: [
      {
        path: "q",
        code: "INVALID",
        message: "Search for at most 200 characters.",
      },
    ],
    logContext: { reason: "form-inbox-people-query" },
  });
}

/**
 * The chosen people's names, so the choice can show them; an id no longer
 * found is left out and shows as removed. This lookup can't tell an inactive
 * account, so a deactivated person still shows by name.
 */
async function chosenPeople(
  { users, asCaller }: PeopleReads,
  ids: string[]
): Promise<InboxPerson[]> {
  const found = await users.listUsersByIds(ids, asCaller);
  return found.map(user => ({
    id: String(user.id),
    name: user.name ?? null,
    email: null,
  }));
}

/**
 * A page of active people matching `q`, read a bounded page at a time until
 * the page is full or the matches end.
 */
async function searchedPeople(
  { users, asCaller }: PeopleReads,
  q: string | undefined
): Promise<InboxPerson[]> {
  const people: InboxPerson[] = [];
  for (let page = 1; page <= SEARCH_READS; page += 1) {
    const read = await users.listUsers(
      { ...(q ? { search: q } : {}), pagination: { page, limit: SEARCH_READ } },
      asCaller
    );
    people.push(
      ...read.data
        .filter(user => user.isActive !== false)
        .map(user => ({
          id: String(user.id),
          name: user.name ?? null,
          email: user.email,
        }))
    );
    if (people.length >= INBOX_PEOPLE_PAGE || !read.pagination.hasMore) break;
  }
  return people.slice(0, INBOX_PEOPLE_PAGE);
}

/** `GET /inbox-people?q=` or `?ids=`. */
async function listInboxPeople(
  req: Request,
  ctx: PluginRouteContext
): Promise<Response> {
  const { q, ids } = parsedQuery(req);
  // Read as the person asking: the users service's own check refuses anyone
  // who may not see users, so it alone decides, and its refusal is this
  // route's 403.
  const reads: PeopleReads = {
    users: ctx.services.users,
    asCaller: { as: "user", user: ctx.user ?? undefined },
  };
  const people =
    ids !== undefined
      ? await chosenPeople(reads, ids)
      : await searchedPeople(reads, q);
  return respondList(
    people,
    toPageMeta({
      total: people.length,
      limit: Math.max(people.length, 1),
      offset: 0,
    })
  );
}

/** The route, under the plugin's admin mount, for people who may edit forms. */
export function inboxPeopleRoute(
  config: ResolvedFormBuilderConfig
): PluginRoute {
  return {
    method: "GET",
    path: "/inbox-people",
    requiredPermission: ({ collection }) =>
      collection(config.formOverrides.slug, "update"),
    handler: (req, ctx) => listInboxPeople(req, ctx),
  };
}
