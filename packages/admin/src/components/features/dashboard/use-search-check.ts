"use client";

/**
 * What the site's pages tell search engines, read from the site itself, for
 * System health's Search line off production.
 *
 * Only an answer the site's Proxy gives can show the Proxy is installed: the
 * server that answers the card can't see it, since the Proxy runs before the
 * site's pages and never before the admin, and on a serverless host in a
 * function of its own. So the card asks the site's home page, as a visitor's
 * browser would (with this browser's cookies, so a host's own sign-in in front
 * of a preview lets it through), and reads its `X-Robots-Tag`. One `HEAD`
 * request each time the card is drawn, made only where the site's environment
 * asks search engines to stay away.
 *
 * @module components/features/dashboard/use-search-check
 */

import { useEffect, useState } from "react";

import type { SearchCheck } from "./system-health-model";

/** The address asked: the site's home page. */
const SEARCH_CHECK_PATH = "/";

/**
 * Whether an `X-Robots-Tag` value asks every crawler not to index the page:
 * one of its rules is `noindex`, or `none` (noindex and nofollow together).
 * A rule named for one crawler (`googlebot: noindex`) asks only that one.
 */
export function asksNoindex(value: string | null): boolean {
  if (value === null) return false;
  return value
    .split(",")
    .map(rule => rule.trim().toLowerCase())
    .some(rule => rule === "noindex" || rule === "none");
}

/**
 * Ask the site's home page what it tells search engines: `noindex` or
 * `indexable` by its answer's `X-Robots-Tag`, whatever its status (a page
 * the Proxy answers carries the header on any status), and `unread` where it
 * could not be asked at all.
 */
export async function checkSearch(
  ask: typeof fetch = fetch
): Promise<Exclude<SearchCheck, "checking">> {
  try {
    const response = await ask(SEARCH_CHECK_PATH, {
      method: "HEAD",
      cache: "no-store",
      credentials: "same-origin",
    });
    return asksNoindex(response.headers.get("x-robots-tag"))
      ? "noindex"
      : "indexable";
  } catch {
    return "unread";
  }
}

/**
 * What the site's pages tell search engines, asked once while `enabled` (the
 * answer's `searchKeptOut`): `checking` until the page answers, undefined
 * while not asked. An answer that arrives after the card is gone is dropped.
 */
export function useSearchCheck(enabled: boolean): SearchCheck | undefined {
  const [found, setFound] = useState<SearchCheck | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let drawn = true;
    void checkSearch().then(answer => {
      if (drawn) setFound(answer);
    });
    return () => {
      drawn = false;
    };
  }, [enabled]);
  if (!enabled) return undefined;
  return found ?? "checking";
}
