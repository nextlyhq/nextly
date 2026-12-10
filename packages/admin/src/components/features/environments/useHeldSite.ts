"use client";

/**
 * Whether the site is held, for the banner every page shows: the server's
 * answer (`GET /api/environment/held`), read into what the banner draws.
 *
 * Asked once per page and shared through the query cache, and asked again
 * each minute: what waits changes with every send, so a banner left open
 * keeps counting. Held mode itself only ends with a deploy or by adopting,
 * which reloads the page.
 *
 * @module components/features/environments/useHeldSite
 */

import type { UseQueryResult } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";

import { fetcher } from "@admin/lib/api/fetcher";

import { isRecord } from "../dashboard/answer-guards";

import {
  askLine,
  HELD_TITLE,
  heldSentence,
  isHeldEnvironment,
  isHeldSource,
  onStampedDatabase,
  MOVED_LINE,
  parseHeldReason,
  sharedDatabaseLine,
  waitingLine,
  type HeldWaiting,
  type HeldWords,
} from "./held-words";

/** How often what waits is counted again while a page is open. */
const HELD_REFRESH_MS = 60_000;

/** The query's key, one for the whole admin. */
const HELD_SITE_KEY = ["environment", "held"] as const;

/** What the held banner draws. */
export interface HeldBannerModel {
  title: string;
  /** Why the site is held. */
  sentence: HeldWords;
  /** What waits, by kind. */
  waiting: string;
  /**
   * What the banner says of adopting: why this database can't be adopted, or
   * whom to ask, and where the live site moved, what that means.
   */
  notes: string[];
  /** Whether the signed-in person may adopt it: the place adopting is offered. */
  mayAdopt: boolean;
}

/** Each waiting kind the answer lists, read defensively. */
function waitingOf(value: unknown): HeldWaiting[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item =>
    isRecord(item) &&
    typeof item.kind === "string" &&
    typeof item.count === "number" &&
    Number.isInteger(item.count) &&
    item.count >= 0
      ? [{ kind: item.kind, count: item.count }]
      : []
  );
}

/** How the site was started, where the answer says, read defensively. */
function runModeOf(value: unknown): "next dev" | "next start" | null {
  return value === "next dev" || value === "next start" ? value : null;
}

/** The names the answer gives to ask, read defensively. */
function namesOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((name): name is string => typeof name === "string")
    : [];
}

/**
 * What the banner draws from the server's answer, or null where the site is
 * not held or the answer can't be read: an answer this admin can't read
 * draws no banner rather than a wrong one.
 */
export function heldBannerModel(answer: unknown): HeldBannerModel | null {
  if (!isRecord(answer) || answer.held !== true) return null;
  const reason = parseHeldReason(answer.reason);
  const { environment, source } = answer;
  if (
    reason === null ||
    !isHeldEnvironment(environment) ||
    !isHeldSource(source)
  ) {
    return null;
  }
  const deploy = {
    environment,
    source,
    sameDatabase: answer.sameDatabase === true,
    runMode: runModeOf(answer.runMode),
  };
  const adopt = isRecord(answer.adopt) ? answer.adopt : {};
  const mayAdopt = adopt.may === true;
  const notes: string[] = [];
  const shared = onStampedDatabase(reason, deploy);
  if (shared) {
    // It can't be adopted at all, so nobody is offered it or told to ask.
    notes.push(sharedDatabaseLine(shared, deploy.source));
    return {
      title: HELD_TITLE,
      sentence: heldSentence(reason, deploy),
      waiting: waitingLine(waitingOf(answer.waiting)),
      notes,
      mayAdopt: false,
    };
  }
  if (reason.kind === "another-host-project" && reason.sameDatabase) {
    notes.push(MOVED_LINE);
  }
  // A bad setting is fixed by the deploy: there is nobody to ask.
  if (!mayAdopt && reason.kind !== "unknown-environment-value") {
    notes.push(askLine(reason, deploy.environment, namesOf(adopt.ask)));
  }
  return {
    title: HELD_TITLE,
    sentence: heldSentence(reason, deploy),
    waiting: waitingLine(waitingOf(answer.waiting)),
    notes,
    mayAdopt,
  };
}

/**
 * The held banner's model for the signed-in person: null while the site is
 * not held, and while the answer is still loading or could not be read.
 */
export function useHeldSite(
  enabled = true
): UseQueryResult<HeldBannerModel | null, Error> {
  return useQuery<unknown, Error, HeldBannerModel | null>({
    queryKey: HELD_SITE_KEY,
    enabled,
    queryFn: () => fetcher<unknown>("/environment/held", {}, true),
    select: heldBannerModel,
    refetchInterval: HELD_REFRESH_MS,
  });
}
