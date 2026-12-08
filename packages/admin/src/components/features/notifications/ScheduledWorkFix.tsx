"use client";

/**
 * Run now and the setup guide in the "Scheduled work isn't running" alert,
 * the same two Background Jobs offers, for someone who may run background
 * jobs; anyone else is told who can. Run now asks the Inbox again once its
 * pass has answered (`useRunScheduledWork`), so the alert goes as soon as
 * the server finds nothing left over, even when this has closed by then.
 *
 * Its own module, loaded when the alert is drawn.
 *
 * @module components/features/notifications/ScheduledWorkFix
 */
import type { JSX } from "react";

import { ScheduledWorkActions } from "@admin/components/features/background-jobs/ScheduledWorkActions";
import { useCan } from "@admin/hooks/useCan";

export default function ScheduledWorkFix(): JSX.Element {
  const canRun = useCan("manage-background-jobs");
  if (canRun) return <ScheduledWorkActions compact />;
  return (
    <p className="text-xs text-muted-foreground">
      Ask someone who manages background jobs to run it.
    </p>
  );
}
