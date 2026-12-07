"use client";

/**
 * Run now and the setup guide in the "Scheduled work isn't running" alert,
 * the same two Background Jobs offers, for someone who may run background
 * jobs; anyone else is told who can. Once a pass has run, from here or any
 * other Run now on the screen, the Inbox is read again, so the alert goes as
 * soon as the server finds nothing left over.
 *
 * Its own module, loaded when the alert is drawn.
 *
 * @module components/features/notifications/ScheduledWorkFix
 */
import { useQueryClient } from "@tanstack/react-query";
import type { JSX } from "react";
import { useEffect, useRef } from "react";

import { ScheduledWorkActions } from "@admin/components/features/background-jobs/ScheduledWorkActions";
import { useScheduledWorkRunning } from "@admin/hooks/queries/useScheduledWork";
import { useCan } from "@admin/hooks/useCan";

import { NOTICES_KEY } from "./useNotices";

export default function ScheduledWorkFix(): JSX.Element {
  const canRun = useCan("manage-background-jobs");
  const running = useScheduledWorkRunning();
  const queryClient = useQueryClient();
  const wasRunning = useRef(running);
  useEffect(() => {
    // A pass just ended: the Inbox asks again whether the alert stands.
    if (wasRunning.current && !running) {
      void queryClient.invalidateQueries({ queryKey: NOTICES_KEY });
    }
    wasRunning.current = running;
  }, [running, queryClient]);
  if (canRun) return <ScheduledWorkActions compact />;
  return (
    <p className="text-xs text-muted-foreground">
      Ask someone who manages background jobs to run it.
    </p>
  );
}
