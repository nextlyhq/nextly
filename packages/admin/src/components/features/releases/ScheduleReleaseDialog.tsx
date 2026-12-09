"use client";

/**
 * Committing a release to an instant, in a named zone.
 *
 * The moment is asked with the same control the document's Schedule dialog
 * uses (`ScheduleMomentField`): the date and time as wall-clock values, the
 * zone chosen from a searchable list beside them, and the quick choices.
 * Converting them to an instant is this component's job, not the editor's.
 *
 * The zone defaults to the release's own when it is being rescheduled, and
 * otherwise to the reader's, the common case of scheduling for where you
 * are; it stays visible so another zone is one control away.
 *
 * @module components/features/releases/ScheduleReleaseDialog
 */

import type { JSX } from "react";
import { useState } from "react";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@admin/components/ui";
import {
  useReleaseBlockers,
  useScheduleRelease,
} from "@admin/hooks/queries/useReleases";
import { isValidTimezone } from "@admin/lib/dates/format";
import type { Release, ReleaseBlocker } from "@admin/types/releases";

import { useReturnFocusOnClose } from "./dialog-opener";
import { blockerSummary } from "./release-blockers";
import { describeHiddenNeedFix, hiddenTotal } from "./release-hidden";
import { instantFor, readerZone } from "./release-timezone";
import { ScheduledWorkScheduleNote } from "./ScheduledWorkWarnings";
import { ScheduleMomentField } from "./ScheduleMomentField";
import { useMinuteClock } from "./useMinuteClock";

/**
 * Whether the write may be attempted at all.
 *
 * Three of these five are the same judgement: the preflight has to have
 * ANSWERED, and the answer has to be empty. Withheld while it is unknown as
 * well as while it is bad — a preflight that lets the write through on a failed
 * lookup is not a preflight, and the server refuses anyway, so nothing is lost
 * but a confusing round trip.
 */
function readyToSchedule(state: {
  instant: string | null;
  scheduling: boolean;
  checking: boolean;
  checkFailed: boolean;
  blocking: number;
}): boolean {
  if (state.instant === null || state.scheduling) return false;
  if (state.checking || state.checkFailed) return false;
  return state.blocking === 0;
}

/**
 * The documents that would stop this release, named.
 *
 * NAMED rather than counted, which is the entire reason this is asked before
 * scheduling instead of being left to the server's refusal: that refusal cannot
 * say which documents, and nobody can act on a number. Those the reader may
 * not read are the exception: the server counts them and never names them,
 * so they are said as a count, and still stop the schedule.
 */
function WouldStopThis({
  blocking,
  hidden,
}: {
  blocking: ReleaseBlocker[];
  hidden: number;
}) {
  const total = blocking.length + hidden;
  if (total === 0) return null;
  return (
    <div role="alert" className="flex flex-col gap-1">
      <p className="text-sm font-medium text-destructive">
        {total === 1
          ? "One document would stop this release."
          : `${total} documents would stop this release.`}
      </p>
      <ul className="flex list-disc flex-col gap-0.5 pl-5">
        {blocking.map(blocker => (
          <li key={blocker.memberId} className="text-sm text-muted-foreground">
            <span className="font-medium text-foreground">
              {blocker.scopeKind === "single"
                ? blocker.scopeSlug
                : `${blocker.scopeSlug} / ${blocker.entryId}`}
            </span>{" "}
            — {blockerSummary(blocker.reason)}
          </li>
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="text-sm text-muted-foreground">
          {describeHiddenNeedFix(hidden)}.
        </p>
      ) : null}
    </div>
  );
}

export interface ScheduleReleaseDialogProps {
  release: Release;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ScheduleReleaseDialog({
  release,
  open,
  onOpenChange,
}: ScheduleReleaseDialogProps): JSX.Element {
  // Focus goes back to what opened the dialog when it closes.
  const returnFocus = useReturnFocusOnClose(open);
  const [wall, setWall] = useState("");
  // The reader's zone, or the release's own when it is being rescheduled.
  const reader = readerZone();
  const [zone, setZone] = useState(() => release.timezone ?? reader);
  // Read again at each draw while the dialog is open, for the zones'
  // offsets. Past dates stay open: a missed launch window may be corrected.
  const now = useMinuteClock(open);
  const schedule = useScheduleRelease(release.id);

  const zoneUsable = isValidTimezone(zone);
  const instant = wall && zoneUsable ? instantFor(wall, zone) : null;
  // A wall time the zone SKIPS, which is a different failure from an empty box
  // or an unknown zone: the editor typed something real that this zone does not
  // have on that date, and needs to be told so rather than given a near miss.
  const skipped = Boolean(wall) && zoneUsable && instant === null;
  // Scheduling a release for a moment that has passed publishes it on the next
  // tick, which is a surprising way to make something live. Named as a warning
  // rather than a refusal: the drain genuinely does handle it, and an editor
  // correcting a missed launch window is doing it on purpose.
  const inThePast =
    instant !== null && new Date(instant).getTime() < Date.now();
  // ASKED WHILE THE DIALOG IS OPEN, which is the moment somebody is choosing
  // an instant. The server refuses a release with an unrunnable member anyway;
  // what it cannot do in that refusal is say WHICH documents, and "fix the
  // documents blocking it" is not an instruction anybody can follow without
  // that list.
  const blockers = useReleaseBlockers(release.id, open);
  const blocking = blockers.data?.items ?? [];
  // Blocked documents the reader may not read: counted, never named, and
  // still a reason not to offer a schedule the server would refuse.
  const hiddenBlocking = hiddenTotal(blockers.data?.meta.hidden);

  const canSubmit = readyToSchedule({
    instant,
    scheduling: schedule.isPending,
    // `isFetching`, NOT `isPending`. React Query reports pending only while
    // there is no data at all — so a dialog reopened over a cached clean answer
    // reports "not pending" through the whole refetch, and a release whose
    // author disappeared in between would be submittable against the stale
    // result. The reader would then meet the server's generic refusal instead
    // of the named blocker this preflight exists to show.
    checking: blockers.isFetching,
    checkFailed: blockers.isError,
    blocking: blocking.length + hiddenBlocking,
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent onCloseAutoFocus={returnFocus}>
        <form
          onSubmit={event => {
            event.preventDefault();
            // `instant` re-checked rather than asserted. `canSubmit` is
            // computed elsewhere now, so the compiler cannot narrow through it
            // — and a non-null assertion here would be a claim the type system
            // is being told to stop checking.
            if (!canSubmit || instant === null) return;
            schedule.mutate(
              { at: instant, timezone: zone },
              { onSuccess: () => onOpenChange(false) }
            );
          }}
        >
          <DialogHeader>
            <DialogTitle>Schedule this release</DialogTitle>
            <DialogDescription>
              Everything in this release goes live at the moment you choose.
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col gap-4 py-4">
            <ScheduleMomentField
              wall={wall}
              onWallChange={setWall}
              zone={zone}
              onZoneChange={setZone}
              readerZone={reader}
              instant={instant}
              now={now}
              problem={
                skipped
                  ? `${zone} has no such time on that date: the clocks go forward past it. Pick a time before or after.`
                  : null
              }
              autoFocus
            />

            {/* Said before the schedule is confirmed, and blocking nothing:
                the release is kept and goes out once scheduled work runs. */}
            <ScheduledWorkScheduleNote />

            <ScheduleNotices
              inThePast={inThePast}
              checkFailed={blockers.isError}
              scheduleFailed={schedule.isError}
            />

            <WouldStopThis blocking={blocking} hidden={hiddenBlocking} />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {schedule.isPending ? "Scheduling…" : "Schedule release"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Everything the dialog needs to say before it will accept a submission. */
function ScheduleNotices({
  inThePast,
  checkFailed,
  scheduleFailed,
}: {
  inThePast: boolean;
  checkFailed: boolean;
  scheduleFailed: boolean;
}) {
  return (
    <>
      {inThePast ? (
        <p role="status" className="text-sm text-warning-foreground">
          That moment has already passed — this release will go live at the next
          check rather than waiting.
        </p>
      ) : null}

      {checkFailed ? (
        <p role="alert" className="text-sm text-destructive">
          Whether this release can run could not be checked, so it has not been
          scheduled.
        </p>
      ) : null}

      {scheduleFailed ? (
        <p role="alert" className="text-sm text-destructive">
          The release could not be scheduled.
        </p>
      ) : null}
    </>
  );
}
