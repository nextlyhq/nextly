"use client";

/**
 * Whether scheduled work is running, as the admin reads it, and the one
 * write that fixes it from here: Run now.
 *
 * The read is `GET /scheduled-work`, which answers by who asks: someone who
 * can fix it is told the level, when the last pass started and how many
 * releases were missed; a release reader only the level; a reader of one
 * scheduled document only whether that document won't go out on time. The
 * server decides which, so this asks the question the viewer may ask and
 * never works "late" out itself.
 *
 * Run now is the jobs route's own pass (`POST /jobs/run`), the same one a
 * scheduler calls, so pressing it is exactly what a working scheduler would
 * have done.
 *
 * @module hooks/queries/useScheduledWork
 */

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useState } from "react";

import { NOTICES_KEY } from "@admin/components/features/notifications/useNotices";
import { useCan } from "@admin/hooks/useCan";
import { useCurrentUserPermissions } from "@admin/hooks/useCurrentUserPermissions";
import { fetcher } from "@admin/lib/api/fetcher";
import type { MutationResponse } from "@admin/lib/api/response-types";
import type { ReleaseDocumentRef } from "@admin/types/releases";

import { releaseKeys } from "./release-keys";
import { jobKeys } from "./useJobs";

/** Nothing to report, late (a warning) or not running (critical). */
export type ScheduledWorkLevel = "none" | "late" | "not-running";

/** The read's answer, by who asked. */
export type ScheduledWorkAnswer =
  | {
      access: "manage";
      level: ScheduledWorkLevel;
      /** When the last jobs pass started, as ISO text, or `null` for never. */
      lastPassStartedAt: string | null;
      /** How many releases and single-document schedules were missed. */
      missedReleases: number;
    }
  | { access: "releases"; level: ScheduledWorkLevel }
  | {
      access: "document";
      document: ReleaseDocumentRef;
      /** Whether this document won't go out on time. */
      delayed: boolean;
    };

/** What one jobs pass did, as the jobs route answers it. */
export interface ScheduledWorkRunResult {
  claimed: number;
  done: number;
  failed: number;
  retried: number;
  unrecorded: number;
}

/**
 * How often an open screen asks again, so a warning goes away by itself
 * once a scheduler runs, and appears on a screen left open when one stops.
 */
const SCHEDULED_WORK_POLL_MS = 60_000;

const scheduledWorkKeys = {
  all: () => ["scheduled-work"] as const,
  read: (
    document: ReleaseDocumentRef | null
  ): readonly ["scheduled-work", "read", ReleaseDocumentRef | null] =>
    ["scheduled-work", "read", document] as const,
  run: () => ["scheduled-work", "run"] as const,
};

const LEVELS: readonly ScheduledWorkLevel[] = ["none", "late", "not-running"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function levelOf(value: unknown): ScheduledWorkLevel | null {
  return LEVELS.find(level => level === value) ?? null;
}

/** A site-wide answer, someone who can fix it's or a release reader's. */
function siteAnswer(body: Record<string, unknown>): ScheduledWorkAnswer | null {
  const level = levelOf(body.level);
  if (level === null) return null;
  if (body.access === "releases") return { access: "releases", level };
  if (body.access !== "manage") return null;
  const last = body.lastPassStartedAt;
  const missed = body.missedReleases;
  return {
    access: "manage",
    level,
    lastPassStartedAt: typeof last === "string" ? last : null,
    missedReleases:
      typeof missed === "number" && Number.isInteger(missed) && missed > 0
        ? missed
        : 0,
  };
}

/** The document an answer names, or `null` for one it does not. */
function documentOf(value: unknown): ReleaseDocumentRef | null {
  if (!isRecord(value)) return null;
  const { scopeKind, scopeSlug, entryId } = value;
  if (scopeKind !== "collection" && scopeKind !== "single") return null;
  if (typeof scopeSlug !== "string" || typeof entryId !== "string") {
    return null;
  }
  return { scopeKind, scopeSlug, entryId };
}

/** A document reader's answer: the document, and whether it is held up. */
function documentAnswer(
  body: Record<string, unknown>
): ScheduledWorkAnswer | null {
  const document = documentOf(body.document);
  if (document === null || typeof body.delayed !== "boolean") return null;
  return { access: "document", document, delayed: body.delayed };
}

/**
 * The answer as the admin can use it, or `null` for one it does not know.
 * An answer from a newer server, or one cut short, is not guessed at: no
 * warning is drawn from a shape this build cannot read.
 */
export function readScheduledWorkAnswer(
  body: unknown
): ScheduledWorkAnswer | null {
  if (!isRecord(body)) return null;
  return body.access === "document" ? documentAnswer(body) : siteAnswer(body);
}

/** The read's path, naming `document` when the viewer asks about one. */
function scheduledWorkPath(document: ReleaseDocumentRef | null): string {
  if (document === null) return "/scheduled-work";
  const query = new URLSearchParams({
    scopeKind: document.scopeKind,
    scopeSlug: document.scopeSlug,
    entryId: document.entryId,
  });
  return `/scheduled-work?${query.toString()}`;
}

/**
 * Which question the viewer may ask: about the site, when they may fix
 * scheduled work or read releases; about `document` alone otherwise; or
 * none, when there is no document to ask about. Asked of the permissions
 * the server checks, so no request is sent whose only answer is a refusal.
 */
function questionFor(
  canFix: boolean,
  canReadReleases: boolean,
  document: ReleaseDocumentRef | undefined
): ReleaseDocumentRef | null | undefined {
  if (canFix || canReadReleases) return null;
  return document;
}

/**
 * Whether scheduled work is running, for the viewer. Pass `document` on a
 * document's screen, so a person who may read only that document is told
 * about it; anyone who may ask about the whole site is asked that instead,
 * and shares one answer across every screen.
 *
 * `siteWide: false` holds the site-wide question back where its answer would
 * not be shown, as on a document no scheduled release holds; a document
 * reader's own question is still asked, since only its answer says whether
 * a release holds the document.
 */
export function useScheduledWork(
  document?: ReleaseDocumentRef,
  options: { siteWide?: boolean } = {}
): UseQueryResult<ScheduledWorkAnswer | null, Error> {
  const canFix = useCan("manage-background-jobs");
  // The admin's one answer to "may read releases": creating or publishing
  // one implies reading them, as the server decides it.
  const canReadReleases =
    useCurrentUserPermissions().capabilities.canViewReleases;
  const question = questionFor(canFix, canReadReleases, document);
  const asked =
    question !== undefined && (question !== null || options.siteWide !== false);
  return useQuery<ScheduledWorkAnswer | null, Error>({
    queryKey: scheduledWorkKeys.read(question ?? null),
    queryFn: async () =>
      readScheduledWorkAnswer(
        await fetcher<unknown>(scheduledWorkPath(question ?? null), {}, true)
      ),
    enabled: asked,
    refetchInterval: SCHEDULED_WORK_POLL_MS,
    // A warning that clears itself must also clear when someone comes back
    // to a tab left open; the provider turns this off everywhere else.
    refetchOnWindowFocus: true,
    // A refusal is the answer for this viewer, not a failure to retry.
    retry: false,
  });
}

/**
 * Whether the viewer's answer is in hand, or will never come: no question
 * may be asked, or the read failed. A screen holds what stands under a
 * warning until then, so a warning arriving later does not push it down.
 */
export function useScheduledWorkKnown(): boolean {
  const read = useScheduledWork();
  const settled =
    read.fetchStatus === "idle" || read.data !== undefined || read.isError;
  // Kept once known: a later read only refreshes it, and a screen drawn once
  // must not be held back again because a refresh is on its way.
  const [known, setKnown] = useState(settled);
  if (settled && !known) setKnown(true);
  return known || settled;
}

/** Whether an answer, any viewer's, still says scheduled work isn't running. */
function answerWarns(answer: ScheduledWorkAnswer | null): boolean {
  if (answer === null) return false;
  return answer.access === "document"
    ? answer.delayed
    : answer.level !== "none";
}

/** Run now's outcome: what the pass did, and whether the warning is gone. */
export interface ScheduledWorkRunOutcome {
  result: ScheduledWorkRunResult;
  /** Whether a read made after the pass still warns. */
  stillWarns: boolean;
}

/**
 * Run now: one jobs pass, then every read that depends on it asked again,
 * so the warning, the jobs list and the releases a pass applied all show
 * what the pass did before the outcome is told.
 */
export function useRunScheduledWork(): UseMutationResult<
  ScheduledWorkRunOutcome,
  Error,
  void
> {
  const queryClient = useQueryClient();
  return useMutation<ScheduledWorkRunOutcome, Error, void>({
    mutationKey: scheduledWorkKeys.run(),
    mutationFn: async () => {
      const response = await fetcher<MutationResponse<ScheduledWorkRunResult>>(
        "/jobs/run",
        { method: "POST" },
        true
      );
      // The answers a screen shows now, read again after the pass. Only
      // these say whether the warning is gone: an answer kept for a screen
      // no longer open is not read again, and would tell of a state from
      // before the pass. Those are marked stale, so they are read again
      // when their screen opens.
      const shown = queryClient
        .getQueryCache()
        .findAll({ queryKey: scheduledWorkKeys.all(), type: "active" });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: scheduledWorkKeys.all(),
          refetchType: "none",
        }),
        queryClient.refetchQueries({
          queryKey: scheduledWorkKeys.all(),
          type: "active",
        }),
        queryClient.invalidateQueries({ queryKey: jobKeys.all() }),
        queryClient.invalidateQueries({ queryKey: releaseKeys.all() }),
      ]);
      const stillWarns = shown.some(query =>
        answerWarns(readScheduledWorkAnswer(query.state.data))
      );
      return { result: response.item, stillWarns };
    },
    // The Inbox is asked again once the pass has answered, either way, so its
    // count and the "Scheduled work isn't running" alert show what the pass
    // did. Here rather than in a screen, since the alert holding the button
    // can be closed before the pass answers, and a hook's own callback still
    // runs then.
    onSettled: () => queryClient.invalidateQueries({ queryKey: NOTICES_KEY }),
  });
}

/**
 * Whether a Run now is on its way from anywhere on the screen: a second
 * press, on the same button or another, is refused until it answers.
 */
export function useScheduledWorkRunning(): boolean {
  return useIsMutating({ mutationKey: scheduledWorkKeys.run() }) > 0;
}
