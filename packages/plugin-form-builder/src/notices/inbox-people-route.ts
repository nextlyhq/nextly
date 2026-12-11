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
 * How many accounts a search reads to find its page of active ones: inactive
 * accounts are left out after the read, since the user list has no filter
 * for them.
 */
const SEARCH_READ = 50;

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

/** `GET /inbox-people?q=` or `?ids=`. */
async function listInboxPeople(
  req: Request,
  ctx: PluginRouteContext
): Promise<Response> {
  const url = new URL(req.url);
  const parsed = inboxPeopleQuery.safeParse({
    q: url.searchParams.get("q") ?? undefined,
    ids: url.searchParams.get("ids") ?? undefined,
  });
  if (!parsed.success) {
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
  const { q, ids } = parsed.data;
  const users = ctx.services.users;
  // Read as the person asking: the users service's own check refuses anyone
  // who may not see users, so it alone decides, and its refusal is this
  // route's 403.
  const asCaller = { as: "user", user: ctx.user ?? undefined } as const;

  let people: InboxPerson[];
  if (ids !== undefined) {
    // The chosen people's names, so the choice can show them; an id no longer
    // found is left out and shows as removed. This lookup can't tell an
    // inactive account, so a deactivated person still shows by name.
    const found = await users.listUsersByIds(ids, asCaller);
    people = found.map(user => ({
      id: String(user.id),
      name: user.name ?? null,
      email: null,
    }));
  } else {
    const page = await users.listUsers(
      {
        ...(q ? { search: q } : {}),
        pagination: { page: 1, limit: SEARCH_READ },
      },
      asCaller
    );
    people = page.data
      .filter(user => user.isActive !== false)
      .slice(0, INBOX_PEOPLE_PAGE)
      .map(user => ({
        id: String(user.id),
        name: user.name ?? null,
        email: user.email,
      }));
  }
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
