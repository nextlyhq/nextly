"use client";

/**
 * Whether the site is held, for the banner every page shows: the server's
 * answer (`GET /api/environment/held`), kept only when it says held.
 *
 * Asked once per page and shared through the query cache, and asked again
 * each minute: what waits changes with every send, so a banner left open
 * keeps counting. Held mode itself only ends with a deploy or by adopting,
 * which reloads the page.
 *
 * The page's first answer comes in the admin's startup request, which names
 * {@link HELD_SITE_PATH} among what every screen needs first
 * (`adminStartupPaths`), so no screen sends a request of its own for it as it
 * loads. Each count after that asks the route itself.
 *
 * This module is in the shell every page shares, so it reads no more of the
 * answer than whether it says held. What the banner says of it is read by
 * `held-banner-model.ts`, fetched with the banner's view only once the site
 * is held.
 *
 * @module components/features/environments/useHeldSite
 */

import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import { fetcher } from "@admin/lib/api/fetcher";

import { isRecord } from "../dashboard/answer-guards";

/** How often what waits is counted again while a page is open. */
const HELD_REFRESH_MS = 60_000;

/** The query's key, one for the whole admin. */
const HELD_SITE_KEY = ["environment", "held"] as const;

/**
 * The held route's path within the admin API, spelled once: the query asks
 * for it, and the startup request names it, so the startup request's part is
 * the answer the query takes.
 */
export const HELD_SITE_PATH = "/environment/held";

/** The server's answer where it says the site is held, the rest unread. */
export type HeldAnswer = Record<string, unknown> & { held: true };

/** Whether the answer says held: the banner's only question of it here. */
function isHeldAnswer(answer: unknown): answer is HeldAnswer {
  return isRecord(answer) && answer.held === true;
}

/** The answer where it says held, or null. */
function heldAnswer(answer: unknown): HeldAnswer | null {
  return isHeldAnswer(answer) ? answer : null;
}

/**
 * The server's answer for the signed-in person while the site is held: null
 * while it is not held, and while the answer is still loading or could not
 * be read.
 */
export function useHeldSite(
  enabled = true
): UseQueryResult<HeldAnswer | null, Error> {
  return useQuery<unknown, Error, HeldAnswer | null>({
    queryKey: HELD_SITE_KEY,
    enabled,
    queryFn: () => fetcher<unknown>(HELD_SITE_PATH, {}, true),
    select: heldAnswer,
    refetchInterval: HELD_REFRESH_MS,
  });
}
