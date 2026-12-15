"use client";

/**
 * Telling the people who manage the site that the header & footer
 * conversion (each page's header & footer set carried over to its own header
 * and footer) stopped before it finished: "Header and footer conversion
 * didn't finish: <reason>. Pages keep their current header and footer. It
 * retries at the next start."
 *
 * The reason comes from the carry-over notice route
 * (`default-layout/carry-over-notice-route`), which answers it only to a
 * caller with the site permission and only while the conversion has not
 * finished; so the notice shows to nobody else, and goes once a later pass
 * finishes. It reads nothing but the plugin's own options table, so it still
 * answers when a database behind the release refuses the site's other reads. The words are the contract's, one fixed
 * sentence per reason, never the failure's own text.
 *
 * Two places say it, each in the surface it already has for news: the Page
 * Builder overview as a warning above its sections, as it shows bindings to
 * fix; and the builder as one of its notices, which the author can dismiss.
 *
 * @module admin/carry-over-notice
 */
import {
  useNoticeQueue,
  type NoticeQueue,
  type RaiseNotice,
} from "@nextlyhq/builder/shell";
import { usePluginRoute } from "@nextlyhq/plugin-sdk/admin";
import { Alert, AlertDescription } from "@nextlyhq/ui";
import { AlertTriangle } from "lucide-react";
import { useEffect, type JSX } from "react";

import {
  CARRY_OVER_NOTICE_ROUTE_PATH,
  carryOverNotice,
  isCarryOverProblem,
  type CarryOverNoticeRead,
  type CarryOverProblem,
} from "../default-layout/carry-over-notice-contract";
import { PAGE_BUILDER_PLUGIN_NAME } from "../library-contract";

/**
 * How long the read is reused before it is asked again: the builder and the
 * overview share it, and a notice a minute late is fine.
 */
const READ_STALE_MS = 60_000;

/** The key the builder's notice is raised under, so it is never stacked. */
const BUILDER_NOTICE_KEY = "header-footer-carry-over";

/**
 * Why the conversion has not finished, as the route answers the signed-in
 * person; undefined while it is being read, when it cannot be, for anyone
 * without the site permission, and once it has finished.
 */
function useCarryOverProblem(): CarryOverProblem | undefined {
  const read = usePluginRoute<CarryOverNoticeRead>({
    plugin: PAGE_BUILDER_PLUGIN_NAME,
    path: CARRY_OVER_NOTICE_ROUTE_PATH,
    staleTime: READ_STALE_MS,
  });
  const problem = read.data?.problem;
  // Only a reason this code knows the words for: a newer server's other
  // reason says nothing rather than something wrong.
  return isCarryOverProblem(problem) ? problem : undefined;
}

/** The overview's warning, or nothing while there is nothing to say. */
export function CarryOverNotice(): JSX.Element | null {
  const problem = useCarryOverProblem();
  if (problem === undefined) return null;
  return (
    <Alert variant="warning" role="status" data-testid="overview-carry-over">
      <AlertTriangle aria-hidden="true" className="h-4 w-4 shrink-0" />
      <AlertDescription className="min-w-0 flex-1">
        {carryOverNotice(problem)}
      </AlertDescription>
    </Alert>
  );
}

/**
 * Raise the builder's notice while there is something to say, once per
 * reason, and withdraw it when the builder closes or the reason goes.
 */
export function useCarryOverBuilderNotice(raise: RaiseNotice): void {
  const problem = useCarryOverProblem();
  useEffect(() => {
    if (problem === undefined) return;
    const withdrawn = new AbortController();
    raise(carryOverNotice(problem), {
      key: BUILDER_NOTICE_KEY,
      signal: withdrawn.signal,
    });
    return () => withdrawn.abort();
  }, [problem, raise]);
}

/**
 * The builder's notice queue, which the editor hands its shell to draw,
 * holding the carry-over's notice while there is one.
 */
export function useEditorNotices(): NoticeQueue {
  const notices = useNoticeQueue();
  useCarryOverBuilderNotice(notices.raise);
  return notices;
}
