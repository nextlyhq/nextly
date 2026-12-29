"use client";

/**
 * The link control's reads from the host: the pages and entries offered for
 * what is typed, and the page or entry a stored link names.
 *
 * Kept apart from the control that draws them (`link-control`), which also
 * exports `useStoredTarget` from here, where its callers find it.
 *
 * @module link-targets
 */

import * as React from "react";

import type { ContentServices, LinkTarget } from "./content-controls";
import { linkKindOf, type LinkValue } from "./link-group";

/** How long typing pauses before the host is asked again. */
const SEARCH_PAUSE_MS = 150;

/** How many pages and entries one search lists. */
const TARGETS_SHOWN = 10;

/**
 * How many a lookup of the stored link reads: the host's most, so a page
 * named by its address is found among as many as one read can return.
 */
const LOOKUP_LIMIT = 20;

export type FindLinkTargets = NonNullable<ContentServices["findLinkTargets"]>;

/** The pages and entries for what is typed, while the list is open. */
export type Targets =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "found"; readonly targets: readonly LinkTarget[] }
  | { readonly kind: "failed" };

/** What a read answered, with the search it answered. */
type TargetsAnswer = {
  readonly search: string;
  readonly targets: Extract<Targets, { kind: "found" } | { kind: "failed" }>;
};

const IDLE: Targets = { kind: "idle" };
const LOADING: Targets = { kind: "loading" };

/**
 * Read the targets for `search` while `active`, a pause after the last key,
 * cancelling a read a newer one replaces so a slow answer cannot overwrite a
 * later one.
 *
 * Only the answer is kept, with the search it answered; that a read is
 * pending is worked out while drawing, from an answer for another search or
 * none yet. Nothing changes as a key is typed: setting a pending state from
 * the effect on every key left an update waiting after each key's drawing,
 * and keys typed faster than React gets a turn between them piled those up
 * until React refused the next key's update as a runaway loop ("Maximum
 * update depth exceeded"), and the field lost that key.
 */
export function useTargets(
  find: FindLinkTargets | undefined,
  search: string,
  active: boolean
): Targets {
  const [answer, setAnswer] = React.useState<TargetsAnswer | undefined>();
  React.useEffect(() => {
    if (!active || find === undefined) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      find({
        search: search.trim(),
        limit: TARGETS_SHOWN,
        signal: controller.signal,
      }).then(
        found => {
          if (!controller.signal.aborted) {
            setAnswer({ search, targets: { kind: "found", targets: found } });
          }
        },
        () => {
          if (!controller.signal.aborted) {
            setAnswer({ search, targets: { kind: "failed" } });
          }
        }
      );
    }, SEARCH_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [find, search, active]);
  if (!active || find === undefined) return IDLE;
  return answer?.search === search ? answer.targets : LOADING;
}

/** The words a path's last part reads as: `/blog/spring-sale` is "spring sale". */
function searchWordsOf(path: string): string {
  const last = path.split(/[?#]/)[0]?.split("/").filter(Boolean).pop() ?? "";
  return last.replace(/[-_]+/g, " ").trim();
}

/** A key naming one stored link, so a lookup is made once per link. */
export function linkKey(value: LinkValue): string | undefined {
  if (value.kind === "entry") return `entry:${value.collection}:${value.id}`;
  if (value.kind === "address" && linkKindOf(value.href) === "path") {
    return `path:${value.href}`;
  }
  return undefined;
}

/**
 * What is known of the page or entry a stored link names.
 *
 * - `none`: nothing can be looked up, because the link is a typed address,
 *   or because the host lends no search to look it up with.
 * - `loading`, then `found` or `missing`: the lookup ran, and either named it
 *   or found nothing the author can open.
 * - `failed`: the lookup itself failed, which says nothing about the entry,
 *   so it is kept apart from `missing` and tried again.
 */
export type StoredLookup =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "found"; readonly target: LinkTarget }
  | { readonly kind: "missing" }
  | { readonly kind: "failed" };

/**
 * The page or entry the stored link names, looked up once per link: an entry
 * by its collection and id, and a path by its address, first among the pages
 * whose title reads like its last part, then among the first pages listed,
 * since a slug need not read like its page's title.
 *
 * A failed lookup is not repeated on its own, so a host that is down is not
 * asked again on every render. `retry` asks again, once, after a failure: the
 * control calls it when the author comes back to the link.
 */
export function useStoredTarget(
  find: FindLinkTargets | undefined,
  value: LinkValue
): { lookup: StoredLookup; retry: () => void } {
  const key = linkKey(value);
  const [found, setFound] = React.useState<{
    key: string;
    lookup: StoredLookup;
  }>();
  // Bumped by `retry`, so the effect below runs again for the same link.
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (key === undefined || find === undefined) return;
    const controller = new AbortController();
    const [kind, ...rest] = key.split(":");
    const matches = (target: LinkTarget): boolean =>
      kind === "entry"
        ? `${target.collection}:${target.id}` === rest.join(":")
        : target.path === rest.join(":");
    const settle = (lookup: StoredLookup): void => {
      if (!controller.signal.aborted) setFound({ key, lookup });
    };
    const words = kind === "entry" ? "" : searchWordsOf(rest.join(":"));
    const searches = words === "" ? [""] : [words, ""];
    const lookUp = async (): Promise<LinkTarget | null> => {
      for (const search of searches) {
        const targets = await find({
          search,
          limit: LOOKUP_LIMIT,
          signal: controller.signal,
        });
        const match = targets.find(matches);
        if (match !== undefined) return match;
      }
      return null;
    };
    lookUp().then(
      target =>
        settle(
          target === null ? { kind: "missing" } : { kind: "found", target }
        ),
      () => settle({ kind: "failed" })
    );
    return () => controller.abort();
  }, [find, key, attempt]);
  const lookup: StoredLookup =
    key === undefined || find === undefined
      ? { kind: "none" }
      : found === undefined || found.key !== key
        ? { kind: "loading" }
        : found.lookup;
  const retry = (): void => {
    if (lookup.kind !== "failed") return;
    // Shown as loading while it is asked again, and read again only once.
    setFound(undefined);
    setAttempt(at => at + 1);
  };
  return { lookup, retry };
}
